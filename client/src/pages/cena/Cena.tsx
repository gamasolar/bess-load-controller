/**
 * "Cena única" da planta (/planta/:slug/sinotico), fiel ao canvas de design do operador:
 * celular = artboard "Cena única" (390×844); tela larga = "Cena única na tela grande" (1440×920).
 *
 * Só leitura: usa as rotas que já existem. Potência, bateria e consumo vêm da leitura direta da usina
 * (camada 1, a cada 10 s); a nuvem (camada 2) entra quando a direta falta e para o que só ela tem
 * (inversores, entradas, saúde da bateria, energia do dia). Nada do laço de controle é tocado.
 *
 * Convenção do projeto: não citar a marca do equipamento de automação em texto visível.
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation, useRoute } from "wouter";
import { trpc } from "@/lib/trpc";
import DcView from "./DcView";
import { useControllerNext } from "@/components/controle/ControllerRule";
import { buildCena, type InvData, type PlantData, type Sel, type UiState } from "./cena-vals";
import mobileSrc from "./cena.dc.html?raw";
import monitorSrc from "./cena-monitor.dc.html?raw";

type Point = { rawKey: string; value: number | string | null };
type Device = { kind: string; name: string | null; points: Point[] };

/** Carga medida de cada planta: o back só conhece um consumo por site. */
const SITE = {
  barragem: {
    bomba: { name: "Bombas", sys: true },
    rede: { name: "Rede aérea", desc: "2 poços", measured: false, k: "K2", note: "Sem medição própria: o consumo medido da planta é das bombas." },
  },
  piscinao: {
    bomba: { name: "Bomba do café", sys: false },
    // Relação do operador (06/12/2026): ~50 CV, ~30 kW com tudo ligado.
    rede: { name: "Rede aérea", desc: "4 bombas, 50 CV", measured: true, k: "K1", note: "Submersas de 7,5, 12,5 e 15 CV e centrífuga de 15 CV. O consumo medido da planta é desta rede." },
  },
} as const;
/** Bomba ligada pelo consumo (o relé da Barragem ainda não está no contator). Base das plantas ~4–6 kW. */
const PUMP_MIN_KW = 15;
/** Rede aérea do Piscinão ligada: consumo acima da base (~4 kW). */
const REDE_MIN_KW = 8;
const ACT: Record<string, string> = { TURN_ON: "Ligou", TURN_OFF: "Desligou", MODE_CHANGE: "Mudou o modo", CONFIG_CHANGE: "Mudou a configuração", ALERT: "Alerta" };
const SRC: Record<string, string> = { AUTO: "automático", MANUAL: "manual", BLACKOUT: "proteção", SYSTEM: "sistema" };

const nn = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pt = (d: Device, key: string) => nn(d.points.find((p) => p.rawKey === key)?.value);

/** Mesma regra da tela anterior (tipos reais de bess_alarms; HUAWEI_* pela descrição). */
function alarmTarget(type: string, description: string): Sel {
  const t = type.toUpperCase();
  if (t.startsWith("HUAWEI_")) {
    const who = description.split(":")[0].toUpperCase();
    if (/\bINV/.test(who)) return "inv";
    if (/BESS|ESS|BATT/.test(who)) return "bat";
    return "ctrl";
  }
  if (/^SOC_|BATT/.test(t)) return "bat";
  if (/BOMBA|CARGA|LOAD|PUMP/.test(t)) return "bomba";
  return "ctrl";
}

