import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { publicProcedure, protectedProcedure, adminProcedure, router } from "./_core/trpc";
import { z } from "zod";
import { eq, desc, and, gte, lt, inArray, asc, sql } from "drizzle-orm";
import { bessActions, bessConfig as bessConfigTable, bessState, bessReadings, smartloggerLive } from "../drizzle/schema";
import { distributeRunningTime } from "./pump-stats-runtime";
import { getPumpHours } from "./pump-hours";
import { usersRouter, invitationsRouter, sitesRouter, whatsappRouter, systemAdminEndpoints } from "./admin-routes";
import { encerrar as encerrarNaCentral } from "./central";
import { triggerSitePoll } from "./poll-scheduler";
import { getLiveSnapshot } from "./smartlogger-live";
import { getRelayLive, hasWaveshareController, redeAuxInput } from "./waveshare-live";
import { getControllerActions, getControllerRule, hasControllerRule } from "./controller-rule";
import { getControllerRelay, relayAsLive } from "./controller-relay";
import {
  getDb,
  getAllSites,
  getSiteBySlug,
  getBessState,
  upsertBessState,
  addReading,
  getReadings,
  getReadingsByDate,
  addEvent,
  getRecentEvents,
  getAllRecentEvents,
  getActiveAlarms,
  addAlarm,
  openAlarmIfMissing,
  closeAlarmsByType,
  recordAction,
  getBessConfig,
  upsertBessConfig,
  upsertSite,
  seedMultiSiteData,
  seedDefaultConfigs,
  getReports,
  getReportsByPeriod,
  getLatestReport,
  getReportTrends,
  getReportsCount,
  getSetting,
  upsertSetting,
  getAllSettings,
} from "./db";
import { getFusionSolarClient, isFusionSolarConfigured } from "./fusionsolar";
import { getSiteRuntimeState, decideAction } from "./control-engine";
import { notifyOwner } from "./_core/notification";
import { generateSiteReport, generateAllReports, generateAndNotify, getSchedulerSettings, SETTING_SCHEDULER_ENABLED, SETTING_DAILY_HOUR, SETTING_WEEKLY_DAY } from "./report-generator";

import { telemetryRouter } from "./telemetry-api";
import { cameraRouter } from "./camera-api";
import { manualsRouter } from "./manuals-api";

// ── Notification helper for critical alarms ──
async function notifyCriticalAlarm(siteName: string, message: string) {
  try {
    await notifyOwner({
      title: `⚠️ ALARME CRÍTICO — ${siteName}`,
      content: message,
    });
  } catch (e) {
    console.warn("[Notification] Falha ao enviar notificação:", e);
  }
}

// Seed data on first load
let seeded = false;
async function ensureSeeded() {
  if (!seeded) {
    await seedMultiSiteData();
    await seedDefaultConfigs();
    seeded = true;
  }
}

// ── Discovery throttle: only try getDevList once every 30 min ──
const _lastDiscoveryAttempt: Record<string, number> = {};
const DISCOVERY_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes

