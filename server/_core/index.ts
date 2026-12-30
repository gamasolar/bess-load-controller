import "dotenv/config";
import express from "express";
import { createServer } from "http";
import path from "node:path";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerAuthRoutes } from "../auth";
import { registerUploadRoutes } from "../upload-routes";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { startAdaptivePolling } from "../poll-scheduler";
import { startPumpDailyJob } from "../pump-daily-job";
import { getFusionSolarClient, isFusionSolarConfigured, setRawKpiListener } from "../fusionsolar";
import { captureFusionSolarKpi, isTelemetryCaptureEnabled } from "../telemetry-capture";
import { HUAWEI_ALARM_FIRST_DELAY_MS, HUAWEI_ALARM_INTERVAL_MS, isHuaweiAlarmPollingEnabled, sweepHuaweiAlarms } from "../huawei-alarms";
import { addEvent, closeAlarmsByType, getActiveAlarms, getAllSites, getReadings, openAlarmIfMissing, recordAction } from "../db";
import { energyAlarmConfigFromEnv, isEnergyAlertsEnabled, sweepEnergyAlarms } from "../energy-alarm";
import { getSiteRuntimeState } from "../control-engine";
import { notifyOwner } from "./notification";
import { registerCameraRoutes } from "../camera-routes";
import { registerManualRoutes } from "../manuals-routes";
import { canalSsh, type DepsAgente, escutarAgente, parsePiHosts, registerAgenteRoutes } from "../agente-api";
import { getCameraStreamer, isCameraStreamingEnabled } from "../camera-stream";
import { listCameras } from "../camera-store";
import { getLiveSnapshot, startSmartloggerLive } from "../smartlogger-live";
import { startWaveshareLive, sweepWaveshareAlarms, isWaveshareLiveEnabled, getRelayLive, redeAuxInput, hasWaveshareController, ALARM_TYPE_RELE_OFFLINE } from "../waveshare-live";
import { getControllerRule, startControllerRuleLive } from "../controller-rule";
import { getControllerRelay, parseRelayHosts, relayAsLive, startControllerRelayLive } from "../controller-relay";
import { createControllerRelaySweep, isControllerRelayAlertEnabled } from "../controller-relay-alarm";
import { ALARM_POCOS_SEM_CONSUMO, createPocosSweep, isPocosAlertEnabled } from "../pocos-alarm";