/** Entradas (MPPT) em uso de um inversor: as que já geraram ≥1% da energia total dele. */
function inverter(d: Device): InvData {
  const total = pt(d, "mppt_total_cap") ?? 0;
  const mppt: number[] = [], volts: number[] = [];
  for (let n = 1; n <= 12; n++) {
    const cap = pt(d, `mppt_${n}_cap`);
    if (cap == null || total <= 0 || cap < total * 0.01) continue;
    const a = Math.max(0, pt(d, `pv${2 * n - 1}_i`) ?? 0) + Math.max(0, pt(d, `pv${2 * n}_i`) ?? 0);
    mppt.push(a);
    const u = pt(d, `pv${2 * n - 1}_u`);
    if (u != null && u > 200) volts.push(u);
  }
  // Sem corrente com as vizinhas gerando de verdade (com a usina limitada todas ficam perto de zero).
  const sorted = [...mppt].sort((a, b) => a - b), median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const dead = median > 1 ? mppt.findIndex((a) => a < 0.1) : -1;
  return {
    name: (d.name ?? "Inversor").replace(/^INV/i, "Inversor "),
    kw: pt(d, "active_power"), temp: pt(d, "temperature"), mppt, dead,
    vdc: volts.length ? volts.reduce((a, b) => a + b, 0) / volts.length : null,
    idc: mppt.length ? mppt.reduce((a, b) => a + b, 0) : null,
    acA: pt(d, "a_i"),
  };
}

/** "BESS (Barragem)" no banco → "Barragem" na tela, como no canvas. */
const plantName = (n: string) => n.replace(/^BESS\s*\((.+)\)$/i, "$1");

function when(ts: string | Date): string {
  const t = new Date(ts), now = new Date();
  const hhmm = t.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(t)) / 86_400_000);
  return diff === 0 ? "hoje " + hhmm : diff === 1 ? "ontem " + hhmm : t.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + " " + hhmm;
}

function useWide() {
  const q = "(min-width: 1100px)";
  const [wide, setWide] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const on = () => setWide(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, []);
  return wide;
}