// ── Shared FusionSolar fetch logic (used by endpoint + auto-fetch) ──
export async function fetchFusionSolarData(slug: string) {
  await ensureSeeded();
  const site = await getSiteBySlug(slug);
  if (!site) return { success: false, message: "Site não encontrado." };

  if (!site.fusionsolarPlantCode) {
    return { success: false, message: "FusionSolar não configurada para este site." };
  }
  if (!isFusionSolarConfigured()) {
    return { success: false, message: "Credenciais FusionSolar não configuradas no servidor." };
  }

  try {
    const client = getFusionSolarClient();

    // Auto-discover device IDs if not yet configured (throttled to 1x per 30 min)
    let batteryDevIdStr = "";
    let inverterDevIdStr = "";

    if (site.fusionsolarDeviceIds) {
      const devIds = JSON.parse(site.fusionsolarDeviceIds);
      batteryDevIdStr = Array.isArray(devIds) ? devIds.join(",") : String(devIds);
    }
    if (site.fusionsolarInverterIds) {
      const invIds = JSON.parse(site.fusionsolarInverterIds);
      inverterDevIdStr = Array.isArray(invIds) ? invIds.join(",") : String(invIds);
    }

    // Auto-discover if missing (throttled)
    if (!batteryDevIdStr || !inverterDevIdStr) {
      const lastAttempt = _lastDiscoveryAttempt[slug] ?? 0;
      const now = Date.now();
      if (now - lastAttempt > DISCOVERY_COOLDOWN_MS) {
        _lastDiscoveryAttempt[slug] = now;
        try {
          const discovered = await client.discoverDeviceIds(site.fusionsolarPlantCode);
          if (!batteryDevIdStr && discovered.batteryIds.length > 0) {
            batteryDevIdStr = discovered.batteryIds.join(",");
            await upsertSite({ slug, fusionsolarDeviceIds: JSON.stringify(discovered.batteryIds) } as any);
            console.log(`[FusionSolar] Auto-discovered battery IDs for ${slug}: ${batteryDevIdStr}`);
          }
          if (!inverterDevIdStr && discovered.inverterIds.length > 0) {
            inverterDevIdStr = discovered.inverterIds.join(",");
            await upsertSite({ slug, fusionsolarInverterIds: JSON.stringify(discovered.inverterIds) } as any);
            console.log(`[FusionSolar] Auto-discovered inverter IDs for ${slug}: ${inverterDevIdStr}`);
          }
        } catch (discErr) {
          console.warn(`[FusionSolar] Auto-discovery failed for ${slug} (next attempt in 30min):`, discErr);
        }
      } else {
        const minutesLeft = Math.round((DISCOVERY_COOLDOWN_MS - (now - lastAttempt)) / 60000);
        console.log(`[FusionSolar] Discovery throttled for ${slug} — next attempt in ${minutesLeft}min`);
      }
    }

    // ── STRATEGY A: Device-level data (ideal — gives SOC, power, temperature) ──
    if (batteryDevIdStr) {
      const telemetry = await client.getFullTelemetry(
        batteryDevIdStr,
        site.fusionsolarPlantCode,
        inverterDevIdStr || undefined
      );

      if (telemetry.success && telemetry.data) {
        const d = telemetry.data;
        const soc = d.battery_soc ?? 0;
        const soh = d.battery_soh;
        const batteryPower = d.battery_power;
        const batteryTemperature = d.battery_temperature;
        const pvPower = telemetry.inverterData?.active_power ?? telemetry.stationData?.day_power ?? 0;
        const battDischarge = batteryPower && batteryPower < 0 ? Math.abs(batteryPower) : 0;
        const battCharge = batteryPower && batteryPower > 0 ? batteryPower : 0;
        const loadPower = Math.max(0, pvPower + battDischarge - battCharge);

        await addReading(site.id, {
          soc, soh: soh ?? undefined,
          batteryPower: batteryPower ?? undefined,
          batteryTemperature: batteryTemperature ?? undefined,
          busVoltage: d.bus_voltage ?? undefined,
          pvPower, loadPower, valid: true,
        });

        await upsertBessState(site.id, {
          currentSoc: soc, currentSoh: soh ?? undefined,
          currentBatteryPower: batteryPower ?? undefined,
          currentTemperature: batteryTemperature ?? undefined,
          currentPvPower: pvPower, currentLoadPower: loadPower,
          lastTelemetryAt: new Date(), socSource: "fusionsolar" as const,
        });

        if (batteryTemperature && batteryTemperature > 45) {
          await addAlarm(site.id, "CRITICAL", "HIGH_TEMPERATURE",
            `Temperatura da bateria em ${batteryTemperature}°C — acima do limite seguro (45°C).`);
          notifyCriticalAlarm(site.name, `TEMPERATURA CRÍTICA DA BATERIA\n\nTemperatura: ${batteryTemperature}°C\nLimite seguro: 45°C\n\nVerifique a ventilação e o ambiente do BESS imediatamente.`);
        }

        if (telemetry.dataAge && telemetry.dataAge > 600) {
          await addAlarm(site.id, "WARNING", "STALE_DATA",
            `Dados da FusionSolar com atraso de ${Math.round(telemetry.dataAge / 60)} minutos.`);
        }

        return {
          success: true, source: "device" as const,
          message: `Dados atualizados (device-level): SOC=${soc}%${soh ? `, SOH=${soh}%` : ""}${batteryPower ? `, Bat=${batteryPower}kW` : ""}, FV=${pvPower.toFixed(1)}kW, Carga=${loadPower.toFixed(1)}kW`,
          data: { soc, soh, batteryPower, batteryTemperature, busVoltage: d.bus_voltage, pvPower, loadPower, dataAge: telemetry.dataAge },
        };
      }
      // Device-level failed — fall through to station-level
      console.warn(`[FusionSolar] Device-level fetch failed for ${slug}, trying station-level fallback...`);
    }

    // ── STRATEGY B: Station-level fallback (no SOC, but gives energy data) ──
    console.log(`[FusionSolar] Using station-level fallback for ${slug}...`);
    const stationData = await client.getStationRealKpi(site.fusionsolarPlantCode);

    // Also get the latest hourly KPI for discharge/charge data
    const now = Date.now();
    const hourlyData = await client.getStationHourKpi(site.fusionsolarPlantCode, now);

    // Extract the latest hour bucket
    let latestHour: Record<string, any> | null = null;
    if (Array.isArray(hourlyData) && hourlyData.length > 0) {
      // Find the most recent hour bucket
      for (const entry of hourlyData) {
        const items = entry?.dataItemMap;
        if (items && (!latestHour || (entry.collectTime > (latestHour as any)._collectTime))) {
          latestHour = { ...items, _collectTime: entry.collectTime };
        }
      }
    }

    const pvPower = stationData?.day_power ?? 0; // kWh today (not instantaneous, but best available)
    const dischargeCap = latestHour?.dischargeCap != null ? Number(latestHour.dischargeCap) : 0;
    const chargeCap = latestHour?.chargeCap != null ? Number(latestHour.chargeCap) : 0;
    const inverterPower = latestHour?.inverter_power != null ? Number(latestHour.inverter_power) : undefined;

    // Save partial reading (no SOC from station-level)
    await addReading(site.id, {
      soc: 0, // Unknown — station-level doesn't provide SOC
      pvPower: inverterPower ?? pvPower,
      loadPower: 0,
      valid: false, // Mark as partial/incomplete data
    });

    // Update state with available data (do NOT update SOC — keep existing value)
    await upsertBessState(site.id, {
      currentPvPower: inverterPower ?? pvPower,
      // Do NOT update currentSoc, lastTelemetryAt, or socSource — we don't have real SOC
    });

    const hasDeviceIds = !!site.fusionsolarDeviceIds;
    const reason = hasDeviceIds
      ? "API retornou erro (rate limit ou auth) — device IDs configurados mas chamada falhou"
      : "device IDs não configurados — configure na página Sistema";
    const msg = `Dados parciais (station-level): FV hoje=${pvPower.toFixed(1)}kWh` +
      (inverterPower != null ? `, Inversor última hora=${inverterPower.toFixed(2)}kWh` : "") +
      `, Descarga=${dischargeCap.toFixed(2)}kWh, Carga=${chargeCap.toFixed(2)}kWh` +
      ` | SOC NÃO DISPONÍVEL (${reason})`;

    console.warn(`[FusionSolar] ${slug}: ${msg}`);
    return {
      success: true, source: "station" as const,
      message: msg,
      data: { soc: null, pvPower: inverterPower ?? pvPower, dischargeCap, chargeCap },
    };
  } catch (error) {
    return { success: false, message: `Erro ao buscar dados: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export const appRouter = router({
  // Inline replacement for the deleted server/_core/systemRouter.ts.
  // Keeps the public `system.health` endpoint and re-exposes notifyOwner as an
  // admin-only mutation in case the frontend ever needs to trigger a manual
  // notification (currently it doesn't — alarms call notifyOwner directly).
  system: router({
    health: publicProcedure
      .input(z.object({ timestamp: z.number().min(0).optional() }).optional())
      .query(() => ({ ok: true })),
    serverTime: publicProcedure.query(() => ({ now: Date.now(), tz: "America/Sao_Paulo" })),
    info: systemAdminEndpoints.info,
    clearResolvedAlarms: systemAdminEndpoints.clearResolvedAlarms,
  }),
  users: usersRouter,
  invitations: invitationsRouter,
  sites: sitesRouter,
  whatsapp: whatsappRouter,
  auth: router({
    me: publicProcedure.query(opts => { if (!opts.ctx.user) return null; const { passwordHash, ...safe } = opts.ctx.user; return safe; }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      if (ctx.user) await encerrarNaCentral(ctx.user.id);
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  bess: router({
    // Leitura AO VIVO do SmartLogger (camada 1, direto da usina ~10s). Null se
    // o coletor não estiver rodando ou o site não tiver SmartLogger configurado.
    liveSmartlogger: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(({ input }) => {
        const snap = getLiveSnapshot(input.slug);
        if (!snap) return null;
        return {
          source: snap.source, ok: snap.ok, err: snap.err,
          readAt: snap.readAt, ageMs: Date.now() - snap.readAt.getTime(),
          ...snap.values,
        };
      }),
    // Estado ao vivo do relé Waveshare (controlador da bomba). Só leitura. null = não supervisionado.
    // Sem leitura direta do relé, usa o que o controlador da usina (Pi) leu (CONTROLLER_RELAY_HOSTS).
    liveWaveshare: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(({ input }) => {
        const snap = getRelayLive(input.slug);
        if (!snap) {
          const pi = getControllerRelay(input.slug);
          return pi ? relayAsLive(pi, Date.now()) : null;
        }
        // Contator da rede aérea: só quando a entrada dele está declarada em WAVESHARE_REDE_AUX.
        const di = redeAuxInput(input.slug);
        const rede = di == null ? null : { input: di, closed: snap.ok ? (snap.inputs[di - 1] ?? null) : null };
        return {
          source: "direto" as const,
          ok: snap.ok, err: snap.err,
          readAt: snap.readAt as Date | null, ageMs: Date.now() - snap.readAt.getTime(),
          pumpRelayClosed: snap.pumpRelayClosed,
          contactorConfirmed: snap.contactorConfirmed,
          relays: snap.relays,
          inputs: snap.inputs,
          rede,
          protocolVersion: snap.protocolVersion,
        };
      }),
    // Regra que o controlador da usina (Pi) está aplicando. Só leitura.
    // null = planta sem controlador que informe a regra (a tela usa o bess_config).
    // Manobras feitas pelo controlador da usina (Pi), lidas do registro dele. Só leitura. null = sem controlador.
    controllerActions: protectedProcedure
      .input(z.object({ slug: z.string(), days: z.number().int().min(1).max(31).default(2) }))
      .query(async ({ input }) => {
        if (!hasControllerRule(input.slug)) return null;
        try {
          const r = await getControllerActions(input.slug, input.days);
          return r && { ok: true as const, err: null, ...r };
        } catch (e) {
          return { ok: false as const, err: e instanceof Error ? e.message.slice(0, 120) : String(e), actions: [], truncated: false };
        }
      }),
    controllerRule: protectedProcedure
      .input(z.object({ slug: z.string() }))
      .query(({ input }) => {
        if (!hasControllerRule(input.slug)) return null;
        const live = getControllerRule(input.slug);
        return {
          ok: live?.ok ?? false, err: live ? live.err : "ainda sem leitura",
          readAt: live?.readAt ?? null, ageMs: live?.readAt ? Date.now() - live.readAt.getTime() : null,
          rule: live?.rule ?? null,
        };
      }),
    // ── List all sites with summary status ──
    sites: publicProcedure.query(async () => {
      await ensureSeeded();
      const sites = await getAllSites();
      const result = [];
      for (const site of sites) {
        const state = await getBessState(site.id);
        const alarms = await getActiveAlarms(site.id);
        result.push({
          id: site.id,
          slug: site.slug,
          name: site.name,
          description: site.description,
          bessCount: site.bessCount,
          bessCapacityKwh: site.bessCapacityKwh,
          bessModel: site.bessModel,
          pumpCount: site.pumpCount,
          pumpPowerCv: site.pumpPowerCv,
          pumpDescription: site.pumpDescription,
          controlMode: site.controlMode,
          fusionsolarConfigured: !!(site.fusionsolarDeviceIds && site.fusionsolarPlantCode),
          fusionsolarPlantCode: site.fusionsolarPlantCode ?? "",
          fusionsolarDeviceIds: site.fusionsolarDeviceIds ?? "",
          fusionsolarInverterIds: site.fusionsolarInverterIds ?? "",
          backgroundUrl: site.backgroundUrl ?? null,
          mqttTopic: site.mqttTopic ?? "",
          // State summary
          currentSoc: state?.currentSoc ?? 0,
          currentPvPower: state?.currentPvPower ?? 0,
          currentBatteryPower: state?.currentBatteryPower ?? 0,
          currentLoadPower: state?.currentLoadPower ?? 0,
          loadStatus: state?.loadStatus ?? "off",
          mode: state?.mode ?? "manual",
          healthStatus: state?.healthStatus ?? "healthy",
          mqttConnected: state?.mqttConnected ?? false,
          sonoffOnline: state?.sonoffOnline ?? false,
          activeAlarms: alarms.length,
        });
      }
      return result;
    }),

    // ── Get site details by slug ──
    siteDetail: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return null;
        const state = await getBessState(site.id);
        const config = await getBessConfig(site.id);
        const alarms = await getActiveAlarms(site.id);
        const cooldownMs = (config?.cooldownMinutes ?? 5) * 60 * 1000;
        const cooldownRemaining = state?.lastManeuverAt
          ? Math.max(0, cooldownMs - (Date.now() - new Date(state.lastManeuverAt).getTime()))
          : 0;
        return {
          site: {
            id: site.id,
            slug: site.slug,
            name: site.name,
            description: site.description,
            bessCount: site.bessCount,
            bessCapacityKwh: site.bessCapacityKwh,
            bessModel: site.bessModel,
            pumpCount: site.pumpCount,
            pumpPowerCv: site.pumpPowerCv,
            pumpDescription: site.pumpDescription,
            controlMode: site.controlMode,
            fusionsolarConfigured: !!(site.fusionsolarDeviceIds && site.fusionsolarPlantCode),
          },
          state: state ? {
            loadStatus: state.loadStatus,
            mode: state.mode,
            currentSoc: state.currentSoc,
            currentSoh: state.currentSoh,
            currentBatteryPower: state.currentBatteryPower,
            currentTemperature: state.currentTemperature,
            currentPvPower: state.currentPvPower,
            currentLoadPower: state.currentLoadPower,
            lowCounter: state.lowCounter,
            highCounter: state.highCounter,
            lastManeuverAt: state.lastManeuverAt,
            healthStatus: state.healthStatus,
            lastDecision: state.lastDecision,
            mqttConnected: state.mqttConnected,
            sonoffOnline: state.sonoffOnline,
            sonoffPower: state.sonoffPower ?? "UNKNOWN",
            lastTelemetryAt: (state as any).lastTelemetryAt ?? null,
            socSource: (state as any).socSource ?? "unknown",
            cooldownRemaining,
          } : null,
          config: config ? {
            socLowLimit: config.socLowLimit,
            socHighLimit: config.socHighLimit,
            cooldownMinutes: config.cooldownMinutes,
            lowReadingsRequired: config.lowReadingsRequired,
            highReadingsRequired: config.highReadingsRequired,
            presetName: config.presetName,
          } : {
            socLowLimit: 15, socHighLimit: 20, cooldownMinutes: 5,
            lowReadingsRequired: 2, highReadingsRequired: 3, presetName: "padrao",
          },
          activeAlarms: alarms,
        };
      }),

    // ── MVP v2: Unified site status (UI Home v2 polls this every 30s) ──
    getSiteStatus: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const runtime = await getSiteRuntimeState(input.slug);
        if (!runtime) return null;
        const decision = decideAction(runtime, new Date());
        const cooldownRemainingMs = runtime.state.cooldownUntil
          ? Math.max(0, runtime.state.cooldownUntil.getTime() - Date.now())
          : 0;

        // Últimas 12 leituras de loadPower (pra sparkline). Cheap query, usa só pelo slug atual.
        let recentLoadPower: number[] = [];
        try {
          const db = await getDb();
          if (db) {
            const recent = await db.select({ loadPower: bessReadings.loadPower })
              .from(bessReadings)
              .where(eq(bessReadings.siteId, runtime.site.id))
              .orderBy(desc(bessReadings.createdAt))
              .limit(12);
            recentLoadPower = recent
              .map(r => r.loadPower)
              .filter((v): v is number => v != null)
              .reverse();
          }
        } catch { /* swallow — sparkline opcional */ }

        return {
          site: {
            id: runtime.site.id,
            slug: runtime.site.slug,
            name: runtime.site.name,
            mqttTopic: runtime.site.mqttTopic,
            fusionsolarConfigured: !!(runtime.site.fusionsolarDeviceIds && runtime.site.fusionsolarPlantCode),
            backgroundUrl: runtime.site.backgroundUrl ?? null,
            cardCustomization: runtime.site.cardCustomization ?? null,
            pumpPowerCv: runtime.site.pumpPowerCv ?? 30,
            pumpCount: runtime.site.pumpCount ?? 1,
          },
          config: {
            socMinDesliga: runtime.config.socMinDesliga,
            socMinReliga: runtime.config.socMinReliga,
            socBlackout: runtime.config.socBlackout,
            horarioLiberacao: runtime.config.horarioLiberacao,
            horarioCorte: runtime.config.horarioCorte,
            margemZonaCritica: runtime.config.margemZonaCritica,
            intervaloPadrao: runtime.config.intervaloPadrao,
            intervaloCritico: runtime.config.intervaloCritico,
            intervaloNoturno: runtime.config.intervaloNoturno,
            intervaloBombaSemSolar: runtime.config.intervaloBombaSemSolar,
            cooldownAcao: runtime.config.cooldownAcao,
            maxSemTelemetria: runtime.config.maxSemTelemetria,
            controlMode: runtime.config.controlMode,
            overshootFactor: runtime.config.overshootFactor,
          },
          state: {
            loadStatus: runtime.state.loadStatus,
            sonoffPower: runtime.state.sonoffPower,
            sonoffOnline: runtime.state.sonoffOnline,
            mqttConnected: runtime.state.mqttConnected,
            currentSoc: runtime.state.currentSoc,
            currentBatteryPower: runtime.state.currentBatteryPower,
            currentLoadPower: runtime.state.currentLoadPower,
            currentPvPower: runtime.state.currentPvPower,
            currentTemperature: runtime.state.currentTemperature,
            healthStatus: runtime.state.healthStatus,
            lastDecision: runtime.state.lastDecision,
            lastTelemetryAt: runtime.state.lastTelemetryAt,
            cooldownUntil: runtime.state.cooldownUntil,
            pumpOnSinceTimestamp: runtime.state.pumpOnSinceTimestamp,
            pumpOnSecondsToday: runtime.state.pumpOnSecondsToday,
            loadFailureSince: runtime.state.loadFailureSince,
          },
          derived: {
            soc: runtime.soc,
            socSource: runtime.socSource,
            socAgeSeconds: runtime.socAgeSeconds,
            pumpState: runtime.pumpState,
            inCriticalZone: runtime.inCriticalZone,
            cooldownRemainingMs,
            loadHealth: runtime.site.mqttTopic
              ? (runtime.state.loadHealth ?? "UNKNOWN")
              // Read-only: sem automação pra cross-check, mas se há consumo real (load>0)
              // mostramos verde — igual Barragem em RUNNING_OK. Se zero, fica neutro.
              : ((runtime.state.currentLoadPower ?? 0) > 0.1 ? "RUNNING_OK" : "OFF_OK"),
            recentLoadPower,
          },
          nextAction: decision,
        };
      }),

    // ── Toggle mode for a site ──
    toggleMode: adminProcedure
      .input(z.object({ slug: z.string() }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { mode: "manual" as const };
        const state = await getBessState(site.id);
        const currentMode = state?.mode ?? "auto";
        const newMode = currentMode === "auto" ? "manual" : "auto";
        await upsertBessState(site.id, { mode: newMode });
        await addEvent(site.id, "MODE_CHANGE", `Modo alterado para ${newMode === "auto" ? "AUTOMÁTICO" : "MANUAL"}`);
        return { mode: newMode };
      }),

    // ── SOC readings history for a site ──
    readings: publicProcedure
      .input(z.object({ slug: z.string(), hours: z.number().min(1).max(168).default(4) }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return [];
        const rows = await getReadings(site.id, input.hours);
        return rows.map(r => ({
          soc: r.soc,
          soh: r.soh,
          batteryPower: r.batteryPower,
          batteryTemperature: r.batteryTemperature,
          pvPower: r.pvPower,
          loadPower: r.loadPower,
          timestamp: r.createdAt.getTime(),
        }));
      }),

    // ── Events for a site ──
    events: publicProcedure
      .input(z.object({ slug: z.string().optional() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        if (input.slug) {
          const site = await getSiteBySlug(input.slug);
          if (!site) return [];
          return getRecentEvents(site.id, 30);
        }
        return getAllRecentEvents(50);
      }),

    // ── Alarms (global or per site) ──
    alarms: publicProcedure
      .input(z.object({ slug: z.string().optional() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        if (input.slug) {
          const site = await getSiteBySlug(input.slug);
          if (!site) return [];
          return getActiveAlarms(site.id);
        }
        return getActiveAlarms();
      }),

    // ── Statistics for a site ──
    stats: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { min: 0, max: 0, avg: 0, count: 0 };
        const readings = await getReadings(site.id, 4);
        if (readings.length === 0) return { min: 0, max: 0, avg: 0, count: 0 };
        const socs = readings.map(r => r.soc);
        return {
          min: Math.round(Math.min(...socs) * 10) / 10,
          max: Math.round(Math.max(...socs) * 10) / 10,
          avg: Math.round((socs.reduce((a, b) => a + b, 0) / socs.length) * 10) / 10,
          count: socs.length,
        };
      }),

    // ── Get config for a site ──
    getConfig: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { socLowLimit: 15, socHighLimit: 20, cooldownMinutes: 5, lowReadingsRequired: 2, highReadingsRequired: 3, presetName: "padrao" };
        const config = await getBessConfig(site.id);
        return config ?? { socLowLimit: 15, socHighLimit: 20, cooldownMinutes: 5, lowReadingsRequired: 2, highReadingsRequired: 3, presetName: "padrao" };
      }),

    // ── Update config for a site ──
    updateConfig: adminProcedure
      .input(z.object({
        slug: z.string(),
        socLowLimit: z.number().min(5).max(50),
        socHighLimit: z.number().min(10).max(60),
        cooldownMinutes: z.number().min(1).max(30),
        lowReadingsRequired: z.number().min(1).max(10),
        highReadingsRequired: z.number().min(1).max(10),
        presetName: z.string(),
      }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, message: "Site não encontrado." };
        if (input.socHighLimit - input.socLowLimit < 5) {
          return { success: false, message: "O SOC de religação deve ser pelo menos 5 p.p. acima do SOC de desligamento." };
        }
        const { slug, ...configData } = input;
        await upsertBessConfig(site.id, configData);
        await addEvent(site.id, "MODE_CHANGE",
          `Configuração atualizada: Preset=${input.presetName}, Desliga<=${input.socLowLimit}%, Religa>=${input.socHighLimit}%, Cooldown=${input.cooldownMinutes}min`);
        return { success: true, message: `Configuração salva com sucesso. Preset: ${input.presetName}.` };
      }),

    // ── Weather (Open-Meteo, cache 10min) ──
    weather: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        const site = await getSiteBySlug(input.slug);
        if (!site) return null;
        if (site.lat == null || site.lng == null) return { configured: false as const };
        const { getWeatherFor } = await import("./weather");
        const data = await getWeatherFor(site.lat, site.lng);
        if (!data) return { configured: true as const, available: false as const };
        return { configured: true as const, available: true as const, ...data };
      }),

    // ─── MVP v2 endpoints ───

    // ── Pump operation stats (hours ON, kWh estimated, cycles) ──
    // Aggregates bess_actions TURN_ON/TURN_OFF pairs into time buckets.
    // For "today" buckets, augments with bess_state.pumpOnSecondsToday so the
    // current open interval (bomba ainda ligada) é contabilizado em tempo real.
    pumpStats: publicProcedure
      .input(z.object({
        slug: z.string(),
        range: z.enum(["day", "week", "month", "year"]).default("week"),
        anchor: z.number().optional(), // ms epoch — drilldown anchor (specific day/month)
      }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { buckets: [], totalHoursOn: 0, totalHoursRunning: 0, totalKwh: 0, totalKwhEffective: 0, totalCycles: 0, pumpKw: 0 };
        const db = await getDb();
        if (!db) return { buckets: [], totalHoursOn: 0, totalHoursRunning: 0, totalKwh: 0, totalKwhEffective: 0, totalCycles: 0, pumpKw: 0 };

        // CV → kW (1 CV ≈ 0.7355 kW). pumpPowerCv é potência por bomba; * pumpCount.
        const totalKwPump = (site.pumpPowerCv ?? 0) * (site.pumpCount ?? 0) * 0.7355;

        // Janela de busca + bucket size. Quando `anchor` vem definido, a janela
        // é fixada nesse ponto (mês ou dia específico) em vez de rolling até now.
        const now = new Date();
        const anchorDate = input.anchor ? new Date(input.anchor) : now;
        let from: Date;
        let to: Date;
        let bucketKind: "hour" | "day" | "month";
        let bucketCount: number;
        if (input.range === "day") {
          from = new Date(anchorDate); from.setHours(0, 0, 0, 0);
          to = new Date(from); to.setDate(to.getDate() + 1);
          bucketKind = "hour"; bucketCount = 24;
        } else if (input.range === "week") {
          from = new Date(anchorDate); from.setDate(from.getDate() - 6); from.setHours(0, 0, 0, 0);
          to = new Date(anchorDate); to.setHours(0, 0, 0, 0); to.setDate(to.getDate() + 1);
          bucketKind = "day"; bucketCount = 7;
        } else if (input.range === "month") {
          if (input.anchor) {
            // Mês específico (1º ao último dia do mês do anchor)
            from = new Date(anchorDate); from.setDate(1); from.setHours(0, 0, 0, 0);
            to = new Date(from); to.setMonth(to.getMonth() + 1);
            bucketCount = Math.round((to.getTime() - from.getTime()) / 86_400_000);
          } else {
            // Rolling 30 dias
            from = new Date(now); from.setDate(from.getDate() - 29); from.setHours(0, 0, 0, 0);
            to = new Date(now); to.setHours(0, 0, 0, 0); to.setDate(to.getDate() + 1);
            bucketCount = 30;
          }
          bucketKind = "day";
        } else {
          // 12 meses terminando no anchor (ou now)
          from = new Date(anchorDate); from.setMonth(from.getMonth() - 11); from.setDate(1); from.setHours(0, 0, 0, 0);
          to = new Date(anchorDate); to.setDate(1); to.setHours(0, 0, 0, 0); to.setMonth(to.getMonth() + 1);
          bucketKind = "month"; bucketCount = 12;
        }

        // Última ação ANTES do range pra saber se entrou ligado
        const priorRows = await db
          .select({ action: bessActions.action })
          .from(bessActions)
          .where(and(
            eq(bessActions.siteId, site.id),
            inArray(bessActions.action, ["TURN_ON", "TURN_OFF"]),
            lt(bessActions.timestamp, from),
          ))
          .orderBy(desc(bessActions.timestamp))
          .limit(1);

        // Sem fallback otimista: se não há TURN_ON/OFF registrados, gráfico fica vazio.
        // Inferir "estava ON antes" gera dados imprecisos (não sabemos quando ligou).
        // O v1 antigo (até 15:11 BRT 2026-04-26) não escreveu TURN_ON/OFF — esse hiato
        // é mostrado como zero. A partir do v2 a contagem fica precisa ao segundo.

        // Ações dentro do range [from, to), ascendente
        const rows = await db
          .select({ timestamp: bessActions.timestamp, action: bessActions.action })
          .from(bessActions)
          .where(and(
            eq(bessActions.siteId, site.id),
            inArray(bessActions.action, ["TURN_ON", "TURN_OFF"]),
            gte(bessActions.timestamp, from),
            lt(bessActions.timestamp, to),
          ))
          .orderBy(asc(bessActions.timestamp));

        // Reconstrói intervalos ON [start, end). Ainda ligada → end = now.
        const intervals: { start: Date; end: Date }[] = [];

        // Estado em `from` deduzido SOMENTE de eventos registrados:
        // só consideramos ON se houver um TURN_ON anterior (ou TURN_ON dentro do range).
        // Se a única evidência é um TURN_OFF dentro do range, NÃO inferimos — não
        // sabemos quando ligou (pode ter sido às 06h, 12h, etc.).
        let pendingStart: Date | null = priorRows[0]?.action === "TURN_ON" ? from : null;
        for (const a of rows) {
          const ts = a.timestamp instanceof Date ? a.timestamp : new Date(a.timestamp as unknown as string);
          if (a.action === "TURN_ON") {
            if (!pendingStart) pendingStart = ts;
          } else if (a.action === "TURN_OFF") {
            if (pendingStart) {
              intervals.push({ start: pendingStart, end: ts });
              pendingStart = null;
            }
          }
        }
        // Fecha interval pendente respeitando o limite do range (now p/ janela atual,
        // `to` p/ janela passada — assume bomba foi desligada no fim do range).
        const rangeEndMs = Math.min(now.getTime(), to.getTime());
        if (pendingStart) intervals.push({ start: pendingStart, end: new Date(rangeEndMs) });

        // Aloca buckets
        type Bucket = { label: string; ts: number; secondsOn: number; secondsRunning: number; cycles: number };
        const buckets: Bucket[] = [];
        for (let i = 0; i < bucketCount; i++) {
          const d = new Date(from);
          if (bucketKind === "hour") d.setHours(d.getHours() + i);
          else if (bucketKind === "day") d.setDate(d.getDate() + i);
          else d.setMonth(d.getMonth() + i);
          const label =
            bucketKind === "hour" ? `${String(d.getHours()).padStart(2, "0")}h`
            : bucketKind === "day" ? `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`
            : d.toLocaleDateString("pt-BR", { month: "short" });
          buckets.push({ label, ts: d.getTime(), secondsOn: 0, secondsRunning: 0, cycles: 0 });
        }

        // Distribui intervalos pelos buckets
        function bucketIndexFor(t: number): number {
          for (let i = buckets.length - 1; i >= 0; i--) {
            if (t >= buckets[i].ts) return i;
          }
          return -1;
        }
        function bucketEnd(i: number): number {
          return i + 1 < buckets.length ? buckets[i + 1].ts : to.getTime();
        }
        for (const iv of intervals) {
          const startMs = iv.start.getTime();
          const endMs = iv.end.getTime();
          const startIdx = Math.max(0, bucketIndexFor(startMs));
          const endIdx = Math.max(0, bucketIndexFor(endMs - 1));
          for (let i = startIdx; i <= endIdx; i++) {
            const segStart = Math.max(startMs, buckets[i].ts);
            const segEnd = Math.min(endMs, bucketEnd(i));
            if (segEnd > segStart) {
              buckets[i].secondsOn += (segEnd - segStart) / 1000;
            }
          }
          // Conta o ciclo no bucket onde começou
          if (startIdx >= 0 && startIdx < buckets.length) {
            buckets[startIdx].cycles += 1;
          }
        }

        // Tempo EFETIVO da bomba operando: soma intervalos entre leituras
        // consecutivas onde a anterior teve loadHealth=RUNNING_OK. Cada leitura
        // representa o estado vigente de seu createdAt até a próxima leitura.
        const readingRows = await db
          .select({ createdAt: bessReadings.createdAt, loadHealth: bessReadings.loadHealth })
          .from(bessReadings)
          .where(and(
            eq(bessReadings.siteId, site.id),
            gte(bessReadings.createdAt, from),
            lt(bessReadings.createdAt, to),
          ))
          .orderBy(asc(bessReadings.createdAt));

        distributeRunningTime(readingRows, buckets, {
          rangeEndMs: Math.min(now.getTime(), to.getTime()),
          bucketIndexFor,
          bucketEndOf: bucketEnd,
        });

        const result = buckets.map((b) => ({
          label: b.label,
          ts: b.ts,
          hoursOn: +(b.secondsOn / 3600).toFixed(2),
          hoursRunning: +(b.secondsRunning / 3600).toFixed(2),
          kwhEstimado: +((b.secondsOn / 3600) * totalKwPump).toFixed(2),
          kwhEfetivo: +((b.secondsRunning / 3600) * totalKwPump).toFixed(2),
          cycles: b.cycles,
        }));

        const totalHoursOn = +result.reduce((s, b) => s + b.hoursOn, 0).toFixed(2);
        const totalHoursRunning = +result.reduce((s, b) => s + b.hoursRunning, 0).toFixed(2);
        const totalKwh = +result.reduce((s, b) => s + b.kwhEstimado, 0).toFixed(2);
        const totalKwhEffective = +result.reduce((s, b) => s + b.kwhEfetivo, 0).toFixed(2);
        const totalCycles = result.reduce((s, b) => s + b.cycles, 0);

        return {
          buckets: result,
          totalHoursOn, totalHoursRunning,
          totalKwh, totalKwhEffective,
          totalCycles,
          pumpKw: +totalKwPump.toFixed(2),
        };
      }),

    // List actions log (audit) for a site
    getActions: publicProcedure
      .input(z.object({
        slug: z.string(),
        limit: z.number().min(1).max(1000).default(50),
        /** Período (ms epoch). Sem eles, vale só o limite: as mais recentes. */
        from: z.number().optional(),
        to: z.number().optional(),
        sources: z.array(z.enum(["AUTO", "MANUAL", "BLACKOUT", "SYSTEM"])).optional(),
        actions: z.array(z.enum(["TURN_ON", "TURN_OFF", "MODE_CHANGE", "CONFIG_CHANGE", "ALERT"])).optional(),
      }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return [];
        const db = await getDb();
        if (!db) return [];
        const where = [eq(bessActions.siteId, site.id)];
        if (input.from != null) where.push(gte(bessActions.timestamp, new Date(input.from)));
        if (input.to != null) where.push(lt(bessActions.timestamp, new Date(input.to)));
        if (input.sources?.length) where.push(inArray(bessActions.source, input.sources));
        if (input.actions?.length) where.push(inArray(bessActions.action, input.actions));
        // LEFT JOIN com users pra trazer nome/email de quem fez cada ação manual.
        // Importação dinâmica evita ciclo com schema (já está na escopo do file).
        const { users } = await import("../drizzle/schema");
        const rows = await db
          .select({
            id: bessActions.id,
            siteId: bessActions.siteId,
            timestamp: bessActions.timestamp,
            source: bessActions.source,
            action: bessActions.action,
            socAtTime: bessActions.socAtTime,
            socSource: bessActions.socSource,
            pumpStateBefore: bessActions.pumpStateBefore,
            pumpStateAfter: bessActions.pumpStateAfter,
            reason: bessActions.reason,
            userId: bessActions.userId,
            metadata: bessActions.metadata,
            userName: users.name,
            userEmail: users.email,
          })
          .from(bessActions)
          .leftJoin(users, eq(bessActions.userId, users.id))
          .where(and(...where))
          .orderBy(desc(bessActions.timestamp))
          .limit(input.limit);
        return rows;
      }),

    // Update v2 config fields (additive — v1 fields untouched)
    updateConfigV2: adminProcedure
      .input(z.object({
        slug: z.string(),
        socMinDesliga: z.number().int().min(5).max(60).optional(),
        socMinReliga: z.number().int().min(10).max(80).optional(),
        socBlackout: z.number().int().min(5).max(40).optional(),
        horarioLiberacao: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        horarioCorte: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        margemZonaCritica: z.number().int().min(0).max(20).optional(),
        intervaloPadrao: z.number().int().min(2).max(60).optional(),
        intervaloCritico: z.number().int().min(1).max(15).optional(),
        intervaloNoturno: z.number().int().min(15).max(240).optional(),
        intervaloBombaSemSolar: z.number().int().min(1).max(30).optional(),
        cooldownAcao: z.number().int().min(0).max(30).optional(),
        maxSemTelemetria: z.number().int().min(5).max(120).optional(),
        overshootFactor: z.number().min(0).max(0.2).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, message: "Site não encontrado." };

        const db = await getDb();
        if (!db) return { success: false, message: "DB indisponível." };

        // Carrega config atual pra validação cruzada
        const current = (await db.select().from(bessConfigTable).where(eq(bessConfigTable.siteId, site.id)).limit(1))[0];
        if (!current) return { success: false, message: "Config não encontrada." };

        const next = {
          socMinDesliga: input.socMinDesliga ?? current.socMinDesliga,
          socMinReliga: input.socMinReliga ?? current.socMinReliga,
          socBlackout: input.socBlackout ?? current.socBlackout,
          horarioLiberacao: input.horarioLiberacao ?? current.horarioLiberacao,
          horarioCorte: input.horarioCorte ?? current.horarioCorte,
          margemZonaCritica: input.margemZonaCritica ?? current.margemZonaCritica,
          intervaloPadrao: input.intervaloPadrao ?? current.intervaloPadrao,
          intervaloCritico: input.intervaloCritico ?? current.intervaloCritico,
          intervaloNoturno: input.intervaloNoturno ?? current.intervaloNoturno,
          intervaloBombaSemSolar: input.intervaloBombaSemSolar ?? current.intervaloBombaSemSolar,
          cooldownAcao: input.cooldownAcao ?? current.cooldownAcao,
          maxSemTelemetria: input.maxSemTelemetria ?? current.maxSemTelemetria,
          overshootFactor: input.overshootFactor ?? current.overshootFactor,
        };

        if (next.socMinReliga - next.socMinDesliga < 3) {
          return { success: false, message: "socMinReliga deve ser pelo menos 3 p.p. acima de socMinDesliga (histerese)." };
        }
        if (next.socBlackout >= next.socMinDesliga) {
          return { success: false, message: "socBlackout deve ser menor que socMinDesliga." };
        }
        if (next.horarioLiberacao >= next.horarioCorte) {
          return { success: false, message: "horarioLiberacao deve ser anterior a horarioCorte." };
        }

        await db.update(bessConfigTable).set(next).where(eq(bessConfigTable.siteId, site.id));

        await db.insert(bessActions).values({
          siteId: site.id,
          source: "MANUAL",
          action: "CONFIG_CHANGE",
          reason: `Configuração alterada${ctx.user ? ` por ${ctx.user.name ?? ctx.user.email ?? "admin"}` : ""}`,
          userId: ctx.user?.id ?? null,
          metadata: { ...next, userName: ctx.user?.name ?? null, userEmail: ctx.user?.email ?? null },
        });

        // Força reagendamento com a config nova — não espera o timer atual
        triggerSitePoll(input.slug);

        return { success: true, message: "Configuração v2 atualizada." };
      }),

    // Toggle controlMode AUTO ↔ MANUAL no bess_config
    setControlMode: adminProcedure
      .input(z.object({ slug: z.string(), mode: z.enum(["AUTO", "MANUAL"]) }))
      .mutation(async ({ input, ctx }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, message: "Site não encontrado." };

        const db = await getDb();
        if (!db) return { success: false, message: "DB indisponível." };

        await db.update(bessConfigTable).set({ controlMode: input.mode }).where(eq(bessConfigTable.siteId, site.id));

        await db.insert(bessActions).values({
          siteId: site.id,
          source: "MANUAL",
          action: "MODE_CHANGE",
          reason: `controlMode → ${input.mode}${ctx.user ? ` (por ${ctx.user.name ?? ctx.user.email ?? "admin"})` : ""}`,
          userId: ctx.user?.id ?? null,
          metadata: { mode: input.mode, userName: ctx.user?.name ?? null, userEmail: ctx.user?.email ?? null },
        });

        // Mudou pra AUTO ou MANUAL — força reavaliação imediata
        triggerSitePoll(input.slug);

        return { success: true, message: `Modo de controle: ${input.mode}` };
      }),

    // ── Simulate SOC tick for a site (demo/fallback) ──
    simulateTick: publicProcedure
      .input(z.object({ slug: z.string() }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { soc: 0, healthStatus: "healthy", loadStatus: "off" };
        const state = await getBessState(site.id);
        const config = await getBessConfig(site.id);
        const socLow = config?.socLowLimit ?? 15;
        const socHigh = config?.socHighLimit ?? 20;
        const lowRequired = config?.lowReadingsRequired ?? 2;
        const highRequired = config?.highReadingsRequired ?? 3;
        const currentSoc = state?.currentSoc ?? 50;

        const delta = (Math.random() - 0.45) * 2;
        const newSoc = Math.round(Math.max(5, Math.min(100, currentSoc + delta)) * 10) / 10;
        const pvPower = Math.round(Math.max(0, 30 * Math.sin(Date.now() / 3600000 * Math.PI) + (Math.random() - 0.5) * 5) * 10) / 10;
        const battPower = Math.round((-5 + Math.random() * 15) * 10) / 10;
        const temp = Math.round((28 + Math.random() * 6) * 10) / 10;

        await addReading(site.id, {
          soc: newSoc, soh: state?.currentSoh ?? 99, batteryPower: battPower,
          batteryTemperature: temp, pvPower, loadPower: Math.abs(battPower) + pvPower * 0.3,
        });

        let lowCounter = state?.lowCounter ?? 0;
        let highCounter = state?.highCounter ?? 0;
        let healthStatus: "healthy" | "attention" | "degraded" | "critical" = "healthy";
        let lastDecision = "";
        let loadStatus = state?.loadStatus ?? "on";

        if (newSoc <= socLow) {
          lowCounter++;
          highCounter = 0;
          if (lowCounter >= lowRequired && loadStatus === "on") {
            loadStatus = "off"; lowCounter = 0; healthStatus = "critical";
            lastDecision = `SOC em ${newSoc}% — CARGA DESLIGADA automaticamente (${lowRequired} leituras <= ${socLow}%).`;
            await addEvent(site.id, "LOAD_OFF", lastDecision);
            // Notify owner of critical auto-shutdown
            notifyCriticalAlarm(site.name, `CARGA DESLIGADA automaticamente.\n\nSOC: ${newSoc}%\nLimite: ${socLow}%\nLeituras consecutivas: ${lowRequired}\n\nA carga será religada quando o SOC atingir ${socHigh}%.`);
          } else {
            healthStatus = lowCounter >= lowRequired ? "critical" : "attention";
            lastDecision = `SOC em ${newSoc}% — abaixo do limite (${socLow}%). Contador LOW: ${lowCounter}/${lowRequired}.`;
          }
        } else if (newSoc >= socHigh) {
          highCounter++;
          lowCounter = 0;
          if (highCounter >= highRequired && loadStatus === "off") {
            loadStatus = "on"; highCounter = 0; healthStatus = "healthy";
            lastDecision = `SOC em ${newSoc}% — CARGA RELIGADA automaticamente (${highRequired} leituras >= ${socHigh}%).`;
            await addEvent(site.id, "LOAD_ON", lastDecision);
          } else if (highCounter >= highRequired && loadStatus === "on") {
            highCounter = highRequired; healthStatus = "healthy";
            lastDecision = `SOC em ${newSoc}% — acima do limite (${socHigh}%). Carga já ligada. Estabilizado.`;
          } else {
            healthStatus = "healthy";
            lastDecision = `SOC em ${newSoc}% — acima do limite (${socHigh}%). Contador HIGH: ${highCounter}/${highRequired}.`;
          }
        } else {
          healthStatus = lowCounter > 0 ? "degraded" : "attention";
          lastDecision = `SOC em ${newSoc}% — zona morta (${socLow + 1}-${socHigh - 1}%). Estado mantido.`;
        }

        await upsertBessState(site.id, {
          currentSoc: newSoc, currentBatteryPower: battPower, currentTemperature: temp,
          currentPvPower: pvPower, currentLoadPower: Math.abs(battPower) + pvPower * 0.3,
          loadStatus, lowCounter, highCounter, healthStatus, lastDecision,
          lastManeuverAt: (loadStatus !== (state?.loadStatus ?? "on")) ? new Date() : undefined,
        });

        return { soc: newSoc, healthStatus, loadStatus };
      }),

    // ═══════════════════════════════════════════════════════
    // Energy Trend (daily chart like FusionSolar)
    // ═══════════════════════════════════════════════════════

    // Horas de bomba por dia, por carga, pela potência medida (só leitura; exige login).
    pumpHours: protectedProcedure
      .input(z.object({ slug: z.string(), days: z.number().int().min(7).max(400) }))
      .query(async ({ input }) => {
        const site = await getSiteBySlug(input.slug);
        if (!site) return null;
        return getPumpHours(site.id, input.slug, input.days);
      }),

    // ── Histórico agregado (SÓ LEITURA) do gráfico "Energia ao longo do tempo".
    //    Média de solar, consumo e SOC por faixa. Onde há leitura direta da usina (gravada a cada
    //    30 s em smartlogger_live), usa ela com faixa fina: hoje 5 min, 7 dias 30 min, 30 dias 2 h.
    //    Sem leitura direta, usa a nuvem (bess_readings, ~15 min): hoje 15 min, 7 dias 2 h, 30 dias 6 h.
    //    Nenhuma coleta nova: só lê o que já está gravado. A média é feita no banco (GROUP BY).
    energyHistory: publicProcedure
      .input(z.object({ slug: z.string(), days: z.union([z.literal(1), z.literal(7), z.literal(30)]) }))
      .query(async ({ input }) => {
        type P = { t: number; pv: number | null; load: number | null; soc: number | null };
        const site = await getSiteBySlug(input.slug);
        const db = await getDb();
        if (!site || !db) return { bucketMinutes: 0, from: 0, source: "cloud" as const, points: [] as P[] };
        const now = new Date();
        const from = input.days === 1
          ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) // meia-noite local (servidor em -03)
          : new Date(now.getTime() - input.days * 86_400_000);
        const num = (v: unknown) => (v == null ? null : Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : null);

        // 1) Leitura direta, agregada no banco.
        const liveMin = input.days === 1 ? 5 : input.days === 7 ? 30 : 120;
        const sec = liveMin * 60;
        const bucket = sql`FLOOR(UNIX_TIMESTAMP(${smartloggerLive.createdAt}) / ${sec}) * ${sec}`;
        const live = await db
          .select({
            k: sql<number>`${bucket}`,
            pv: sql<number | null>`AVG(GREATEST(${smartloggerLive.pvPowerKw}, 0))`,
            load: sql<number | null>`AVG(GREATEST(${smartloggerLive.loadKw}, 0))`,
            soc: sql<number | null>`AVG(${smartloggerLive.soc})`,
          })
          .from(smartloggerLive)
          .where(and(eq(smartloggerLive.siteId, site.id), eq(smartloggerLive.ok, true), gte(smartloggerLive.createdAt, from)))
          .groupBy(bucket)
          .orderBy(bucket);
        const liveMs = liveMin * 60_000;
        // Só usa a direta se ela cobre o começo do período (senão o início ficaria em branco).
        const useLive = live.length > 0 && Number(live[0].k) * 1000 <= from.getTime() + 3 * liveMs;

        let bucketMinutes: number;
        let filled: P[];
        if (useLive) {
          bucketMinutes = liveMin;
          filled = live.map((r) => ({ t: Number(r.k) * 1000, pv: num(r.pv), load: num(r.load), soc: num(r.soc) }));
        } else {
          // 2) Nuvem (como antes, com faixa de 15 min para hoje).
          bucketMinutes = input.days === 1 ? 15 : input.days === 7 ? 120 : 360;
          const rows = await db
            .select({ at: bessReadings.createdAt, soc: bessReadings.soc, pv: bessReadings.pvPower, load: bessReadings.loadPower })
            .from(bessReadings)
            .where(and(eq(bessReadings.siteId, site.id), eq(bessReadings.valid, true), gte(bessReadings.createdAt, from)))
            .orderBy(asc(bessReadings.createdAt));
          const ms = bucketMinutes * 60_000;
          const acc = new Map<number, { pv: number[]; load: number[]; soc: number[] }>();
          for (const r of rows) {
            const k = Math.floor(new Date(r.at).getTime() / ms) * ms;
            const b = acc.get(k) ?? { pv: [], load: [], soc: [] };
            if (r.pv != null) b.pv.push(Math.max(0, r.pv));
            if (r.load != null) b.load.push(Math.max(0, r.load));
            if (r.soc != null) b.soc.push(r.soc);
            acc.set(k, b);
          }
          const avg = (a: number[]) => (a.length ? Math.round((a.reduce((s, v) => s + v, 0) / a.length) * 10) / 10 : null);
          filled = Array.from(acc.entries()).sort(([a], [b]) => a - b)
            .map(([t, b]) => ({ t, pv: avg(b.pv), load: avg(b.load), soc: avg(b.soc) }));
        }
        // Lacuna longa (3+ faixas sem leitura, ex.: link caído) vira ponto nulo: o
        // gráfico interrompe a linha em vez de desenhar uma reta inventada por cima.
        const ms = bucketMinutes * 60_000;
        const points: P[] = [];
        for (const p of filled) {
          const prev = points[points.length - 1];
          if (prev && p.t - prev.t > 3 * ms) points.push({ t: prev.t + ms, pv: null, load: null, soc: null });
          points.push(p);
        }
        return { bucketMinutes, from: from.getTime(), source: (useLive ? "direct" : "cloud") as "direct" | "cloud", points };
      }),

    energyTrend: publicProcedure
      .input(z.object({ slug: z.string(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, points: [], yieldKwh: 0 };

        const readings = await getReadingsByDate(site.id, input.date);

        // Map readings to raw chart points
        const rawPoints = readings.map((r: any) => {
          const t = new Date(r.createdAt);
          const battPower = r.batteryPower ?? 0;
          return {
            timestamp: t.getTime(),
            pvOutput: Math.max(0, r.pvPower ?? 0),
            essDischarge: battPower < 0 ? Math.abs(battPower) : 0,
            essCharge: battPower > 0 ? battPower : 0,
            loadPower: r.loadPower ?? 0,
            soc: r.soc ?? 0,
          };
        });

        // Aggregate into 5-minute buckets to reduce noise
        const BUCKET_MS = 5 * 60 * 1000; // 5 minutes
        const bucketMap = new Map<number, typeof rawPoints>();
        for (const p of rawPoints) {
          const bucketKey = Math.floor(p.timestamp / BUCKET_MS) * BUCKET_MS;
          if (!bucketMap.has(bucketKey)) bucketMap.set(bucketKey, []);
          bucketMap.get(bucketKey)!.push(p);
        }

        const points = Array.from(bucketMap.entries())
          .sort(([a], [b]) => a - b)
          .map(([bucketTs, bucket]) => {
            const avg = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
            const t = new Date(bucketTs);
            const hh = String(t.getHours()).padStart(2, "0");
            const mm = String(t.getMinutes()).padStart(2, "0");
            return {
              time: `${hh}:${mm}`,
              timestamp: bucketTs,
              pvOutput: Math.round(avg(bucket.map(b => b.pvOutput)) * 100) / 100,
              essDischarge: Math.round(avg(bucket.map(b => b.essDischarge)) * 100) / 100,
              essCharge: Math.round(avg(bucket.map(b => b.essCharge)) * 100) / 100,
              loadPower: Math.round(avg(bucket.map(b => b.loadPower)) * 100) / 100,
              soc: Math.round(avg(bucket.map(b => b.soc)) * 10) / 10,
            };
          });

        // Calculate daily yield (sum of PV output * interval in hours)
        let yieldKwh = 0;
        for (let i = 1; i < points.length; i++) {
          const dt = (points[i].timestamp - points[i - 1].timestamp) / 3600000; // hours
          yieldKwh += points[i].pvOutput * dt;
        }

        return { success: true, points, yieldKwh: Math.round(yieldKwh * 100) / 100 };
      }),

    // ═══════════════════════════════════════════════════════
    // FusionSolar Real Integration Endpoints
    // ═══════════════════════════════════════════════════════

    // ── Check FusionSolar integration status ──
    fusionsolarStatus: publicProcedure.query(async () => {
      const configured = isFusionSolarConfigured();
      if (!configured) {
        return {
          configured: false,
          connected: false,
          message: "Credenciais FusionSolar não configuradas. Defina FUSIONSOLAR_USERNAME e FUSIONSOLAR_SYSTEM_CODE.",
        };
      }
      try {
        const client = getFusionSolarClient();
        const loggedIn = await client.login();
        return {
          configured: true,
          connected: loggedIn,
          message: loggedIn ? "Conectado à FusionSolar API." : "Falha na autenticação FusionSolar.",
        };
      } catch (error) {
        return {
          configured: true,
          connected: false,
          message: `Erro ao conectar: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }),

    // ── Discover stations and devices from FusionSolar ──
    fusionsolarDiscover: publicProcedure.mutation(async () => {
      if (!isFusionSolarConfigured()) {
        return { success: false, message: "FusionSolar não configurada.", stations: [], devices: [] };
      }
      try {
        const client = getFusionSolarClient();
        const stations = await client.getStationList();
        const allDevices: Array<{ stationCode: string; devices: any[] }> = [];
        for (const station of stations) {
          const devices = await client.getDeviceList(station.stationCode);
          allDevices.push({ stationCode: station.stationCode, devices });
        }
        return { success: true, message: `Encontradas ${stations.length} planta(s).`, stations, devices: allDevices };
      } catch (error) {
        return { success: false, message: `Erro: ${error instanceof Error ? error.message : String(error)}`, stations: [], devices: [] };
      }
    }),

    // ── Fetch real-time data from FusionSolar for a site ──
    fusionsolarFetch: publicProcedure
      .input(z.object({ slug: z.string() }))
      .mutation(async ({ input }) => {
        return fetchFusionSolarData(input.slug);
      }),

    // ── Fetch alarms from FusionSolar for a site ──
    fusionsolarAlarms: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site || !site.fusionsolarPlantCode || !isFusionSolarConfigured()) {
          return { configured: false, alarms: [] };
        }
        try {
          const client = getFusionSolarClient();
          const now = Date.now();
          const alarms = await client.getAlarmList(
            site.fusionsolarPlantCode,
            now - 7 * 24 * 60 * 60 * 1000, // last 7 days
            now
          );
          return {
            configured: true,
            alarms: alarms.map(a => ({
              id: a.alarmId,
              name: a.alarmName,
              device: a.devName,
              severity: a.severity === 1 ? "CRITICAL" : a.severity === 2 ? "MAJOR" : a.severity === 3 ? "MINOR" : "WARNING",
              time: a.raiseTime,
              station: a.stationName,
            })),
          };
        } catch (error) {
          return { configured: true, alarms: [] };
        }
      }),

    // ── Configure FusionSolar device IDs for a site ──
    configureSite: publicProcedure
      .input(z.object({
        slug: z.string(),
        fusionsolarDeviceIds: z.string().optional(),
        fusionsolarInverterIds: z.string().optional(),
        fusionsolarPlantCode: z.string().optional(),
        mqttTopic: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, message: "Site não encontrado." };

        const updateData: Record<string, unknown> = {};
        if (input.fusionsolarDeviceIds !== undefined) updateData.fusionsolarDeviceIds = input.fusionsolarDeviceIds;
        if (input.fusionsolarInverterIds !== undefined) updateData.fusionsolarInverterIds = input.fusionsolarInverterIds;
        if (input.fusionsolarPlantCode !== undefined) updateData.fusionsolarPlantCode = input.fusionsolarPlantCode;
        if (input.mqttTopic !== undefined) updateData.mqttTopic = input.mqttTopic;

        if (Object.keys(updateData).length === 0) {
          return { success: false, message: "Nenhum campo para atualizar." };
        }

        await upsertSite({ slug: input.slug, ...updateData } as any);
        await addEvent(site.id, "CONFIG_CHANGE", `Configuração do site atualizada: ${JSON.stringify(updateData)}`);
        return { success: true, message: "Configuração do site atualizada com sucesso." };
      }),

    // ── Manual SOC update ──
    updateSoc: publicProcedure
      .input(z.object({
        slug: z.string(),
        soc: z.number().min(0).max(100),
      }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, message: "Site não encontrado." };

        await upsertBessState(site.id, {
          currentSoc: input.soc,
          socSource: "manual",
          lastTelemetryAt: new Date(),
        });

        await addEvent(site.id, "SOC_MANUAL", `SOC atualizado manualmente para ${input.soc.toFixed(1)}%`);
        console.log(`[ManualSOC] ${site.slug}: SOC atualizado para ${input.soc.toFixed(1)}% (fonte=manual)`);

        return { success: true, message: `SOC atualizado para ${input.soc.toFixed(1)}%` };
      }),

    // ── Integration status summary ──
    integrationStatus: publicProcedure.query(async () => {
      await ensureSeeded();
      const fsConfigured = isFusionSolarConfigured();
      let fsConnected = false;
      if (fsConfigured) {
        try {
          const client = getFusionSolarClient();
          fsConnected = await client.login();
        } catch { /* ignore */ }
      }
      const sites = await getAllSites();
      const siteStatuses = [];
      for (const site of sites) {
        siteStatuses.push({
          slug: site.slug,
          name: site.name,
          fusionsolarConfigured: !!(site.fusionsolarDeviceIds && site.fusionsolarPlantCode),
          controlMode: site.controlMode,
        });
      }
      return {
        fusionsolar: { configured: fsConfigured, connected: fsConnected },
        sites: siteStatuses,
      };
    }),

    // ── Reports: list reports ──
    reports: publicProcedure
      .input(z.object({
        slug: z.string().optional(),
        limit: z.number().min(1).max(200).default(20),
        page: z.number().min(1).default(1),
      }))
      .query(async ({ input }) => {
        await ensureSeeded();
        let siteId: number | undefined;
        if (input.slug) {
          const site = await getSiteBySlug(input.slug);
          if (site) siteId = site.id;
        }
        const offset = (input.page - 1) * input.limit;
        const [reports, totalCount] = await Promise.all([
          getReports(siteId, input.limit, offset),
          getReportsCount(siteId),
        ]);
        return {
          items: reports.map(r => ({
            id: r.id,
            siteId: r.siteId,
            reportType: r.reportType,
            periodStart: r.periodStart,
            periodEnd: r.periodEnd,
            avgSoc: r.avgSoc,
            minSoc: r.minSoc,
            maxSoc: r.maxSoc,
            avgPvPower: r.avgPvPower,
            maxPvPower: r.maxPvPower,
            avgLoadPower: r.avgLoadPower,
            maxLoadPower: r.maxLoadPower,
            avgBatteryPower: r.avgBatteryPower,
            avgTemperature: r.avgTemperature,
            maxTemperature: r.maxTemperature,
            totalReadings: r.totalReadings,
            loadOnMinutes: r.loadOnMinutes,
            estimatedEnergyKwh: r.estimatedEnergyKwh,
            totalEvents: r.totalEvents,
            totalAlarms: r.totalAlarms,
            maneuverCount: r.maneuverCount,
            notificationSent: r.notificationSent,
            createdAt: r.createdAt,
          })),
          totalCount,
          page: input.page,
          pageSize: input.limit,
          totalPages: Math.ceil(totalCount / input.limit),
        };
      }),

    // ── Reports: trend data for charts ──
    reportTrends: publicProcedure
      .input(z.object({
        slug: z.string().optional(),
        reportType: z.enum(["daily", "weekly"]).optional(),
        limit: z.number().min(1).max(500).default(100),
        sinceDays: z.number().min(1).max(365).optional(),
      }))
      .query(async ({ input }) => {
        await ensureSeeded();
        let siteId: number | undefined;
        if (input.slug) {
          const site = await getSiteBySlug(input.slug);
          if (site) siteId = site.id;
        }
        let since: Date | undefined;
        if (input.sinceDays) {
          since = new Date(Date.now() - input.sinceDays * 24 * 60 * 60 * 1000);
        }
        return getReportTrends({
          siteId,
          reportType: input.reportType,
          limit: input.limit,
          since,
        });
      }),

    // ── Reports: generate on-demand report ──
    generateReport: publicProcedure
      .input(z.object({
        slug: z.string(),
        reportType: z.enum(["daily", "weekly"]),
      }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const site = await getSiteBySlug(input.slug);
        if (!site) return { success: false, message: "Site não encontrado." };

        const now = new Date();
        const periodStart = input.reportType === "daily"
          ? new Date(now.getTime() - 24 * 60 * 60 * 1000)
          : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

        const result = await generateSiteReport(
          site.id, site.name, input.reportType, periodStart, now,
          { skipDedup: true } // On-demand: always generate
        );
        return {
          success: result.success,
          message: result.message,
          report: result.report ? {
            avgSoc: result.report.avgSoc,
            minSoc: result.report.minSoc,
            maxSoc: result.report.maxSoc,
            loadOnMinutes: result.report.loadOnMinutes,
            estimatedEnergyKwh: result.report.estimatedEnergyKwh,
            totalEvents: result.report.totalEvents,
            totalAlarms: result.report.totalAlarms,
            maneuverCount: result.report.maneuverCount,
          } : null,
        };
      }),

    // ── Reports: generate all + notify ──
    generateAllReports: publicProcedure
      .input(z.object({ reportType: z.enum(["daily", "weekly"]) }))
      .mutation(async ({ input }) => {
        await ensureSeeded();
        const { results, notified } = await generateAndNotify(input.reportType, { skipDedup: true });
        return {
          success: results.some(r => r.success),
          notified,
          reports: results.map(r => ({
            siteName: r.siteName,
            success: r.success,
            message: r.message,
          })),
        };
      }),

    // ── Scheduler Settings ──
    schedulerSettings: publicProcedure
      .query(async () => {
        return getSchedulerSettings();
      }),

    updateSchedulerSettings: publicProcedure
      .input(z.object({
        enabled: z.boolean().optional(),
        dailyHour: z.number().min(0).max(23).optional(),
        weeklyDay: z.number().min(0).max(6).optional(),
      }))
      .mutation(async ({ input }) => {
        if (input.enabled !== undefined) {
          await upsertSetting(SETTING_SCHEDULER_ENABLED, String(input.enabled), "Habilitar/desabilitar scheduler automático de relatórios");
        }
        if (input.dailyHour !== undefined) {
          await upsertSetting(SETTING_DAILY_HOUR, String(input.dailyHour), "Hora do dia (0-23) para gerar relatórios diários");
        }
        if (input.weeklyDay !== undefined) {
          await upsertSetting(SETTING_WEEKLY_DAY, String(input.weeklyDay), "Dia da semana (0=Dom, 1=Seg, ..., 6=Sáb) para relatórios semanais");
        }
        return getSchedulerSettings();
      }),
  }),

  // Telemetria completa por equipamento (somente leitura).
  telemetry: telemetryRouter,
  camera: cameraRouter,
  // Biblioteca de manuais + catálogo de falhas (falha → causa + solução).
  manuals: manualsRouter,
});

export type AppRouter = typeof appRouter;
