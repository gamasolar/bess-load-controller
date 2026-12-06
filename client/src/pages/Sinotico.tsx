/**
 * Sinótico da planta (novo front, em rota própria: /planta/:slug/sinotico).
 *
 * A planta é uma cena única por site (client/public/sinotico), montada em camadas:
 * base, linhas no piso, recorte dos equipamentos e água da bomba. As medidas de
 * cada cena ficam em ./sinotico-cenas.ts.
 *
 * Caminho da energia: placas → inversores → QGBT; do QGBT saem BESS, bomba e
 * rede dos poços. Automação e contatores ficam no QGBT. A linha pontilhada é a
 * comunicação do logger com inversores e BESS.
 *
 * Tela só de apresentação: lê as rotas que já existem e reusa as mesmas regras
 * de comando da tela atual (Plant.tsx → Controle). Nada do laço de controle é
 * tocado. A segunda carga (rede aérea) ainda não existe no back: aparece
 * marcada como "em breve" até a proposta em docs/PROPOSTA-SEGUNDA-CARGA.md ser
 * aprovada e implementada.
 *
 * Convenção do projeto: não citar a marca do equipamento de automação em texto
 * visível. Aqui ele é sempre "Automação".
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useRoute } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { CENAS, ESCALA, FOLGA, type Grupo } from "./sinotico-cenas";
import "./sinotico.css";

type Outputs = inferRouterOutputs<AppRouter>;
type Device = Outputs["telemetry"]["site"]["devices"][number];
type Layer = "pot" | "ele" | "est" | "ala";
type Sel = Grupo;

const LAYERS: Array<[Layer, string]> = [["pot", "Potência"], ["ele", "Elétrica"], ["est", "Estado"], ["ala", "Alarmes"]];
/** Segunda carga por planta. Fixo no front até o back conhecer a carga (ver a proposta). */
const REDE: Record<string, { resumo: string; titulo: string; equipamentos?: string[] }> = {
  barragem: { resumo: "2 poços", titulo: "2 poços artesianos" },
  // Relação do operador (06/12/2026). Juntas ~50 CV; medido ~30 kW com tudo ligado.
  piscinao: {
    resumo: "4 bombas",
    titulo: "4 bombas, 50 CV",
    equipamentos: ["Submersa 7,5 CV", "Submersa 12,5 CV", "Submersa 15 CV", "Centrífuga 15 CV"],
  },
};
/**
 * A que carga da cena corresponde o consumo medido da planta (o back só conhece uma carga por site).
 * Piscinão: a bomba de 100 CV não parte sem VFD e é só manual; o que roda e o que a automação da planta
 * comanda é o contator da rede aérea (3 submersas e 1 centrífuga, 50 CV). Lá, o consumo medido vai para a rede aérea e a bomba
 * aparece como manual, em campo. Barragem: o consumo é das bombas.
 */
const CARGA: Record<string, "bomba" | "rede"> = { barragem: "bomba", piscinao: "rede" };
/** Rede aérea "ligada": consumo acima do de base (~4 kW à noite no Piscinão). */
const REDE_MIN_KW = 8;
const SRC_LABEL: Record<string, string> = { AUTO: "automático", MANUAL: "manual", BLACKOUT: "proteção", SYSTEM: "sistema" };
const ACT_LABEL: Record<string, string> = { TURN_ON: "Ligou a bomba", TURN_OFF: "Desligou a bomba", MODE_CHANGE: "Mudou o modo", CONFIG_CHANGE: "Mudou a configuração", ALERT: "Alerta" };
const HEALTH: Record<string, string> = { OFF_OK: "parada", RUNNING_OK: "consumo ok", VERIFYING: "conferindo", FAILED: "sem consumo", RESIDUAL: "consumo residual", UNKNOWN: "—" };
const FLOW_MIN_KW = 0.3;
/** Capacidade medida em campo por unidade LUNA2000-215: ~175 kWh CA / 100 pontos de SOC. */
const KWH_PER_PCT_UNIT = 1.75;
/**
 * Bomba "ligada" pelo consumo medido, não pelo relé: na Barragem o relé ainda não está no contator
 * (instalação 08/12/2026) e em 05/12 ficou fechado o dia inteiro com a bomba parada. Consumo de base
 * das plantas ~4–6 kW; uma bomba de 30 CV soma ~22 kW.
 */
const PUMP_MIN_KW = 15;