export default function Cena() {
  const [, params] = useRoute("/planta/:slug/sinotico");
  const [, navigate] = useLocation();
  const slug = (params?.slug ?? "barragem") as "barragem" | "piscinao";
  const wide = useWide();
  const [ui, setUi] = useState<UiState>({ sel: slug === "piscinao" ? "rede" : "bomba", layer: "pot" });
  useEffect(() => { setUi({ sel: slug === "piscinao" ? "rede" : "bomba", layer: "pot" }); }, [slug]);

  const sites = trpc.bess.sites.useQuery(undefined, { refetchInterval: 60_000 }).data ?? [];
  const status = trpc.bess.getSiteStatus.useQuery({ slug }, { refetchInterval: 30_000 }).data;
  const tele = trpc.telemetry.site.useQuery({ slug }, { refetchInterval: 60_000, retry: false }).data;
  const sl = trpc.bess.liveSmartlogger.useQuery({ slug }, { refetchInterval: 10_000, retry: false }).data;
  const wave = trpc.bess.liveWaveshare.useQuery({ slug }, { refetchInterval: 10_000, retry: false }).data;
  const { q: ruleQ, items: next } = useControllerNext(slug);
  const alarms = (trpc.bess.alarms.useQuery({ slug }, { refetchInterval: 60_000 }).data ?? []).filter((a) => a.active);
  const actions = trpc.bess.getActions.useQuery({ slug, limit: 2 }, { refetchInterval: 60_000 }).data ?? [];
  const hist = trpc.bess.energyHistory.useQuery({ slug, days: 1 }, { refetchInterval: 5 * 60_000 }).data;
  const cams = trpc.camera.list.useQuery(undefined, { refetchInterval: 5 * 60_000, retry: false }).data ?? [];

  const data: PlantData | null = useMemo(() => {
    if (!status) return null;
    const cfg = SITE[slug] ?? SITE.barragem;
    const devices = (tele?.devices ?? []) as unknown as Device[];
    const ess = devices.filter((d) => d.kind === "ess").sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const invDev = devices.filter((d) => d.kind === "inverter").sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const fresh = !!sl && sl.ok && sl.ageMs < 30_000;
    const slEss = fresh ? nn(sl!.essPowerKw) : null;
    const soc = (fresh ? nn(sl!.soc) : null) ?? nn(status.derived.soc) ?? nn(status.state.currentSoc);
    const pv = (fresh ? nn(sl!.pvPowerKw) : null) ?? nn(status.state.currentPvPower);
    // Direta: negativo carregando (conferido 05/12). Na tela, + carrega.
    const bat = (slEss != null ? -slEss : null) ?? nn(status.state.currentBatteryPower);
    const load = (fresh ? nn(sl!.loadKw) : null) ?? nn(status.state.currentLoadPower);
    const invs = invDev.map(inverter);
    const busV = (fresh ? nn(sl!.voltageAbV) : null) ?? (invDev.length ? pt(invDev[0], "ab_u") : null);
    const busHz = invDev.length ? pt(invDev[0], "elec_freq") : null;
    const sum = (list: Device[], key: string) => { const v = list.map((d) => pt(d, key)).filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    const sohs = ess.map((d) => pt(d, "battery_soh")).filter((x): x is number => x != null);
    const socs = ess.map((d) => pt(d, "battery_soc")).filter((x): x is number => x != null);
    // Gráfico: faixas desde a meia-noite, do tamanho que o histórico devolve (5 min com leitura direta).
    const step = Math.max(1, hist?.bucketMinutes || 30), slots = Math.round(1440 / step);
    const series: Array<{ pv: number | null; load: number | null }> = Array.from({ length: slots }, () => ({ pv: null, load: null }));
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    for (const p of hist?.points ?? []) {
      const i = Math.floor((p.t - midnight.getTime()) / (step * 60_000));
      if (i >= 0 && i < slots) series[i] = { pv: p.pv, load: p.load };
    }
    const peaks = series.map((p) => p.pv).filter((x): x is number => x != null);
    const relay = !wave ? null : !wave.ok || wave.ageMs > 30_000 ? "sem leitura" : wave.pumpRelayClosed ? "fechado" : "aberto";
    // Retorno do K1 (DI1): o servidor só manda true/false quando a entrada está declarada como cabeada.
    const k1 = !wave || wave.contactorConfirmed == null ? null : !wave.ok || wave.ageMs > 30_000 ? "sem leitura" as const : wave.contactorConfirmed ? "fechado" as const : "aberto" as const;
    const pumpCount = status.site.pumpCount ?? 1;
    const pumpOn = cfg.bomba.sys && (load ?? 0) >= PUMP_MIN_KW;
    // Contator da rede pelo retorno no relé (quando a entrada está cabeada e declarada no servidor).
    const wr = (wave as { rede?: { closed: boolean | null } | null } | null | undefined)?.rede;
    const redeK = !wr ? null : !wave!.ok || wave!.ageMs > 30_000 || wr.closed == null ? "sem leitura" as const : wr.closed ? "fechado" as const : "aberto" as const;
    const redeOn = redeK === "fechado" ? true : redeK === "aberto" ? false : cfg.rede.measured ? (load ?? 0) >= REDE_MIN_KW : null;
    const first = alarms[0];
    const warnRaw = first ? alarmTarget(String(first.type ?? ""), String(first.description ?? "")) : null;
    const warnAt: Sel | null = warnRaw === "bomba" && slug === "piscinao" ? "rede" : warnRaw;
    const desc = first ? String(first.description ?? first.type ?? "") : "";
    const cam = (cams as Array<{ slug: string; cameras: Array<{ id: number }> }>).find((c) => c.slug === slug)?.cameras[0];
    const plural = pumpCount > 1;
    // Planta com controlador: só a regra dele, e só com leitura recente (next != null).
    const rule = next ? ruleQ?.rule ?? null : null;
    return {
      slug, name: plantName(status.site.name), fresh, readAt: fresh ? new Date(sl!.readAt) : status.state.lastTelemetryAt ? new Date(status.state.lastTelemetryAt) : null,
      soc, socs, units: Math.max(1, ess.length || 1), floor: rule ? rule.pumps.off : status.config.socMinDesliga, religa: rule ? rule.pumps.on : status.config.socMinReliga,
      win: rule ? `${rule.pumps.from} às ${rule.pumps.to}` : `${status.config.horarioLiberacao} às ${status.config.horarioCorte}`,
      mode: rule ? (rule.mode === "manual" ? "MANUAL" : "AUTO") : status.config.controlMode,
      ruleText: !ruleQ ? null : !rule || !next ? "Sem leitura recente do controlador da usina. A tela não mostra outra regra no lugar." : next.map((a) => `${a.label}: ${a.text}`).join(" "),
      pumpsNext: next?.find((a) => a.key === "pumps")?.text ?? null,
      ruleMissing: !!ruleQ && !rule,
      pv, bat, load, busV, busHz,
      genKwh: sum(invDev, "day_cap"), peakKw: peaks.length ? Math.max(...peaks) : null,
      soh: sohs.length ? sohs.map((v) => Math.round(v) + "%").join(" e ") : null,
      chargedKwh: sum(ess, "charge_cap"), dischargedKwh: sum(ess, "discharge_cap"),
      invs, series,
      bomba: {
        name: cfg.bomba.name, many: cfg.bomba.sys && plural, n: cfg.bomba.sys ? pumpCount : 1,
        cv: cfg.bomba.sys ? `${plural ? pumpCount + " × " : ""}${status.site.pumpPowerCv ?? 30} CV` : "100 CV",
        sys: cfg.bomba.sys, on: pumpOn, kw: pumpOn ? load : null, relay, contactor: k1, todaySec: cfg.bomba.sys && !ruleQ ? status.state.pumpOnSecondsToday ?? null : null,
      },
      rede: { name: cfg.rede.name, desc: cfg.rede.desc, measured: cfg.rede.measured, on: redeOn, kw: redeOn && cfg.rede.measured ? load : null, k: cfg.rede.k, note: cfg.rede.note, contactor: redeK },
      loggerOk: fresh,
      warnAt, warnTag: desc.length > 30 ? desc.slice(0, 29) + "…" : desc, alarmCount: alarms.length,
      log: actions.map((a) => ({
        when: when(a.timestamp),
        what: (ACT[a.action] ?? a.action) + (a.action === "TURN_ON" || a.action === "TURN_OFF" ? (plural ? " as bombas" : " a bomba") : ""),
        note: SRC[a.source] ?? String(a.source ?? ""),
      })),
      camSrc: cam ? `/api/camera/${cam.id}/frame.jpg` : "/sinotico/sem-camera.svg",
      camHref: cam ? `/cameras/${cam.id}` : "/cameras",
    };
  }, [slug, status, tele, sl, wave, ruleQ, next, alarms, actions, hist, cams]);

  const plants = useMemo(() => sites.filter((x) => x.slug === "barragem" || x.slug === "piscinao").sort((a, b) => (a.slug === "barragem" ? -1 : b.slug === "barragem" ? 1 : 0)).map((x) => ({
    slug: x.slug, name: plantName(x.name), soc: x.slug === slug && data ? data.soc : nn(x.currentSoc), warn: (x.activeAlarms ?? 0) > 0,
  })), [sites, slug, data]);

  const vals = useMemo(() => {
    if (!data) return null;
    const v = buildCena(data, plants.length ? plants : [{ slug, name: data.name, soc: data.soc, warn: data.alarmCount > 0 }], ui,
      (p) => setUi((u) => ({ ...u, ...p })), (to) => navigate(`/planta/${to}/sinotico`), wide);
    // Botões para as telas de controle, histórico e medições (mesmo visual).
    const tab = (aba: string) => () => navigate(`/planta/${slug}/sinotico/${aba}`);
    return { ...v, goCtl: tab("controle"), goHist: tab("historico"), goMed: tab("medicoes"), goEq: tab("equipamentos") };
  }, [data, plants, ui, wide, slug, navigate]);

  if (status === null) return <p style={{ color: "#F3EEE8", background: "#100E13", minHeight: "100vh", margin: 0, padding: 24, fontFamily: "Inter, system-ui" }}>Planta não encontrada.</p>;
  if (!vals) return <p style={{ color: "#ABA3B1", background: "#100E13", minHeight: "100vh", margin: 0, padding: 24, fontFamily: "Inter, system-ui" }}>Lendo a planta…</p>;
  return wide
    ? <DcView source={monitorSrc} vals={vals} width={1440} height={920} fit="contain" />
    : <DcView source={mobileSrc} vals={vals} width={390} height={844} fit="width" />;
}