function getStorageRoot(): string {
  const override = process.env.STORAGE_DIR;
  if (override && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  return path.resolve(process.cwd(), "storage-data");
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const server = createServer(app);

  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  // Static storage for generated PDFs / report assets (replaces Manus S3 proxy).
  app.use("/storage", express.static(getStorageRoot()));

  // Local email/password auth: POST /api/auth/{login,register}, GET /api/auth/status
  registerAuthRoutes(app);

  // Admin uploads: POST/DELETE /api/admin/sites/:id/background
  registerUploadRoutes(app);

  // Câmeras: foto, quadro e proxy de vídeo (go2rtc) com a sessão do app
  registerCameraRoutes(app, server);

  // Biblioteca de manuais: serve o PDF por id, com login
  registerManualRoutes(app, getStorageRoot());

  // Agente de WhatsApp (cliente dono da planta): estado e ordens às cargas pela guarda do Pi
  const depsAgente = (): DepsAgente => ({
    pi: canalSsh(parsePiHosts(process.env.PI_HOSTS)),
    sites: async () => (await getAllSites()).map((s) => ({ id: s.id, slug: s.slug, name: s.name })),
    extras: async (site) => {
      const live = getLiveSnapshot(site.slug);
      const fresco = live?.ok && Date.now() - live.readAt.getTime() < 5 * 60_000;
      const alarmes = await getActiveAlarms(site.id);
      return {
        leituraDireta: fresco
          ? {
              lidaEm: live.readAt.toISOString(),
              socPct: live.values.soc ?? null,
              bateriaKw: live.values.essPowerKw ?? null,
              bateriaSinal: "positivo = descarregando",
              solarKw: live.values.pvPowerKw ?? null,
              cargaKw: live.values.loadKw ?? null,
              energiaDisponivelKwh: live.values.dischargeableKwh ?? null,
            }
          : null,
        alarmesAbertos: alarmes.slice(0, 10).map((a) => ({
          gravidade: a.severity, tipo: a.type, descricao: a.description, desde: a.openedAt,
        })),
      };
    },
    registrar: async (site, o) => {
      const acao = o.acao === "ligar" ? "TURN_ON" : o.acao === "desligar" ? "TURN_OFF" : "MODE_CHANGE";
      await recordAction({
        siteId: site.id, source: "MANUAL", action: acao, socAtTime: o.soc,
        reason: `Ordem pelo WhatsApp: ${o.resumo} (${o.por})`,
        metadata: { canal: "whatsapp", carga: o.carga, ordemId: o.id, userName: o.por },
      });
      await addEvent(site.id, "ORDEM_REMOTA", `Ordem pelo WhatsApp: ${o.resumo} — ${o.por}`);
    },
    avisar: async (titulo, texto) => {
      await notifyOwner({ title: titulo, content: texto });
    },
  });
  registerAgenteRoutes(app, depsAgente);

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    }),
  );

  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000", 10);
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // Só no endereço local: quem chega de fora passa pelo nginx (127.0.0.1:80 → 3010) e pelo
  // Cloudflare Access. LISTEN_HOST permite outro endereço se um dia for preciso.
  const host = process.env.LISTEN_HOST?.trim() || "127.0.0.1";
  // Segundo endereço só com a API do agente (ex. 172.20.0.1, a ponte do Docker do Helios): o contêiner
  // do assistente não alcança 127.0.0.1 do host. Só /api/agente/v1/* (com apikey); nada do painel.
  // Sobe depois do painel, e nunca num endereço que o painel já cobre (curinga ou o mesmo): a
  // disputa pela porta derrubaria o painel.
  const hostAgente = process.env.AGENTE_LISTEN_HOST?.trim();
  const curinga = ["0.0.0.0", "::", "[::]"].includes(host);

  server.listen(port, host, () => {
    console.log(`Server running on http://${host}:${port}/`);
    if (hostAgente && !curinga && hostAgente !== host) {
      if (port !== preferredPort)
        console.warn(`[Agente] painel na porta ${port}, não na ${preferredPort}: o ufw e o BESS_URL do Helios apontam para a ${preferredPort}`);
      escutarAgente(hostAgente, port, depsAgente);
    } else if (hostAgente) {
      console.log(`[Agente] AGENTE_LISTEN_HOST=${hostAgente} já coberto por LISTEN_HOST=${host}; sem segundo servidor`);
    }
    // Leitura da FusionSolar + control-engine (v2). O laço v1 (startAutoFetch), que só
    // comandava a automação antiga por MQTT, saiu em 24/12/2026 junto com ela; por isso
    // USE_MVP_V2_CONTROL não escolhe mais nada.
    console.log("[Boot] Leitura da FusionSolar + control-engine ATIVOS (o painel não comanda a carga)");
    startAdaptivePolling();
    // Telemetria completa: grava o pacote bruto que a FusionSolar já entrega.
    // Sem consultas a mais; não participa do controle. TELEMETRY_CAPTURE=off desliga.
    if (isTelemetryCaptureEnabled()) {
      setRawKpiListener((devTypeId, items) => { void captureFusionSolarKpi(devTypeId, items); });
      console.log("[Boot] Telemetria completa ATIVA (captura do pacote bruto da FusionSolar)");
    }

    if (isHuaweiAlarmPollingEnabled() && isFusionSolarConfigured()) {
      const yields = { count: 0 };
      const run = async () => {
        try {
          const r = await sweepHuaweiAlarms({
            yields,
            listSites: async () => (await getAllSites())
              .filter((x) => !!x.fusionsolarPlantCode)
              .map((x) => ({ id: x.id, name: x.name, plantCode: x.fusionsolarPlantCode as string })),
            anySiteCritical: async () => {
              for (const x of await getAllSites()) {
                if ((await getSiteRuntimeState(x.slug))?.inCriticalZone) return true;
              }
              return false;
            },
            fetchAlarms: (codes, begin, end) => getFusionSolarClient().getAlarmListOrNull(codes, begin, end),
            listOpen: async () => (await getActiveAlarms()).map((a) => ({ siteId: a.siteId, type: a.type })),
            open: (a) => openAlarmIfMissing(a.siteId, a.severity, a.type, a.description),
            close: (a) => closeAlarmsByType(a.type, a.siteId),
            notify: async (siteName, message) => {
              try { await notifyOwner({ title: `⚠️ ALARME CRÍTICO — ${siteName}`, content: message }); } catch { /* canal de saída é opcional */ }
            },
          });
          console.log("[HuaweiAlarms]", JSON.stringify(r));
        } catch (e) {
          console.warn("[HuaweiAlarms] erro:", e instanceof Error ? e.message : e);
        }
      };
      setTimeout(() => { void run(); setInterval(() => void run(), HUAWEI_ALARM_INTERVAL_MS); }, HUAWEI_ALARM_FIRST_DELAY_MS);
      console.log("[Boot] Alarmes do fabricante: consulta a cada 30 min (primeira em 5 min)");
    }
    // Alertas de energia (SOC baixo, bombas ligadas sem sol, carga noturna alta):
    // só observa e avisa; nada de atuação. ENERGY_ALERTS=off desliga.
    if (isEnergyAlertsEnabled()) {
      const cfg = energyAlarmConfigFromEnv();
      const watched = (process.env.ENERGY_ALERT_SITES ?? "barragem").split(",").map((s) => s.trim()).filter(Boolean);
      const run = async () => {
        try {
          const r = await sweepEnergyAlarms({
            config: cfg,
            sites: watched,
            // Planta com controlador da usina: piso das bombas da última regra lida e relé/contatores
            // ao vivo (só leitura recente; sem ela o relé fica "sem leitura" e nada se afirma).
            controller: (slug) => {
              const rule = getControllerRule(slug)?.rule;
              // Sem bombas na regra (Piscinão: a guarda só tem os poços): os alertas seguem como antes, sem a
              // visão do controlador, que é toda montada sobre o piso e o relé das bombas.
              if (!rule || !rule.pumps) return null;
              const w = getRelayLive(slug);
              const fresh = !!w && w.ok && Date.now() - w.readAt.getTime() < 60_000;
              const di = redeAuxInput(slug);
              return {
                pumpsOff: rule.pumps.off,
                pumpsRelayClosed: fresh ? w!.relays[0] ?? null : null,
                pumpsContactorClosed: fresh ? w!.contactorConfirmed : null,
                wellsRelayClosed: fresh ? w!.relays[1] ?? null : null,
                wellsContactorClosed: fresh && di != null ? w!.inputs[di - 1] ?? null : null,
              };
            },
            listSites: async () => (await getAllSites()).map((x) => ({ id: x.id, slug: x.slug, name: x.name })),
            latestReading: async (siteId) => {
              const rows = await getReadings(siteId, 2);
              const last = rows.length ? rows[rows.length - 1] : null;
              if (!last) return null;
              const num = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
              return { soc: num(last.soc), loadKw: num(last.loadPower), batteryKw: num(last.batteryPower), at: new Date(last.createdAt) };
            },
            listOpen: async (siteId) => (await getActiveAlarms(siteId)).map((a) => a.type),
            open: (siteId, a) => openAlarmIfMissing(siteId, a.severity, a.type, a.description),
            close: (siteId, type) => closeAlarmsByType(type, siteId),
            event: (siteId, type, description) => addEvent(siteId, type, description),
            notify: async (siteName, a) => {
              const title = a.severity === "CRITICAL" ? `⚠️ ALARME CRÍTICO — ${siteName}` : `⚠️ Aviso — ${siteName}`;
              try { await notifyOwner({ title, content: a.description }); } catch { /* canal de saída é opcional */ }
            },
          });
          if (r.opened || r.closed) console.log("[EnergyAlerts]", JSON.stringify(r));
        } catch (e) {
          console.warn("[EnergyAlerts] erro:", e instanceof Error ? e.message : e);
        }
      };
      setTimeout(() => { void run(); setInterval(() => void run(), 60_000); }, 20_000);
      console.log(`[Boot] Alertas de energia ativos (${watched.join(", ")}): SOC crítico ${cfg.socCritico}%, SOC noite ${cfg.socNoite}%, bombas ≥ ${cfg.bombaKw} kW das ${cfg.noiteInicio}h às ${cfg.noiteFim}h`);
    }
    // Poços com o contator fechado e sem consumo por 30 min (Piscinão; ver pocos-alarm.ts). Só observa e
    // avisa. POCOS_ALERT=off desliga.
    if (isPocosAlertEnabled()) {
      const sweepPocos = createPocosSweep({
        listSites: async () => (await getAllSites()).map((x) => ({ id: x.id, slug: x.slug, name: x.name })),
        // Contator: leitura direta do relé quando existe, senão a do controlador da usina (mesma escada de
        // bess.liveWaveshare); consumo: leitura direta do SmartLogger. Só leituras recentes.
        reading: (slug) => {
          const now = Date.now();
          let contactorClosed: boolean | null = null;
          const w = getRelayLive(slug);
          if (w) {
            const di = redeAuxInput(slug);
            contactorClosed = w.ok && di != null && now - w.readAt.getTime() < 60_000 ? w.inputs[di - 1] ?? null : null;
          } else {
            const pi = getControllerRelay(slug);
            const live = pi ? relayAsLive(pi, now) : null;
            contactorClosed = live && live.ok && live.ageMs < 90_000 ? live.rede?.closed ?? null : null;
          }
          const sl = getLiveSnapshot(slug);
          const kw = sl && sl.ok && now - sl.readAt.getTime() < 60_000 ? sl.values.loadKw : null;
          return { contactorClosed, loadKw: typeof kw === "number" && Number.isFinite(kw) ? kw : null };
        },
        listOpen: async (siteId) => (await getActiveAlarms(siteId)).map((a) => a.type),
        open: (siteId, d) => openAlarmIfMissing(siteId, "WARNING", ALARM_POCOS_SEM_CONSUMO, d),
        close: (siteId) => closeAlarmsByType(ALARM_POCOS_SEM_CONSUMO, siteId),
        event: (siteId, d) => addEvent(siteId, ALARM_POCOS_SEM_CONSUMO, d),
        notify: async (siteName, d) => {
          try { await notifyOwner({ title: `⚠️ Aviso — ${siteName}`, content: d }); } catch { /* canal de saída é opcional */ }
        },
      });
      const runPocos = async () => {
        try {
          const r = await sweepPocos();
          if (r.opened || r.closed) console.log("[PocosAlerts]", JSON.stringify(r));
        } catch (e) {
          console.warn("[PocosAlerts] erro:", e instanceof Error ? e.message : e);
        }
      };
      setTimeout(() => { void runPocos(); setInterval(() => void runPocos(), 60_000); }, 30_000);
      console.log("[Boot] Aviso de poços sem consumo ativo (contator fechado e consumo abaixo da faixa por 30 min).");
    }
    // Vídeo das câmeras: go2rtc como processo filho, só em 127.0.0.1. CAMERA_STREAMS=off desliga.
    if (isCameraStreamingEnabled()) {
      listCameras().then((cams) => {
        if (cams.length === 0) { console.log("[Camera] nenhuma câmera cadastrada; go2rtc não iniciado"); return; }
        getCameraStreamer(getStorageRoot()).start(cams);
      }).catch((e) => console.warn("[Camera] não li o cadastro de câmeras:", e instanceof Error ? e.message : e));
    }
    // Snapshot diário da operação da bomba (recovery + cron horário)
    startPumpDailyJob();
    // Leitura AO VIVO do SmartLogger direto da usina (camada 1 da escada de
    // fontes). Só lê e grava em smartlogger_live; não toca no controle da bomba.
    // SMARTLOGGER_LIVE=off desliga. Ver smartlogger-live.ts.
    startSmartloggerLive().catch((e) =>
      console.warn("[SmartloggerLive] falhou ao iniciar:", e instanceof Error ? e.message : e));
    // Regra em uso no controlador da usina (Pi): só lê, para a tela não mostrar a
    // faixa antiga do banco onde quem comanda é o Pi. Sem CONTROLLER_RULE_HOSTS não faz nada.
    startControllerRuleLive();
    startControllerRelayLive();
    // Relé lido pelo controlador da usina (Pi) sem leitura direta: RELE_OFFLINE quando o Pi não lê o relé
    // ou não responde por 30 min (ver controller-relay-alarm.ts). Só observa e avisa.
    // CONTROLLER_RELAY_ALERT=off desliga.
    const relaySlugs = () => parseRelayHosts(process.env.CONTROLLER_RELAY_HOSTS)
      .map((h) => h.slug).filter((slug) => !hasWaveshareController(slug));
    if (isControllerRelayAlertEnabled() && relaySlugs().length > 0) {
      const sweepRelay = createControllerRelaySweep({
        listSites: async () => (await getAllSites()).map((x) => ({ id: x.id, slug: x.slug, name: x.name })),
        slugs: relaySlugs,
        live: (slug) => getControllerRelay(slug),
        listOpen: async (siteId) => (await getActiveAlarms(siteId)).map((a) => a.type),
        open: async (siteId, d) => { await openAlarmIfMissing(siteId, "CRITICAL", ALARM_TYPE_RELE_OFFLINE, d); },
        close: async (siteId) => { await closeAlarmsByType(ALARM_TYPE_RELE_OFFLINE, siteId); },
        event: async (siteId, type, d) => { await addEvent(siteId, type, d); },
        notify: async (siteName, d) => {
          try { await notifyOwner({ title: `⚠️ ALARME CRÍTICO — ${siteName}`, content: d }); } catch { /* canal de saída é opcional */ }
        },
      });
      const runRelay = async () => {
        try {
          const r = await sweepRelay();
          if (r.opened || r.closed) console.log("[ControllerRelayAlarm]", JSON.stringify(r));
        } catch (e) {
          console.warn("[ControllerRelayAlarm] erro:", e instanceof Error ? e.message : e);
        }
      };
      setTimeout(() => { void runRelay(); setInterval(() => void runRelay(), 30_000); }, 35_000);
      console.log(`[Boot] Alarme do relé lido pelo controlador ativo (${relaySlugs().join(", ")}): RELE_OFFLINE após 30 min sem leitura.`);
    }
    // SUPERVISÃO do relé Waveshare (braço atuador da bomba) — Fase 1 do Caminho 2.
    // Só leitura: estado do relé + retorno do contator para a tela e os alarmes
    // RELE_OFFLINE / DIVERGENCIA_RETORNO. Não comanda nada. WAVESHARE_LIVE=off desliga.
    if (isWaveshareLiveEnabled()) {
      startWaveshareLive().catch((e) =>
        console.warn("[WaveshareLive] falhou ao iniciar:", e instanceof Error ? e.message : e));
      const runRele = async () => {
        try {
          const r = await sweepWaveshareAlarms({
            listSites: async () => (await getAllSites()).map((x) => ({ id: x.id, slug: x.slug, name: x.name })),
            listOpen: async (siteId) => (await getActiveAlarms(siteId)).map((a) => a.type),
            open: (siteId, a) => openAlarmIfMissing(siteId, a.severity, a.type, a.description),
            close: (siteId, type) => closeAlarmsByType(type, siteId),
            event: (siteId, type, description) => addEvent(siteId, type, description),
            notify: async (siteName, a) => {
              const title = a.severity === "CRITICAL" ? `⚠️ ALARME CRÍTICO — ${siteName}` : `⚠️ Aviso — ${siteName}`;
              try { await notifyOwner({ title, content: a.description }); } catch { /* canal de saída é opcional */ }
            },
          });
          if (r.opened || r.closed) console.log("[WaveshareAlarms]", JSON.stringify(r));
        } catch (e) {
          console.warn("[WaveshareAlarms] erro:", e instanceof Error ? e.message : e);
        }
      };
      setTimeout(() => { void runRele(); setInterval(() => void runRele(), 30_000); }, 25_000);
      console.log("[Boot] Supervisão do relé Waveshare ativa (RELE_OFFLINE / DIVERGENCIA_RETORNO).");
    }
  });
}

startServer().catch(console.error);