const nn = (v: number | null | undefined): number | null => (v == null || !Number.isFinite(v) ? null : v);
function num(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function point(d: Device, key: string): number | null {
  const p = d.points.find((x) => x.rawKey === key);
  return p && typeof p.value === "number" ? p.value : null;
}
function duration(seconds: number | null | undefined): string {
  if (!seconds || seconds < 60) return "0 min";
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, "0")}` : `${m} min`;
}
/**
 * A que equipamento um alarme pertence. Tipos reais gravados em bess_alarms (conferido em 05/12/2026):
 * SOC_CRITICO, SOC_BAIXO_NOITE → bateria; BOMBA_LIGADA_SEM_SOL, CARGA_NOTURNA_ALTA → carga;
 * RELE_OFFLINE, AUTOMACAO_OFFLINE, DIVERGENCIA_RETORNO, MQTT_BROKER_OFFLINE, RATE_LIMIT_FUSIONSOLAR → automação.
 * Os do fabricante (HUAWEI_<código>) não dizem o equipamento no tipo: a descrição começa com o nome
 * dele ("INV1, INV2: …", "BESS: …", "Logger-…: …"). O que não casa vai para a automação.
 */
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

/** Uma linha no piso: brilho, fio e, quando há fluxo, os pulsos andando. */
function Linha(props: { paths: string[]; color: string; on: boolean; rev?: boolean; seconds?: number }) {
  return (
    <g className="sn-ln" style={{ color: props.color }} data-on={props.on || undefined}>
      {props.paths.map((d, i) => (
        <g key={i}>
          <path className="sn-ln-3" d={d} /><path className="sn-ln-2" d={d} /><path className="sn-ln-1" d={d} /><path className="sn-ln-0" d={d} />
          {props.on && <path className="sn-ln-p" d={d} data-rev={props.rev || undefined} style={props.seconds ? { animationDuration: `${props.seconds}s` } : undefined} />}
        </g>
      ))}
    </g>
  );
}

function Tag(props: { name: string; value: string; sub?: string; tone: string; selected: boolean; warn?: boolean; style: CSSProperties; onPick: () => void }) {
  return (
    <button type="button" className="sn-tag" tabIndex={-1} aria-hidden="true" data-selected={props.selected || undefined} data-warn={props.warn || undefined} onClick={props.onPick} style={{ ...props.style, borderLeftColor: props.tone }}>
      <span>{props.name}</span>
      <span><b>{props.value}</b>{props.sub ? <small>{props.sub}</small> : null}</span>
    </button>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return <div className="sn-fact"><dt>{k}</dt><dd>{v}</dd></div>;
}

export default function Sinotico() {
  const [, params] = useRoute("/planta/:slug/sinotico");
  const slug = params?.slug ?? "";
  const { isAdmin } = useAuth();
  const utils = trpc.useUtils();
  const sites = trpc.bess.sites.useQuery(undefined, { staleTime: 5 * 60_000 }).data ?? [];
  const status = trpc.bess.getSiteStatus.useQuery({ slug }, { enabled: !!slug, refetchInterval: 30_000 });
  const telemetry = trpc.telemetry.site.useQuery({ slug }, { enabled: !!slug, refetchInterval: 30_000, retry: false });
  const liveSL = trpc.bess.liveSmartlogger.useQuery({ slug }, { enabled: !!slug, refetchInterval: 10_000, retry: false }).data;
  const liveWave = trpc.bess.liveWaveshare.useQuery({ slug }, { enabled: !!slug, refetchInterval: 10_000, retry: false }).data;
  const alarms = (trpc.bess.alarms.useQuery({ slug }, { enabled: !!slug, refetchInterval: 60_000 }).data ?? []).filter((a) => a.active);
  const actions = trpc.bess.getActions.useQuery({ slug, limit: 4 }, { enabled: !!slug, refetchInterval: 60_000 }).data ?? [];
  const cams = trpc.camera.list.useQuery(undefined, { refetchInterval: 60_000 }).data ?? [];

  const [layer, setLayer] = useState<Layer>("pot");
  const [sel, setSel] = useState<Sel>(CARGA[slug] === "rede" ? "rede" : "bomba");
  const [ask, setAsk] = useState<null | "on" | "off">(null);
  const askTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { setAsk(null); }, [slug, sel]);
  useEffect(() => { setSel(CARGA[slug] === "rede" ? "rede" : "bomba"); }, [slug]);
  useEffect(() => () => { if (askTimer.current) clearTimeout(askTimer.current); }, []);

  const invalidate = () => { utils.bess.getSiteStatus.invalidate({ slug }); utils.bess.getActions.invalidate({ slug }); };
  const command = trpc.bess.command.useMutation({ onSuccess: (r) => { (r.success ? toast.success : toast.error)(r.message); invalidate(); }, onError: (e) => toast.error(e.message) });
  const setMode = trpc.bess.setControlMode.useMutation({ onSuccess: (r) => { (r.success ? toast.success : toast.error)(r.message); invalidate(); }, onError: (e) => toast.error(e.message) });

  const s = status.data;
  const index = sites.findIndex((x) => x.slug === slug);
  const neighbor = (by: number) => (sites.length > 0 ? sites[(index + by + sites.length) % sites.length].slug : slug);

  if (status.data === null) {
    return <div className="sn"><p className="sn-empty">Não encontramos esta planta. <Link href="/">Voltar à operação</Link></p></div>;
  }
  if (!s) return <div className="sn"><p className="sn-empty">Lendo o estado da planta…</p></div>;

  // ── Leituras ────────────────────────────────────────────────────────────
  const devices = telemetry.data?.devices ?? [];
  const batteries = devices.filter((d) => d.kind === "ess");
  const inverters = devices.filter((d) => d.kind === "inverter");
  const slLive = !!liveSL && liveSL.ok && liveSL.ageMs < 30_000;
  const soc = (slLive ? nn(liveSL!.soc) : null) ?? nn(s.derived.soc) ?? nn(s.state.currentSoc);
  // Potências: camada 1 = leitura direta da usina (SmartLogger por Modbus, a cada 10 s, a mesma que o Pi
  // grava); camada 2 = nuvem (FusionSolar, rodada de minutos), só quando a direta falta ou passa de 30 s.
  // Sinal da direta conferido em 05/12: essPowerKw negativo carregando (08:30, −33,6 kW com 39 kW de sol),
  // então a bateria da tela (+ carrega, − descarrega) é o oposto dele.
  const slEss = slLive ? nn(liveSL!.essPowerKw) : null;
  const pv = (slLive ? nn(liveSL!.pvPowerKw) : null) ?? nn(s.state.currentPvPower);
  const battery = (slEss != null ? -slEss : null) ?? nn(s.state.currentBatteryPower); // + carrega, − descarrega
  const load = (slLive ? nn(liveSL!.loadKw) : null) ?? nn(s.state.currentLoadPower);
  const busV = slLive ? nn(liveSL!.voltageAbV) : null;
  const charging = (battery ?? 0) > FLOW_MIN_KW;
  const discharging = (battery ?? 0) < -FLOW_MIN_KW;
  const sunny = (pv ?? 0) > FLOW_MIN_KW;

  // ── Bomba e automação (mesmas regras da tela atual) ─────────────────────
  const hasWave = !!liveWave;
  const waveOk = hasWave && !!liveWave!.ok && liveWave!.ageMs < 30_000;
  const sonoffOnline = !!s.state.sonoffOnline;
  const hasAutomation = hasWave || !!s.site.mqttTopic;
  const automationOnline = hasWave ? waveOk : sonoffOnline;
  const canCommand = isAdmin && !hasWave && sonoffOnline;
  const mode = s.config.controlMode;
  const loadIsRede = CARGA[slug] === "rede";
  const pumpOn = !loadIsRede && (load ?? 0) >= PUMP_MIN_KW;
  const redeOn = loadIsRede && (load ?? 0) >= REDE_MIN_KW;
  const redeWord = redeOn ? "ligada" : "parada";
  const relay = !hasWave ? null : !waveOk ? "sem leitura" : liveWave!.pumpRelayClosed ? "fechado" : "aberto";
  const pumpCount = s.site.pumpCount ?? 1;
  const pumpsName = pumpCount > 1 ? "Bombas" : "Bomba";
  const pumpWord = loadIsRede ? "manual" : pumpOn ? (pumpCount > 1 ? "ligadas" : "ligada") : pumpCount > 1 ? "paradas" : "parada";
  const pumpSpec = `${pumpCount > 1 ? `${pumpCount} × ` : ""}${s.site.pumpPowerCv ?? 30} CV`;
  const cooldownMin = Math.ceil((s.derived.cooldownRemainingMs ?? 0) / 60_000);
  const contactor = hasWave ? (liveWave!.contactorConfirmed == null ? "sem retorno" : liveWave!.contactorConfirmed ? "confirmado" : "aberto") : hasAutomation ? (pumpOn ? "fechado" : "aberto") : "em campo";
  // Autonomia até o corte (desliga), com a capacidade MEDIDA em campo: 1,75 kWh por ponto de SOC por unidade
  // (mesma conta do cartão "Dados da bateria" da tela da planta). O "descarregável" do BMS conta até 0% e
  // com a capacidade de placa, por isso não é usado aqui.
  const reach = (load ?? 0) > 0.3 && soc != null
    ? (Math.max(0, soc - s.config.socMinDesliga) * KWH_PER_PCT_UNIT * Math.max(1, batteries.length)) / (load as number)
    : null;
  // A nuvem não entrega temperatura do ESS (chaves reais: battery_soc, battery_soh, ch_discharge_power,
  // charge_cap, discharge_cap, run_state). charge_cap/discharge_cap são do dia: zeram à meia-noite.
  const sumBat = (key: string) => batteries.length ? batteries.reduce((a, d) => a + (point(d, key) ?? 0), 0) : null;
  const chargedToday = sumBat("charge_cap"), dischargedToday = sumBat("discharge_cap");
  const sohs = batteries.map((b) => point(b, "battery_soh")).filter((v): v is number => v != null);
  const reachText = reach == null ? "—" : reach > 24 ? "> 24 h" : `${Math.floor(reach)} h ${String(Math.round((reach % 1) * 60)).padStart(2, "0")}`;

  const rede = REDE[slug] ?? null;
  const cam = (cams as Array<{ slug: string; cameras: Array<{ id: number; name: string }> }>).find((x) => x.slug === slug)?.cameras[0] ?? null;
  const warnAt = new Set<Sel>(alarms.map((a) => {
    const g = alarmTarget(String(a.type ?? ""), String(a.description ?? ""));
    return g === "bomba" && loadIsRede ? "rede" : g;
  }));
  const socs = batteries.map((b) => point(b, "battery_soc")).filter((v): v is number => v != null);

  // ── Cores e textos por camada ───────────────────────────────────────────
  const ok = "var(--sn-bat)", off = "rgba(171,163,177,.7)", warn = "var(--sn-warn)";
  const role: Record<Sel, string> = { sol: "var(--sn-sun)", inv: "var(--sn-sun)", bat: ok, bomba: "var(--sn-load)", rede: "var(--sn-load2)", ctrl: "var(--sn-mut)" };
  const state: Record<Sel, string> = { sol: sunny ? ok : off, inv: ok, bat: ok, bomba: pumpOn ? ok : off, rede: redeOn ? ok : off, ctrl: !hasAutomation ? off : automationOnline ? ok : warn };
  const tone = (g: Sel) => (layer === "ala" ? (warnAt.has(g) ? warn : "rgba(171,163,177,.35)") : layer === "est" ? state[g] : role[g]);
  const sign = (battery ?? 0) >= 0 ? "+" : "−";
  const pocos = rede ? rede.resumo : undefined;
  const redePot: [string, string?] = loadIsRede ? [redeOn ? `${num(load)} kW` : "parada", pocos] : ["em breve"];
  const bombaPot: [string, string?] = loadIsRede ? ["manual", "em campo"] : [pumpOn ? `${num(load)} kW` : pumpWord];
  const text: Record<Layer, Record<"sol" | "bat" | "bomba" | "rede", [string, string?]>> = {
    pot: { sol: [`${num(pv)} kW`], bat: [`${soc == null ? "—" : Math.round(soc)}%`, battery == null ? undefined : `${sign}${num(Math.abs(battery))} kW`], bomba: bombaPot, rede: redePot },
    ele: { sol: [inverters.length ? `${num(inverters.reduce((a, d) => a + (point(d, "a_i") ?? 0), 0), 0)} A` : "—", "fase A, saída CA"], bat: [battery == null ? "—" : `${sign}${num(Math.abs(battery))} kW`, "na barra CA"], bomba: bombaPot, rede: redePot },
    est: { sol: [sunny ? "gerando" : "sem sol"], bat: [charging ? "carregando" : discharging ? "descarregando" : "em repouso"], bomba: loadIsRede ? ["manual", "em campo"] : [pumpWord, !hasAutomation ? "em campo" : mode === "AUTO" ? "automático" : "manual"], rede: loadIsRede ? [redeWord, "automação na planta"] : ["em breve"] },
    ala: { sol: ["normal"], bat: [warnAt.has("bat") ? "com aviso" : "normal"], bomba: [warnAt.has("bomba") ? "com aviso" : "normal"], rede: loadIsRede ? [warnAt.has("rede") ? "com aviso" : "normal"] : ["em breve"] },
  };
  const pick = (g: Sel) => () => setSel(g);
  const tagProps = (g: "sol" | "bat" | "bomba" | "rede", name: string) => ({ name, value: text[layer][g][0], sub: text[layer][g][1], tone: tone(g), selected: sel === g, warn: layer === "ala" && warnAt.has(g), onPick: pick(g) });
  // ── Cena ────────────────────────────────────────────────────────────────
  const cena = CENAS[slug === "barragem" || slug === "piscinao" ? slug : batteries.length > 1 ? "piscinao" : "barragem"];
  const pace = (kw: number | null) => Number((2.5 - Math.min(1.5, (kw ?? 0) / 42)).toFixed(2));
  const warned = Array.from(warnAt);
  const spot = layer === "ala" && warned.length === 1 ? cena.luz[warned[0]][0] : null;
  const hotLabel: Record<Sel, string> = {
    sol: `Solar: ${num(pv)} kW`,
    inv: `Inversores: ${inverters.length}`,
    ctrl: `QGBT e automação: ${!hasAutomation ? "sem automação" : automationOnline ? "online" : "sem comunicação"}`,
    bat: `${batteries.length > 1 ? "Baterias" : "Bateria"}: ${soc == null ? "sem leitura" : `${Math.round(soc)}%`}`,
    bomba: loadIsRede ? `${pumpsName} ${pumpSpec}: manual, em campo` : `${pumpsName}: ${pumpWord}`,
    rede: loadIsRede ? `Rede aérea: ${redeWord}` : "Rede aérea: em breve",
  };
  const pin = (at: number[]): CSSProperties => ({ left: at[0], top: at[1] });
  const requestCommand = (action: "on" | "off") => {
    setAsk(action);
    if (askTimer.current) clearTimeout(askTimer.current);
    askTimer.current = setTimeout(() => setAsk(null), 6000);
  };

  return (
    <div className="sn" data-layer={layer}>
      <header className="sn-head">
        <Link href="/" className="sn-logo" aria-label="Voltar à operação"><img src="/gama-mark.png" alt="" /></Link>
        <div className="sn-switch">
          <Link href={`/planta/${neighbor(-1)}/sinotico`} aria-label="Planta anterior"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></Link>
          <div><strong>{s.site.name}</strong><span data-live={slLive || undefined}>{slLive ? "ao vivo" : "leitura da nuvem"}</span></div>
          <Link href={`/planta/${neighbor(1)}/sinotico`} aria-label="Próxima planta"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></Link>
        </div>
        {cam && <Link href={`/cameras/${cam.id}`} className="sn-round" aria-label="Câmera ao vivo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M16 10.5l5-3v9l-5-3" /></svg></Link>}
        <button type="button" className="sn-round" aria-label={`Alarmes: ${alarms.length} em aberto`} onClick={() => { setLayer("ala"); const first = Array.from(warnAt)[0]; if (first) setSel(first); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>{alarms.length > 0 && <i>{alarms.length}</i>}
        </button>
      </header>

      <div className="sn-kpis">
        <button type="button" onClick={pick("sol")} data-tone="sun"><span>Sol</span><b>{num(pv)} kW</b><small>{inverters.length ? `${num(inverters.reduce((a, d) => a + (point(d, "day_cap") ?? 0), 0), 0)} kWh hoje` : ""}</small></button>
        <button type="button" onClick={pick("bat")} data-tone="bat"><span>Bateria</span><b>{soc == null ? "—" : Math.round(soc)}%</b><small>{battery == null ? "" : `${sign}${num(Math.abs(battery))} kW`}</small></button>
        <button type="button" onClick={pick(loadIsRede ? "rede" : "bomba")} data-tone="load"><span>Consumo</span><b>{num(load)} kW</b><small>{loadIsRede ? (redeOn ? "rede aérea" : "só a base") : pumpOn ? pumpsName.toLowerCase() : "sem bomba"}</small></button>
        <button type="button" onClick={pick("bat")} data-tone="mut"><span>Autonomia</span><b>{reachText}</b><small>sem sol</small></button>
      </div>

      <div className="sn-layers" role="group" aria-label="Camada do desenho">
        {LAYERS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={layer === id} onClick={() => setLayer(id)}>{label}{id === "ala" && alarms.length > 0 && <i>{alarms.length}</i>}</button>
        ))}
      </div>

      <div className="sn-stage">
        <div className="sn-scene">
          <span className="sn-floor" aria-hidden="true" />
          <div className="sn-cena">
            <img src={cena.base} alt="" draggable={false} />
            <svg className="sn-linhas" viewBox="0 0 1600 1600" aria-hidden="true" style={{ clipPath: `polygon(${cena.laje})` }}>
              {(Object.keys(cena.luz) as Sel[]).map((g) => {
                const isSel = sel === g;
                const isWarn = layer === "ala" && warnAt.has(g);
                if (!isSel && !isWarn) return null;
                return cena.luz[g].map(([cx, cy, rx, ry], i) => (
                  <g key={`${g}${i}`} className="sn-luz" style={{ color: isWarn && !isSel ? "var(--sn-warn)" : "var(--sn-brand)" }}>
                    <ellipse className="sn-luz-a" cx={cx} cy={cy} rx={rx} ry={ry} />
                    <ellipse className="sn-luz-b" cx={cx} cy={cy} rx={rx} ry={ry} />
                    {isWarn && <ellipse className="sn-luz-c" cx={cx} cy={cy} rx={rx * 1.25} ry={ry * 1.25} />}
                  </g>
                ));
              })}
              <Linha paths={cena.linhas.sol} color="var(--sn-sun)" on={sunny} seconds={pace(pv)} />
              <Linha paths={cena.linhas.inv} color="var(--sn-brand)" on={sunny} seconds={pace(pv)} />
              <Linha paths={cena.linhas.bat} color="var(--sn-bat)" on={charging || discharging} rev={discharging} seconds={pace(Math.abs(battery ?? 0))} />
              <Linha paths={cena.linhas.bomba} color="var(--sn-load)" on={pumpOn} seconds={pace(load)} />
              {rede && <Linha paths={cena.linhas.rede} color="var(--sn-load2)" on={redeOn} seconds={pace(load)} />}
              <g className="sn-dados" data-on={slLive || undefined}>{cena.linhas.dados.map((d) => <path key={d} d={d} />)}</g>
            </svg>
            <img src={cena.recorte} alt="" draggable={false} />
            <img className="sn-agua" src={cena.agua} alt="" draggable={false} data-on={pumpOn || undefined}
              style={{ left: cena.aguaBox[0] * ESCALA, top: cena.aguaBox[1] * ESCALA, width: cena.aguaBox[2] * ESCALA, height: cena.aguaBox[3] * ESCALA }} />
            {pumpOn && (
              <svg viewBox="0 0 1600 1600" aria-hidden="true">
                <ellipse className="sn-onda" cx={cena.poca[0]} cy={cena.poca[1]} rx={118} ry={66} />
                <ellipse className="sn-onda" cx={cena.poca[0]} cy={cena.poca[1]} rx={118} ry={66} style={{ animationDelay: "-1.1s" }} />
              </svg>
            )}
          </div>
          {spot && <span className="sn-veil" aria-hidden="true" style={{ background: `radial-gradient(ellipse 96px 88px at ${Math.round(spot[0] * ESCALA)}px ${Math.round((spot[1] - 150) * ESCALA + FOLGA)}px, transparent 48%, rgba(12,10,15,.66) 100%)` }} />}

          {cena.toque.map((t, i) => (
            <button key={i} type="button" className="sn-hs" aria-pressed={sel === t.g} onClick={pick(t.g)}
              aria-label={t.nome === "logger" ? `Logger: ${slLive ? "comunicando" : "sem leitura ao vivo"}` : t.nome === "poste" ? "Poste da rede aérea" : hotLabel[t.g]}
              style={{ left: t.x * ESCALA, top: t.y * ESCALA + FOLGA, width: Math.max(40, t.w * ESCALA), height: Math.max(40, t.h * ESCALA), zIndex: t.z ?? 500 }} />
          ))}

          {hasAutomation
            ? <span className="sn-pin" aria-hidden="true" data-dot={!automationOnline ? "warn" : pumpOn ? "on" : "off"} style={pin(cena.pinos.k1)}>K1</span>
            : <span className="sn-pin" aria-hidden="true" style={pin(cena.pinos.campo)}>em campo</span>}
          {hasAutomation && pumpCount > 1 && <span className="sn-pin" aria-hidden="true" data-tone={pumpOn ? "load" : undefined} style={pin(cena.pinos.contagem)}>{pumpCount}×</span>}
          {socs.length > 1 && cena.pinos.soc.slice(0, socs.length).map((at, i) => <span key={i} className="sn-pin" aria-hidden="true" data-tone="bat" style={pin(at)}>{Math.round(socs[i])}%</span>)}
          {layer === "ele" && busV != null && <span className="sn-bus"><small>QGBT</small>{num(busV)} V</span>}

          {layer !== "ala" && <Tag {...tagProps("sol", "Solar")} style={cena.etiquetas.sol} />}
          {layer === "ala" && warnAt.has("inv") && <Tag name="Inversores" value="com aviso" tone={warn} selected={sel === "inv"} warn onPick={pick("inv")} style={cena.etiquetas.inv} />}
          {(layer !== "ala" || warnAt.has("bat")) && <Tag {...tagProps("bat", batteries.length > 1 ? "Baterias" : "Bateria")} style={cena.etiquetas.bat} />}
          {(layer !== "ala" || warnAt.has("bomba")) && <Tag {...tagProps("bomba", pumpsName)} style={cena.etiquetas.bomba} />}
          {rede && (layer !== "ala" || (loadIsRede && warnAt.has("rede"))) && <Tag {...tagProps("rede", "Rede aérea")} style={cena.etiquetas.rede} />}
        </div>
      </div>

      <section className="sn-sheet" aria-live="polite">
        {sel === "bomba" && (
          <>
            <div className="sn-title">
              <div><h2>{pumpsName} {pumpWord}</h2><p>{pumpSpec}{pumpOn && load != null ? `, ${num(load)} kW` : ""}</p></div>
              {hasAutomation && isAdmin ? (
                <div className="sn-mode" role="group" aria-label="Modo">
                  <button type="button" aria-pressed={mode === "AUTO"} disabled={setMode.isPending} onClick={() => { if (mode !== "AUTO") setMode.mutate({ slug, mode: "AUTO" }); }}>Auto</button>
                  <button type="button" aria-pressed={mode === "MANUAL"} disabled={setMode.isPending} onClick={() => { if (mode !== "MANUAL") setMode.mutate({ slug, mode: "MANUAL" }); }}>Manual</button>
                </div>
              ) : (
                <span className="sn-badge" data-tone={!hasAutomation ? "warn" : "ok"}>{!hasAutomation ? "Em campo" : mode === "AUTO" ? "Automático" : "Manual"}</span>
              )}
            </div>
            <p className="sn-box">
              {loadIsRede ? "Operada só em campo, no manual. O sistema não comanda esta bomba e não mede o consumo dela separado: o consumo da planta aparece na rede aérea."
                : !hasAutomation ? "Operada em campo, sem automação cadastrada. O sistema só acompanha."
                : mode === "AUTO" ? `Automático: desliga em ${s.config.socMinDesliga}%, religa em ${s.config.socMinReliga}%, das ${s.config.horarioLiberacao} às ${s.config.horarioCorte}.`
                  : "Manual: a faixa automática está suspensa. A proteção de carga mínima continua ativa."}
            </p>
            {hasAutomation && isAdmin && (
              <div className="sn-actions">
                {ask ? (
                  <>
                    <button type="button" className="sn-btn" data-kind={ask === "off" ? "danger" : "go"} disabled={command.isPending} onClick={() => { command.mutate({ slug, action: ask }); setAsk(null); }}>Confirmar: {ask === "on" ? "ligar" : "desligar"}</button>
                    <button type="button" className="sn-btn" onClick={() => setAsk(null)}>Cancelar</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="sn-btn" data-kind={pumpOn ? undefined : "go"} disabled={!canCommand || command.isPending || cooldownMin > 0} onClick={() => requestCommand(pumpOn ? "off" : "on")}>
                      {cooldownMin > 0 ? `Novo comando em ${cooldownMin} min` : pumpOn ? `Desligar ${pumpsName.toLowerCase()}` : `Ligar ${pumpsName.toLowerCase()}`}
                    </button>
                  </>
                )}
              </div>
            )}
            {hasWave && <p className="sn-note">Aqui quem comanda é a automação na planta. O comando pelo painel entra na Fase 2, depois do teste em campo.</p>}
            {hasAutomation && !automationOnline && <p className="sn-note" data-tone="warn">Automação sem comunicação: um comando enviado agora não chega à bomba.</p>}
            {!loadIsRede && <dl className="sn-facts">
              <Fact k="Ligada hoje" v={duration(s.state.pumpOnSecondsToday)} />
              {relay && <Fact k="Relé" v={relay} />}
              <Fact k="Contator" v={contactor} />
              <Fact k="Conferência" v={HEALTH[s.derived.loadHealth] ?? "sem conferência"} />
            </dl>}
          </>
        )}
        {sel === "rede" && (
          <>
            {loadIsRede ? (
              <>
                <div className="sn-title"><div><h2>Rede aérea {redeWord}</h2><p>{rede ? rede.titulo : "rede aérea"}{redeOn ? `, ${num(load)} kW agora` : ""}</p></div><span className="sn-badge" data-tone="ok">Automação na planta</span></div>
                <p className="sn-box">É a carga que a automação da planta comanda, pelo contator da rede aérea. As bombas partem sozinhas ao energizar a rede. O consumo mostrado é o da planta inteira (com todas ligadas, ~30 kW); a leitura e o comando do contator pelo painel entram quando o controlador desta planta for cadastrado no sistema.</p>
                {rede?.equipamentos && <dl className="sn-facts">{rede.equipamentos.map((e, i) => <Fact key={i} k={`Bomba ${i + 1}`} v={e} />)}</dl>}
              </>
            ) : (
              <>
                <div className="sn-title"><div><h2>Rede aérea</h2><p>{rede ? rede.titulo : "não cadastrada"}</p></div><span className="sn-badge" data-tone="warn">Em breve</span></div>
                <p className="sn-box">A leitura e o comando desta carga entram quando o sistema passar a conhecer a segunda carga da planta. Os poços partem sozinhos ao energizar a rede.</p>
              </>
            )}
          </>
        )}
        {sel === "bat" && (
          <>
            <div className="sn-title"><div><h2 className="sn-big">{soc == null ? "—" : `${Math.round(soc)}%`}</h2><p>{charging ? `carregando ${num(battery)} kW` : discharging ? `descarregando ${num(Math.abs(battery as number))} kW` : "em repouso"}</p></div></div>
            <span className="sn-bar" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, soc ?? 0))}%` }} /><i data-kind="off" style={{ left: `${s.config.socMinDesliga}%` }} /><i style={{ left: `${s.config.socMinReliga}%` }} /></span>
            <p className="sn-note">Forma a rede e comanda os inversores pelo logger. A bomba desliga em {s.config.socMinDesliga}% e religa em {s.config.socMinReliga}%.{socs.length > 1 ? ` Unidades em ${socs.map((v) => `${Math.round(v)}%`).join(" e ")}.` : ""}</p>
            <dl className="sn-facts">
              <Fact k="Autonomia" v={reach == null ? "—" : `≈ ${reachText}`} />
              <Fact k="Hoje" v={chargedToday == null ? "—" : `+${num(chargedToday, 0)} / −${num(dischargedToday, 0)} kWh`} />
              <Fact k="Saúde" v={sohs.length ? sohs.map((v) => `${num(v, 0)}%`).join(" e ") : slLive && nn(liveSL!.soh) != null ? `${num(liveSL!.soh, 0)}%` : "—"} />
            </dl>
          </>
        )}
        {sel === "sol" && (
          <>
            <div className="sn-title"><div><h2 className="sn-big">{num(pv)}</h2><p>kW agora</p></div></div>
            <dl className="sn-facts">
              <Fact k="Gerado hoje" v={inverters.length ? `${num(inverters.reduce((a, d) => a + (point(d, "day_cap") ?? 0), 0), 0)} kWh` : "—"} />
              <Fact k="Inversores" v={`${inverters.length}`} />
              <Fact k="Barra CA" v={busV != null ? `${num(busV)} V` : "—"} />
            </dl>
          </>
        )}
        {sel === "inv" && (
          <>
            <div className="sn-title"><div><h2>Inversores</h2><p>{num(pv)} kW somados</p></div></div>
            {inverters.length === 0 ? <p className="sn-note">Sem leitura dos inversores ainda.</p> : inverters.map((d, i) => (
              <div key={d.id} className="sn-row"><b>{d.name ?? `Inversor ${i + 1}`}</b><span>{num(point(d, "active_power"))} kW, {num(point(d, "temperature"), 0)} °C</span></div>
            ))}
          </>
        )}
        {sel === "ctrl" && (
          <>
            <div className="sn-title">
              <div><h2>QGBT e automação</h2><p>{busV != null ? `Barra em ${num(busV)} V` : "contatores e interligação da planta"}</p></div>
              <span className="sn-badge" data-tone={hasAutomation && automationOnline ? "ok" : "warn"}>{!hasAutomation ? "Sem automação" : automationOnline ? "Online" : "Sem comunicação"}</span>
            </div>
            <div className="sn-row"><b>{hasAutomation ? `K1, ${pumpsName.toLowerCase()}` : `${pumpsName} ${pumpSpec}`}</b><span>{hasAutomation ? contactor : "operada em campo"}</span></div>
            {rede && <div className="sn-row"><b>Rede aérea</b><span>{loadIsRede ? `${redeWord}, contator na automação da planta` : "em breve"}</span></div>}
            <div className="sn-row"><b>Logger</b><span>{slLive ? `inversores e ${batteries.length > 1 ? "baterias" : "bateria"} respondendo` : "sem leitura ao vivo"}</span></div>
            <ul className="sn-log">
              {actions.length === 0 ? <li>Nenhuma ação registrada ainda.</li> : actions.map((a) => (
                <li key={a.id}><time>{new Date(a.timestamp).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</time><b>{ACT_LABEL[a.action] ?? a.action}</b><span>{SRC_LABEL[a.source] ?? a.source}</span></li>
              ))}
            </ul>
          </>
        )}
        {layer === "ala" && alarms.length > 0 && (
          <ul className="sn-alarms">
            {alarms.map((a) => <li key={a.id} data-severity={a.severity}>{a.description.split(/(?<=\.)\s/)[0]}</li>)}
          </ul>
        )}
        <Link href={`/planta/${slug}`} className="sn-old">Abrir a tela completa da planta</Link>
      </section>
    </div>
  );
}
