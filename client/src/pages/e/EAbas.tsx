/**
 * Histórico, Medições, Equipamentos e Regras da planta no front E (/planta/:slug/:aba).
 *
 * Mesma barra, fontes e cores das telas "Agora" (tema claro ou escuro). Usa só rotas que já existem:
 * getSiteStatus, updateConfigV2 e setControlMode (as mesmas de antes), getActions, energyHistory,
 * telemetry.site/history e liveSmartlogger. Nada do laço de controle é tocado.
 *
 * Convenção do projeto: não citar a marca do equipamento de automação em texto visível.
 */
import { ControllerRuleCard, ctlHistItems, ruleIsStale, useControllerActions, useControllerRule } from "@/components/controle/ControllerRule";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useVivo } from "@/lib/vivo";
import { releFresco, releVia } from "@/lib/rele";
import { agruparTentativas, textoTentativa } from "@/lib/acoes";
import { useAuth } from "@/_core/hooks/useAuth";
import PumpHours from "./PumpHours";
import { Barra, useFundo, useNav } from "./e-tela";
import "./e-abas.css";

type Outputs = inferRouterOutputs<AppRouter>;
type Device = Outputs["telemetry"]["site"]["devices"][number];
type Point = Device["points"][number];
export type Aba = "regras" | "historico" | "medicoes" | "equipamentos";
const TITULO: Record<Aba, string> = { historico: "Histórico", medicoes: "Medições", equipamentos: "Equipamentos", regras: "Regras" };

// Cores dos gráficos: as do tema (claro ou escuro), definidas em e-abas.css.
const C = { sun: "var(--sun)", bat: "var(--bat)", load: "var(--load)", load2: "var(--load2)", crit: "var(--crit)", warn: "var(--warn)", water: "var(--water)", ink: "var(--ink)", mut: "var(--mut)", line: "var(--line)" };

const nn = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const f = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "–" : v.toLocaleString("pt-BR", { maximumFractionDigits: d }));
const pv = (d: Device, key: string) => nn(d.points.find((p) => p.rawKey === key)?.value);
const plantName = (n: string) => n.replace(/^BESS\s*\((.+)\)$/i, "$1");
const devName = (d: Device, i: number) => (d.name ? d.name.replace(/^INV/i, "Inversor ").replace(/^BESS/i, "Bateria ") : d.kind === "ess" ? `Bateria ${i + 1}` : d.kind === "inverter" ? `Inversor ${i + 1}` : `Equipamento ${i + 1}`);
const sortDevices = (list: Device[]) => [...list].sort((a, b) => (a.kind === b.kind ? String(a.name).localeCompare(String(b.name), "pt-BR", { numeric: true }) : a.kind === "inverter" ? -1 : 1));

function ago(sec: number | null | undefined): string {
  if (sec == null) return "sem leitura";
  if (sec < 90) return "agora há pouco";
  const m = Math.round(sec / 60);
  if (m < 90) return `há ${m} min`;
  const h = Math.round(m / 60);
  return h < 36 ? `há ${h} h` : `há ${Math.round(h / 24)} dias`;
}
function when(ts: string | Date): string {
  const t = new Date(ts), now = new Date();
  const hhmm = t.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(t)) / 86_400_000);
  return diff === 0 ? `hoje ${hhmm}` : diff === 1 ? `ontem ${hhmm}` : `${t.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${hhmm}`;
}

/* ───────────────────────────── Controle ───────────────────────────── */

const ACT: Record<string, string> = { TURN_ON: "Ligou a bomba", TURN_OFF: "Desligou a bomba", MODE_CHANGE: "Mudou o modo", CONFIG_CHANGE: "Mudou os limites", ALERT: "Alerta" };
const SRC: Record<string, string> = { AUTO: "automático", MANUAL: "manual", BLACKOUT: "proteção", SYSTEM: "sistema" };

type Lim = { off: number; on: number; cd: number; from: string; to: string };

function Stepper({ value, min, max, unit, onChange, label }: { value: number; min: number; max: number; unit: string; onChange: (v: number) => void; label: string }) {
  return (
    <span className="cx-step">
      <button type="button" aria-label={`Diminuir ${label}`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <b className="d" aria-live="polite">{value}<small>{unit}</small></b>
      <button type="button" aria-label={`Aumentar ${label}`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </span>
  );
}

function Controle({ slug }: { slug: string }) {
  const utils = trpc.useUtils();
  const s = trpc.bess.getSiteStatus.useQuery({ slug }, { refetchInterval: 30_000 }).data;
  const ruleQ = useControllerRule(slug).data;
  const wave = useVivo(trpc.bess.liveWaveshare.useQuery({ slug }, { refetchInterval: 10_000, retry: false }));
  // 300: as tentativas sem efeito do controle antigo vêm às centenas por dia e são agrupadas numa linha.
  const actions = trpc.bess.getActions.useQuery({ slug, limit: 300 }, { refetchInterval: 60_000 }).data ?? [];
  const ctlActs = useControllerActions(slug, 2, ruleQ != null).data;
  const refresh = () => { utils.bess.getSiteStatus.invalidate({ slug }); utils.bess.getActions.invalidate({ slug }); };
  const save = trpc.bess.updateConfigV2.useMutation({
    onSuccess: (r) => { if (r.success) { toast.success("Limites salvos."); setAsk(false); setLim(null); } else toast.error(r.message); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const setMode = trpc.bess.setControlMode.useMutation({
    onSuccess: (r) => { (r.success ? toast.success : toast.error)(r.message); setAskMode(null); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const [lim, setLim] = useState<Lim | null>(null);
  const [ask, setAsk] = useState(false);
  const [askMode, setAskMode] = useState<"AUTO" | "MANUAL" | null>(null);
  const cfg = s?.config;
  const saved: Lim | null = cfg ? { off: cfg.socMinDesliga, on: cfg.socMinReliga, cd: cfg.cooldownAcao ?? 5, from: cfg.horarioLiberacao, to: cfg.horarioCorte } : null;
  // Trocar de planta remonta este bloco (key no uso), então os limites em edição começam do que está salvo.
  useEffect(() => { if (saved && lim === null) setLim(saved); }, [saved, lim]);

  if (!s || !saved || !lim) return <p className="cx-note">Lendo a configuração da planta…</p>;

  const soc = nn(s.derived.soc) ?? nn(s.state.currentSoc);
  const blackout = nn(cfg!.socBlackout);
  const changed = (["off", "on", "cd", "from", "to"] as const).filter((k) => lim[k] !== saved[k]);
  const err = lim.on - lim.off < 3 ? "A religa precisa ficar pelo menos 3 pontos acima da desliga."
    : blackout != null && lim.off <= blackout ? `A desliga precisa ficar acima do limite de proteção da bateria (${blackout}%).`
    : !(lim.from < lim.to) ? "O horário de início da janela precisa vir antes do fim."
    : null;
  const mode = cfg!.controlMode;
  const ctlMode = ruleQ && !ruleIsStale(ruleQ) ? ruleQ.rule?.mode ?? null : null;
  const log = [
    ...agruparTentativas(actions).map((a) => {
      const t = textoTentativa(a, "a bomba");
      return {
        key: `p-${a.id}`, at: new Date(a.timestamp).getTime(), what: t ? t.what : ACT[a.action] ?? a.action, soc: a.socAtTime ?? null,
        who: a.userName ?? SRC[a.source] ?? a.source, note: t ? t.note : null as string | null,
      };
    }),
    ...ctlHistItems(slug, ctlActs),
  ].sort((x, y) => y.at - x.at).slice(0, 30);
  const hasWave = !!wave;
  const live = soc == null ? "sem leitura" : soc <= lim.off ? "abaixo da desliga" : soc >= lim.on ? "acima da religa" : "entre desliga e religa";
  const summary = [
    lim.off !== saved.off && `desliga de ${saved.off}% para ${lim.off}%`,
    lim.on !== saved.on && `religa de ${saved.on}% para ${lim.on}%`,
    lim.cd !== saved.cd && `intervalo de ${saved.cd} para ${lim.cd} min`,
    (lim.from !== saved.from || lim.to !== saved.to) && `janela das ${lim.from} às ${lim.to}`,
  ].filter(Boolean).join(", ");

  return (
    <div className="cx-cols">
      {ruleQ ? <ControllerRuleCard slug={slug} q={ruleQ} soc={soc} kind="cx" /> : (
      <section className="cx-card" aria-labelledby="cx-lim">
        <header>
          <div>
            <h2 id="cx-lim" className="d">Limites da bateria</h2>
            <p className="cx-sub">A bomba desliga quando a carga chega na desliga e só religa quando volta à religa, dentro da janela de horário.</p>
          </div>
        </header>
        <div className="cx-big"><b className="d">{soc == null ? "–" : Math.round(soc)}%</b><span>agora, {live}</span></div>
        <div className="cx-bar" role="img" aria-label={`Carga ${f(soc, 0)}%, desliga em ${lim.off}%, religa em ${lim.on}%`}>
          <i style={{ width: `${Math.max(0, Math.min(100, soc ?? 0))}%` }} />
          <span data-k="off" data-label={`desliga ${lim.off}%`} style={{ left: `${lim.off}%` }} />
          <span data-k="on" data-label={`religa ${lim.on}%`} style={{ left: `${lim.on}%` }} />
        </div>
        <p className="cx-bar-leg" aria-hidden="true"><span data-k="off">desliga {lim.off}%</span><span data-k="on">religa {lim.on}%</span></p>
        <div className="cx-lims">
          <div className="cx-lim" data-dirty={lim.off !== saved.off}>
            <span>Desliga em</span>
            <Stepper label="desliga" value={lim.off} min={5} max={60} unit="%" onChange={(v) => { setAsk(false); setLim({ ...lim, off: v }); }} />
          </div>
          <div className="cx-lim" data-dirty={lim.on !== saved.on}>
            <span>Religa em</span>
            <Stepper label="religa" value={lim.on} min={10} max={80} unit="%" onChange={(v) => { setAsk(false); setLim({ ...lim, on: v }); }} />
          </div>
          <div className="cx-lim" data-dirty={lim.cd !== saved.cd}>
            <span>Intervalo entre ações</span>
            <Stepper label="intervalo" value={lim.cd} min={0} max={30} unit=" min" onChange={(v) => { setAsk(false); setLim({ ...lim, cd: v }); }} />
          </div>
        </div>
        <div className="cx-lim cx-win" data-dirty={lim.from !== saved.from || lim.to !== saved.to} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
          <span>Janela para religar</span>
          <span className="cx-row" style={{ gap: 8 }}>
            das <input className="cx-time" type="time" aria-label="Início da janela" value={lim.from} onChange={(e) => { setAsk(false); setLim({ ...lim, from: e.target.value }); }} />
            às <input className="cx-time" type="time" aria-label="Fim da janela" value={lim.to} onChange={(e) => { setAsk(false); setLim({ ...lim, to: e.target.value }); }} />
          </span>
        </div>
        {err && <p className="cx-note" data-tone="crit">{err}</p>}
        {hasWave && (
          <p className="cx-note" data-tone="warn">
            Hoje quem liga e desliga a bomba é o controlador na planta. Estes limites são os do sistema: valem para a tela, os alertas e o comando pelo painel quando ele entrar, na Fase 2.
          </p>
        )}
        {!ask ? (
          <div className="cx-acts">
            <button type="button" className="cx-btn" data-k="main" disabled={changed.length === 0 || !!err} onClick={() => setAsk(true)}>Salvar limites</button>
            {changed.length > 0 && <button type="button" className="cx-btn" onClick={() => setLim(saved)}>Desfazer</button>}
          </div>
        ) : (
          <>
            <p className="cx-note">Confirma: {summary}?</p>
            <div className="cx-acts">
              <button type="button" className="cx-btn" data-k="main" disabled={save.isPending} onClick={() => save.mutate({ slug, socMinDesliga: lim.off, socMinReliga: lim.on, cooldownAcao: lim.cd, horarioLiberacao: lim.from, horarioCorte: lim.to })}>
                {save.isPending ? "Salvando…" : "Confirmar e salvar"}
              </button>
              <button type="button" className="cx-btn" onClick={() => setAsk(false)}>Cancelar</button>
            </div>
          </>
        )}
      </section>
      )}

      <div className="cx-stack">
        <section className="cx-card" aria-labelledby="cx-mode">
          <header>
            <div>
              <h2 id="cx-mode" className="d">Modo de operação</h2>
              <p className="cx-sub">
                {ruleQ
                  ? (ctlMode === "manual" ? (ruleQ?.rule && !ruleQ.rule.pumps ? "Poços no modo manual: o controlador deixa a rede dos poços rodar a qualquer hora, até o limite do manual." : "Bombas fora do automático: o controlador da planta não liga as bombas.") : ctlMode === "auto" ? "Automático: o controlador da planta segue a regra dele." : "Modo do controlador sem leitura.")
                  : mode === "AUTO" ? "Automático: o sistema segue os limites de carga." : "Manual: o sistema não liga nem desliga pela faixa. A proteção da bateria continua valendo."}
              </p>
            </div>
          </header>
          <div className="cx-mode">
            {!ruleQ && <div className="cx-seg" role="group" aria-label="Modo">
              {(["AUTO", "MANUAL"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={(askMode ?? mode) === m} onClick={() => setAskMode(m === mode ? null : m)}>{m === "AUTO" ? "Automático" : "Manual"}</button>
              ))}
            </div>}
            <span className="cx-pill" data-tone={!hasWave ? "warn" : releFresco(wave) ? "ok" : "warn"}>
              <i />{!hasWave ? "sem controlador cadastrado" : releFresco(wave) ? "controlador respondendo" : "controlador sem resposta"}
            </span>
          </div>
          {askMode && !ruleQ && (
            <>
              <p className="cx-note">Passar para {askMode === "AUTO" ? "automático" : "manual"}?</p>
              <div className="cx-acts">
                <button type="button" className="cx-btn" data-k="main" disabled={setMode.isPending} onClick={() => setMode.mutate({ slug, mode: askMode })}>{setMode.isPending ? "Mudando…" : "Confirmar"}</button>
                <button type="button" className="cx-btn" onClick={() => setAskMode(null)}>Cancelar</button>
              </div>
            </>
          )}
          <p className="cx-note">{ruleQ
            ? "O modo é escolhido no controlador da planta. Trocar o modo, ligar e desligar pelo painel entram na Fase 2."
            : "Ligar e desligar a bomba pelo painel entra na Fase 2. Hoje o comando é do controlador na planta."}</p>
        </section>

        <section className="cx-card" aria-labelledby="cx-log">
          <header><div><h2 id="cx-log" className="d">O que o sistema fez</h2><p className="cx-sub">{ruleQ ? "Manobras do controlador da usina dos últimos 2 dias, junto com as ações feitas pelo painel." : `As últimas ${actions.length} ações registradas.`}</p></div></header>
          {ctlActs && !ctlActs.ok && <p className="cx-note" data-tone="warn">Sem resposta do controlador agora ({ctlActs.err}); só as ações do painel aparecem.</p>}
          {log.length === 0 ? <p className="cx-note">Nenhuma ação registrada ainda.</p> : (
            <ul className="cx-log">
              {log.map((a) => (
                <li key={a.key}>
                  <time>{when(new Date(a.at))}</time>
                  <b>{a.what}{a.soc != null ? <em>com a carga em {Math.round(a.soc)}%</em> : null}</b>
                  <span>{a.note ? `${a.who}: ${a.note}` : a.who}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/* ───────────────────────────── Histórico ───────────────────────────── */

const HOUR = 3_600_000;

function Tip({ rows, t }: { t: number; rows: Array<[string, string, string]> }) {
  return (
    <div className="cx-tip">
      <p>{new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</p>
      {rows.map(([c, name, val]) => <p key={name}><i style={{ background: c }} />{name}<b>{val}</b></p>)}
    </div>
  );
}

function EnergyCard({ slug }: { slug: string }) {
  const [days, setDays] = useState<1 | 7 | 30>(1);
  const { data, isLoading } = trpc.bess.energyHistory.useQuery({ slug, days }, { refetchInterval: days === 1 ? 5 * 60_000 : false });
  const pts = data?.points ?? [];
  const from = data?.from ?? 0;
  const today = days === 1 && from > 0;
  const bm = data?.bucketMinutes ?? 0;
  const step = bm >= 60 ? `${bm / 60} h` : `${bm} min`;
  const fmt = (t: number) => (today ? (t >= from + 24 * HOUR ? "24h" : `${new Date(t).getHours()}h`) : new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }));
  const peak = pts.reduce<number | null>((m, p) => (p.pv != null && (m == null || p.pv > m) ? p.pv : m), null);
  const loads = pts.map((p) => p.load).filter((v): v is number => v != null);
  const socs = pts.map((p) => p.soc).filter((v): v is number => v != null);
  return (
    <section className="cx-card" aria-labelledby="cx-energy">
      <header>
        <div>
          <h2 id="cx-energy" className="d">Produção e consumo</h2>
          <p className="cx-sub">{days === 1 ? "Hoje desde a meia-noite" : `Últimos ${days} dias`}, média a cada {step}{(data as { source?: string } | undefined)?.source === "direct" ? ", da leitura direta da usina" : ", da nuvem do fabricante"}. Valores medidos, sem estimativa.</p>
        </div>
        <div className="cx-seg" role="group" aria-label="Período">
          {([[1, "Hoje"], [7, "7 dias"], [30, "30 dias"]] as const).map(([d, l]) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>{l}</button>)}
        </div>
      </header>
      <ul className="cx-legend" aria-hidden="true">
        <li style={{ ["--c" as string]: C.sun }}><i />Solar, kW</li>
        <li style={{ ["--c" as string]: C.load }}><i />Consumo, kW</li>
        <li style={{ ["--c" as string]: C.bat }}><i data-dash="true" />Carga da bateria, %</li>
      </ul>
      {pts.length < 2 ? <p className="cx-note">{isLoading ? "Carregando o histórico…" : "Ainda há poucas leituras neste período."}</p> : (
        <div className="cx-chart">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={pts} margin={{ top: 8, right: 4, bottom: 0, left: -8 }}>
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={today ? [from, from + 24 * HOUR] : ["dataMin", "dataMax"]}
                ticks={today ? [0, 6, 12, 18, 24].map((h) => from + h * HOUR) : undefined}
                tickFormatter={fmt} stroke={C.mut} tick={{ fontSize: 12, fill: C.mut }} tickLine={false} axisLine={false} minTickGap={36} />
              <YAxis yAxisId="kw" stroke={C.mut} tick={{ fontSize: 12, fill: C.mut }} tickLine={false} axisLine={false} allowDecimals={false} />
              <YAxis yAxisId="pct" orientation="right" domain={[0, 100]} ticks={[0, 50, 100]} unit="%" stroke={C.mut} tick={{ fontSize: 12, fill: C.mut }} tickLine={false} axisLine={false} />
              <Tooltip cursor={{ stroke: C.mut, strokeDasharray: "3 3" }} content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const r = payload[0].payload as { t: number; pv: number | null; load: number | null; soc: number | null };
                return <Tip t={r.t} rows={[[C.sun, "Solar", `${f(r.pv)} kW`], [C.load, "Consumo", `${f(r.load)} kW`], [C.bat, "Carga", `${f(r.soc, 0)}%`]]} />;
              }} />
              <Area yAxisId="kw" dataKey="pv" stroke={C.sun} strokeWidth={2.2} fill={C.sun} fillOpacity={0.18} connectNulls={false} isAnimationActive={false} />
              <Line yAxisId="kw" dataKey="load" stroke={C.load} strokeWidth={2.2} dot={false} connectNulls={false} isAnimationActive={false} />
              <Line yAxisId="pct" dataKey="soc" stroke={C.bat} strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      <dl className="cx-facts">
        <div><dt>Pico solar no período</dt><dd>{f(peak)}<small>kW</small></dd></div>
        <div><dt>Consumo médio</dt><dd>{loads.length ? f(loads.reduce((a, b) => a + b, 0) / loads.length) : "–"}<small>kW</small></dd></div>
        <div><dt>Consumo máximo</dt><dd>{loads.length ? f(Math.max(...loads)) : "–"}<small>kW</small></dd></div>
        <div><dt>Carga mínima da bateria</dt><dd>{socs.length ? f(Math.min(...socs), 0) : "–"}<small>%</small></dd></div>
      </dl>
    </section>
  );
}

type Metric = { key: string; name: string; color: string; d?: number };
const METRICS: Record<string, Metric[]> = {
  inverter: [
    { key: "active_power", name: "Potência", color: C.sun },
    { key: "temperature", name: "Temperatura interna", color: C.crit },
    { key: "ab_u", name: "Tensão entre fases A e B", color: C.load2, d: 0 },
    { key: "a_i", name: "Corrente na fase A", color: C.load },
    { key: "elec_freq", name: "Frequência", color: C.water, d: 2 },
    { key: "efficiency", name: "Eficiência", color: C.bat },
  ],
  ess: [
    { key: "battery_soc", name: "Carga", color: C.bat, d: 0 },
    { key: "ch_discharge_power", name: "Potência (positivo carregando)", color: C.load },
    { key: "battery_soh", name: "Saúde", color: C.water, d: 0 },
  ],
};

function DeviceHistory({ devices }: { devices: Device[] }) {
  const usable = devices.filter((d) => METRICS[d.kind]);
  const [id, setId] = useState<number | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [hours, setHours] = useState(24);
  const dev = usable.find((d) => d.id === id) ?? usable[0];
  const metrics = dev ? METRICS[dev.kind] : [];
  const m = metrics.find((x) => x.key === key) ?? metrics[0];
  const { data, isLoading } = trpc.telemetry.history.useQuery(
    { deviceId: dev?.id ?? 1, hours, keys: metrics.length ? metrics.map((x) => x.key) : ["-"] },
    { enabled: !!dev, refetchInterval: 5 * 60_000 },
  );
  if (!dev || !m) return null;
  const unit = data?.keys.find((k) => k.rawKey === m.key)?.unit ?? "";
  const rows = (data?.series ?? []).map((s) => ({ t: s.t, v: s.values[m.key] ?? null }));
  const vals = rows.map((r) => r.v).filter((v): v is number => v != null);
  const has = (k: string) => (data?.series ?? []).some((s) => s.values[k] != null);
  const fmt = (t: number) => new Date(t).toLocaleString("pt-BR", hours > 24 ? { day: "2-digit", month: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
  return (
    <section className="cx-card" aria-labelledby="cx-dev">
      <header>
        <div><h2 id="cx-dev" className="d">Por equipamento</h2><p className="cx-sub">Cada leitura guardada da nuvem, a cada 15 min em média.</p></div>
        <div className="cx-seg" role="group" aria-label="Período">
          {([[24, "24 h"], [168, "7 dias"], [720, "30 dias"]] as const).map(([h, l]) => <button key={h} type="button" aria-pressed={hours === h} onClick={() => setHours(h)}>{l}</button>)}
        </div>
      </header>
      <div className="cx-chips" role="group" aria-label="Equipamento">
        {usable.map((d, i) => <button key={d.id} type="button" aria-pressed={d.id === dev.id} onClick={() => { setId(d.id); setKey(null); }}>{devName(d, i)}</button>)}
      </div>
      <div className="cx-chips sm" role="group" aria-label="Grandeza">
        {metrics.map((x) => <button key={x.key} type="button" aria-pressed={x.key === m.key} disabled={!!data && !has(x.key)} onClick={() => setKey(x.key)}>{x.name}</button>)}
      </div>
      {vals.length < 2 ? <p className="cx-note">{isLoading ? "Carregando…" : "Este equipamento não informou esta grandeza no período."}</p> : (
        <div className="cx-chart sm">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -8 }}>
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={fmt} stroke={C.mut} tick={{ fontSize: 12, fill: C.mut }} tickLine={false} axisLine={false} minTickGap={48} />
              <YAxis stroke={C.mut} tick={{ fontSize: 12, fill: C.mut }} tickLine={false} axisLine={false} domain={m.key === "battery_soc" ? [0, 100] : ["auto", "auto"]} />
              <Tooltip cursor={{ stroke: C.mut, strokeDasharray: "3 3" }} content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const r = payload[0].payload as { t: number; v: number | null };
                return <Tip t={r.t} rows={[[m.color, m.name, `${f(r.v, m.d ?? 1)} ${unit}`]]} />;
              }} />
              <Line dataKey="v" stroke={m.color} strokeWidth={2.2} dot={false} connectNulls isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      {vals.length > 0 && (
        <dl className="cx-facts">
          <div><dt>Última</dt><dd>{f(vals[vals.length - 1], m.d ?? 1)}<small>{unit}</small></dd></div>
          <div><dt>Mínima</dt><dd>{f(Math.min(...vals), m.d ?? 1)}<small>{unit}</small></dd></div>
          <div><dt>Máxima</dt><dd>{f(Math.max(...vals), m.d ?? 1)}<small>{unit}</small></dd></div>
          <div><dt>Leituras no período</dt><dd>{vals.length}</dd></div>
        </dl>
      )}
    </section>
  );
}

/* ───────────────────────────── Medições ───────────────────────────── */

const GROUPS: Record<string, string> = { estado: "Estado", "potência": "Potência", bateria: "Bateria", temperatura: "Temperatura", rede: "Saída CA", strings: "Entradas CC", energia: "Energia", limites: "Limites", alarmes: "Alarmes", "identificação": "Identificação", outros: "Outros campos" };

function show(p: Point): string {
  if (p.text) return p.text;
  if (p.value == null) return "–";
  if (p.unit === "epoch ms" && typeof p.value === "number") return new Date(p.value).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  if (typeof p.value === "number") return `${f(p.value, 2)}${p.unit ? ` ${p.unit}` : ""}`;
  return String(p.value);
}

function Direct({ slug }: { slug: string }) {
  const sl = useVivo(trpc.bess.liveSmartlogger.useQuery({ slug }, { refetchInterval: 10_000, retry: false }));
  if (!sl) return (
    <section className="cx-card"><header><div><h2 className="d">Leitura direta da usina</h2><p className="cx-sub">Esta planta ainda não tem leitura direta. Os números abaixo vêm da nuvem do fabricante.</p></div></header></section>
  );
  const fresh = sl.ok && sl.ageMs < 30_000;
  const ess = nn(sl.essPowerKw);
  return (
    <section className="cx-card" aria-labelledby="cx-direct">
      <header>
        <div><h2 id="cx-direct" className="d">Leitura direta da usina</h2><p className="cx-sub">{fresh ? "Atualiza a cada 10 s, direto do concentrador da usina." : `Sem resposta desde ${new Date(sl.readAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`}</p></div>
        <span className="cx-pill" data-tone={fresh ? "ok" : "warn"} style={{ marginLeft: "auto" }}><i />{fresh ? "ao vivo" : "sem resposta"}</span>
      </header>
      <dl className="cx-facts">
        <div><dt>Carga da bateria</dt><dd>{f(nn(sl.soc), 0)}<small>%</small></dd></div>
        <div><dt>Saúde da bateria</dt><dd>{f(nn(sl.soh), 0)}<small>%</small></dd></div>
        <div><dt>Bateria</dt><dd>{ess == null ? "–" : ess < -0.3 ? `carregando ${f(-ess)}` : ess > 0.3 ? `descarregando ${f(ess)}` : "em repouso"}{ess != null && Math.abs(ess) > 0.3 && <small>kW</small>}</dd></div>
        <div><dt>Solar</dt><dd>{f(nn(sl.pvPowerKw))}<small>kW</small></dd></div>
        <div><dt>Consumo</dt><dd>{f(nn(sl.loadKw))}<small>kW</small></dd></div>
        <div><dt>Tensão entre fases A e B</dt><dd>{f(nn(sl.voltageAbV), 0)}<small>V</small></dd></div>
        <div><dt>Energia disponível, informada pela bateria</dt><dd>{f(nn(sl.dischargeableKwh), 0)}<small>kWh</small></dd></div>
        <div><dt>Descarga máxima agora</dt><dd>{f(nn(sl.maxDischargeKw), 0)}<small>kW</small></dd></div>
      </dl>
    </section>
  );
}

function Equipment({ dev, title }: { dev: Device; title: string }) {
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 1099px)").matches;
  const strings = useMemo(() => {
    const map = new Map<number, { n: number; v: number | null; i: number | null }>();
    for (const p of dev.points) {
      const mm = /^pv(\d+)_(u|i)$/.exec(p.rawKey);
      if (!mm || typeof p.value !== "number") continue;
      const r = map.get(Number(mm[1])) ?? { n: Number(mm[1]), v: null, i: null };
      if (mm[2] === "u") r.v = p.value; else r.i = p.value;
      map.set(r.n, r);
    }
    // Entradas sem nada ligado (0 V e 0 A) não entram.
    return Array.from(map.values()).filter((r) => (r.v ?? 0) > 1 || (r.i ?? 0) > 0.05).sort((a, b) => a.n - b.n);
  }, [dev.points]);
  const maxI = Math.max(0.01, ...strings.map((r) => r.i ?? 0));
  const groups = useMemo(() => {
    const g = new Map<string, Point[]>();
    for (const p of dev.points) if (p.group !== "strings") g.set(p.group, [...(g.get(p.group) ?? []), p]);
    return Array.from(g.entries());
  }, [dev.points]);
  const hasPhases = dev.points.some((p) => p.rawKey === "a_u" || p.rawKey === "a_i");
  const isInv = dev.kind === "inverter";
  const facts: Array<[string, number | null, string, number]> = isInv
    ? [["Potência", pv(dev, "active_power"), "kW", 1], ["Temperatura interna", pv(dev, "temperature"), "°C", 1], ["Frequência", pv(dev, "elec_freq"), "Hz", 2], ["Fator de potência", pv(dev, "power_factor"), "", 3], ["Eficiência", pv(dev, "efficiency"), "%", 1], ["Gerado hoje", pv(dev, "day_cap"), "kWh", 1]]
    : [["Carga", pv(dev, "battery_soc"), "%", 0], ["Saúde", pv(dev, "battery_soh"), "%", 0], ["Potência", pv(dev, "ch_discharge_power"), "kW", 1], ["Carregado hoje", pv(dev, "charge_cap"), "kWh", 1], ["Descarregado hoje", pv(dev, "discharge_cap"), "kWh", 1]];
  return (
    <>
      <section className="cx-card" aria-labelledby="cx-eq">
        <header>
          <div>
            <h2 id="cx-eq" className="d">{title}</h2>
            <p className="cx-sub">{dev.serial ? `Nº de série ${dev.serial}, ` : ""}leitura da nuvem {ago(dev.ageSeconds)}.</p>
          </div>
          {dev.summary.status && <span className="cx-pill" data-tone={/falha|parado|desligado/i.test(dev.summary.status) ? "warn" : "ok"} style={{ marginLeft: "auto" }}><i />{dev.summary.status}</span>}
        </header>
        <dl className="cx-facts">
          {facts.map(([n, v, u, d]) => <div key={n}><dt>{n}</dt><dd data-na={v == null}>{v == null ? "não informado" : f(v, d)}{v != null && u && <small>{u}</small>}</dd></div>)}
          {!isInv && <div><dt>Temperatura</dt><dd data-na="true">sem medição</dd></div>}
        </dl>
        {hasPhases && (
          <>
            <h3 className="d" style={{ margin: "4px 0 0", fontSize: 16 }}>Saída CA por fase</h3>
            <div className="cx-phases">
              {([["A", "a", "ab_u", "A e B"], ["B", "b", "bc_u", "B e C"], ["C", "c", "ca_u", "C e A"]] as const).map(([n, k, ln, pair]) => (
                <div key={n} className="cx-phase">
                  <b className="d">Fase {n}</b>
                  <div><span>Tensão</span>{f(pv(dev, `${k}_u`))} V</div>
                  <div><span>Corrente</span>{f(pv(dev, `${k}_i`), 2)} A</div>
                  <div><span>Entre {pair}</span>{f(pv(dev, ln))} V</div>
                </div>
              ))}
            </div>
          </>
        )}
        {strings.length > 0 && (
          <>
            <h3 className="d" style={{ margin: "4px 0 0", fontSize: 16 }}>Entradas CC (strings)</h3>
            <div className="cx-strings">
              {strings.map((r) => (
                <div key={r.n} className="cx-str" data-idle={(r.i ?? 0) <= 0.05}>
                  <b>PV{r.n}</b>
                  <span>{f(r.v, 0)} V</span>
                  <span>{f(r.i, 2)} A</span>
                  <i style={{ width: `${((r.i ?? 0) / maxI) * 100}%` }} />
                </div>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="cx-card" aria-labelledby="cx-all">
        <header><div><h2 id="cx-all" className="d">Todas as leituras</h2><p className="cx-sub">Tudo o que este equipamento informou na última leitura, sem filtro.</p></div></header>
        <div className="cx-groups" key={dev.id}>
          {groups.map(([g, pts], gi) => (
            <details key={g} className="cx-group" open={!narrow || gi === 0}>
              <summary>{GROUPS[g] ?? g}<small>{pts.length}</small></summary>
              <dl>{pts.map((p) => <div key={p.rawKey}><dt>{p.label}</dt><dd>{show(p)}</dd></div>)}</dl>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}

function Medicoes({ slug, devices, loading }: { slug: string; devices: Device[]; loading: boolean }) {
  const [id, setId] = useState<number | null>(null);
  useEffect(() => setId(null), [slug]);
  const dev = devices.find((d) => d.id === id) ?? devices[0];
  const titles = new Map<number, string>();
  let ni = 0, nb = 0;
  for (const d of devices) titles.set(d.id, devName(d, d.kind === "ess" ? nb++ : ni++));
  return (
    <>
      <Direct slug={slug} />
      {devices.length === 0 ? <p className="cx-note">{loading ? "Carregando os equipamentos…" : "Nenhum equipamento enviou leitura ainda."}</p> : (
        <>
          <div className="cx-chips" role="group" aria-label="Equipamento">
            {devices.map((d) => <button key={d.id} type="button" aria-pressed={d.id === dev.id} onClick={() => setId(d.id)}>{titles.get(d.id)}</button>)}
          </div>
          <Equipment key={dev.id} dev={dev} title={titles.get(dev.id) ?? "Equipamento"} />
        </>
      )}
    </>
  );
}

/* ───────────────────────────── Equipamentos ───────────────────────────── */

type Row = { name: string; model?: string | null; ids?: string; via: string; state: string; tone: "ok" | "warn" | "off"; extra?: string };

const badState = /falha|parad|deslig|desconect|offline|sem comunica|anormal/i;
function cloudRow(d: Device, title: string): Row {
  const st = d.summary.status ?? "sem informação de estado";
  const old = d.ageSeconds == null || d.ageSeconds > 45 * 60;
  return {
    name: title, model: d.model,
    ids: [d.serial && `Nº de série ${d.serial}`, d.firmware && `firmware ${d.firmware}`].filter(Boolean).join(", "),
    via: `pela nuvem do fabricante, leitura ${ago(d.ageSeconds)}`,
    state: old ? `${st} (leitura antiga)` : st,
    tone: badState.test(st) || old ? "warn" : "ok",
  };
}

function CamState({ id, onState }: { id: number; onState: (id: number, ok: boolean) => void }) {
  const [ok, setOk] = useState<boolean | null>(null);
  const set = (v: boolean) => { setOk(v); onState(id, v); };
  return (
    <>
      <img src={`/api/camera/${id}/frame.jpg`} alt="" style={{ display: "none" }} onLoad={() => set(true)} onError={() => set(false)} />
      <span className="cx-pill" data-tone={ok ? "ok" : ok === false ? "warn" : undefined}><i />{ok ? "imagem chegando" : ok === false ? "sem imagem" : "conferindo…"}</span>
    </>
  );
}

function PlantEquip({ slug, current }: { slug: string; current: boolean }) {
  const s = trpc.bess.getSiteStatus.useQuery({ slug }, { refetchInterval: 30_000 }).data;
  const tele = trpc.telemetry.site.useQuery({ slug }, { refetchInterval: 60_000, retry: false }).data;
  const sl = trpc.bess.liveSmartlogger.useQuery({ slug }, { refetchInterval: 10_000, retry: false });
  const wave = trpc.bess.liveWaveshare.useQuery({ slug }, { refetchInterval: 10_000, retry: false });
  const cams = trpc.camera.list.useQuery(undefined, { refetchInterval: 5 * 60_000, retry: false }).data ?? [];
  const siteCams = (cams as Array<{ slug: string; cameras: Array<{ id: number; name: string }> }>).find((c) => c.slug === slug)?.cameras ?? [];
  const devices = sortDevices(tele?.devices ?? []);
  let ni = 0, nb = 0;
  const rows: Row[] = devices.map((d) => cloudRow(d, devName(d, d.kind === "ess" ? nb++ : ni++)));

  const slD = useVivo(sl);
  const slFresh = !!slD && slD.ok && slD.ageMs < 30_000;
  rows.push(sl.isLoading ? { name: "Concentrador da usina", via: "leitura direta pela rede da usina", state: "conferindo…", tone: "off" }
    : !slD ? { name: "Concentrador da usina", via: "leitura direta pela rede da usina", state: "leitura direta não ligada no sistema", tone: "off" }
    : { name: "Concentrador da usina", via: "leitura direta pela rede da usina, a cada 10 s", state: slFresh ? `respondendo, leitura há ${Math.round(slD.ageMs / 1000)} s` : `sem resposta desde ${new Date(slD.readAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`, tone: slFresh ? "ok" : "warn",
        extra: nn(slD.pcsRunning) != null ? `${slD.pcsRunning} conversor${slD.pcsRunning === 1 ? "" : "es"} da bateria em operação` : undefined });

  const w = useVivo(wave);
  const wFresh = releFresco(w);
  // Por carga: bombas (relé 1, quando a planta tem bombas no relé) e rede dos poços (quando informada).
  const temBombas = !!w && (w.source !== "controlador" || w.contactorConfirmed != null);
  const k = (v: boolean | null | undefined) => (v == null ? "sem retorno" : v ? "fechado" : "aberto");
  const partes = !w || !wFresh ? [] : [
    ...(temBombas ? [`bombas: relé ${w.pumpRelayClosed ? "fechado" : "aberto"}, contator ${k(w.contactorConfirmed)}`] : []),
    ...(w.rede ? [`poços: relé ${w.relays?.[w.rede.input - 1] ? "fechado" : "aberto"}, contator ${k(w.rede.closed)}`] : []),
  ];
  const NOME_RELE = "Controlador das cargas (relé)";
  rows.push(wave.isLoading ? { name: NOME_RELE, via: "pela rede da usina", state: "conferindo…", tone: "off" }
    : !w ? { name: NOME_RELE, via: "pela rede da usina", state: "sem supervisão no sistema", tone: "off" }
    : { name: NOME_RELE, via: releVia(w), state: wFresh ? "respondendo" : "sem resposta", tone: wFresh ? "ok" : "warn",
        extra: partes.length ? partes.join("; ") : undefined });

  const [camOk, setCamOk] = useState<Record<number, boolean>>({});
  const onCam = (id: number, ok: boolean) => setCamOk((m) => (m[id] === ok ? m : { ...m, [id]: ok }));
  // Conta só o que o sistema supervisiona; o que ainda não está ligado aparece à parte.
  const watched = rows.filter((r) => r.tone !== "off").length + siteCams.length;
  const okN = rows.filter((r) => r.tone === "ok").length + siteCams.filter((c) => camOk[c.id]).length;
  const notLinked = rows.filter((r) => r.tone === "off" && r.state !== "conferindo…").map((r) => r.name.replace(/ \(relé\)$/, "").toLowerCase());
  const lastCloud = s?.state.lastTelemetryAt ? Math.round((Date.now() - new Date(s.state.lastTelemetryAt).getTime()) / 1000) : null;
  return (
    <section className="cx-card" aria-labelledby={`cx-eq-${slug}`} data-current={current}>
      <header>
        <div>
          <h2 id={`cx-eq-${slug}`} className="d">{s ? plantName(s.site.name) : slug}</h2>
          <p className="cx-sub">
            {okN === watched ? `Todos os ${watched} equipamentos supervisionados respondendo.` : `${okN} de ${watched} equipamentos supervisionados respondendo.`}
            {notLinked.length > 0 && ` Ainda sem supervisão no sistema: ${notLinked.join(" e ")}.`}
            {" "}Última leitura da nuvem {ago(lastCloud)}.
          </p>
        </div>
      </header>
      <ul className="cx-equip">
        {rows.map((r) => (
          <li key={r.name}>
            <div>
              <b>{r.name}</b>{r.model && <span className="cx-model">{r.model}</span>}
              {r.ids && <small>{r.ids}</small>}
              <small>{r.via}{r.extra ? `. ${r.extra}` : ""}</small>
            </div>
            <span className="cx-pill" data-tone={r.tone === "off" ? undefined : r.tone}><i />{r.state}</span>
          </li>
        ))}
        {siteCams.map((c) => (
          <li key={c.id}>
            <div><b>Câmera</b><span className="cx-model">{c.name}</span><small>pela rede da usina</small></div>
            <CamState id={c.id} onState={onCam} />
          </li>
        ))}
        {siteCams.length === 0 && (
          <li><div><b>Câmera</b><small>nenhuma câmera cadastrada nesta planta</small></div><span className="cx-pill"><i />sem câmera</span></li>
        )}
      </ul>
    </section>
  );
}

function Equipamentos({ slug, slugs }: { slug: string; slugs: string[] }) {
  const order = [slug, ...slugs.filter((x) => x !== slug)];
  return (
    <>
      <p className="cx-sub" style={{ margin: 0 }}>Modelo, identificação e situação de conexão de cada equipamento, nas duas microrredes.</p>
      <div className="cx-cols cx-even">{order.map((x) => <PlantEquip key={x} slug={x} current={x === slug} />)}</div>
    </>
  );
}

/* ───────────────────────────── Alarmes e manuais ───────────────────────────── */

const clamp = (t: string, n: number) => (t.length > n ? t.slice(0, n).trimEnd() + "…" : t);
const SEV: Record<string, [string, "crit" | "warn" | undefined]> = { CRITICAL: ["Crítico", "crit"], WARNING: ["Alarme", "warn"], INFO: ["Aviso", undefined] };

function useAlarmes(slug: string) {
  const sites = trpc.bess.sites.useQuery(undefined, { refetchInterval: 60_000 }).data ?? [];
  const siteId = sites.find((x) => x.slug === slug)?.id;
  return trpc.manuals.siteAlarms.useQuery({ siteId: siteId ?? 0 }, { enabled: siteId != null, refetchInterval: 60_000, retry: false });
}

/** Alarmes ativos da planta, com a causa e o que fazer segundo o manual do equipamento, quando há. */
function Alarmes({ q }: { q: ReturnType<typeof useAlarmes> }) {
  const list = q.data ?? [];
  return (
    <section className="cx-card" aria-labelledby="cx-alarm">
      <header>
        <div>
          <h2 id="cx-alarm" className="d">Alarmes ativos</h2>
          <p className="cx-sub">Alarmes abertos nesta planta. Quando o manual do equipamento descreve o alarme, a causa e o que fazer aparecem junto.</p>
        </div>
      </header>
      {q.error ? <p className="cx-note" data-tone="warn">Não foi possível ler os alarmes: {q.error.message}</p>
        : list.length === 0 ? <p className="cx-note">{q.isLoading ? "Lendo os alarmes…" : "Nenhum alarme ativo nesta planta."}</p> : (
        <ul className="cx-alarms">
          {list.map((a) => {
            const [rot, tom] = SEV[a.severity] ?? SEV.INFO;
            return (
              <li key={a.id}>
                <div>
                  <span className="cx-pill" data-tone={tom}><i />{rot}</span>
                  <b>{a.fault?.name ?? a.description}</b>
                </div>
                {a.fault ? (
                  <>
                    {a.fault.cause && <p><b>Causa provável:</b> {clamp(a.fault.cause, 360)}</p>}
                    {a.fault.action ? <p><b>O que fazer, conforme o manual:</b> {a.fault.action}</p> : <p className="cx-mut">O manual deste equipamento ainda não tem a solução transcrita.</p>}
                    <small>Manual: {a.fault.family ?? a.fault.equipmentKind}{a.fault.page ? `, pág. ${a.fault.page}` : ""}, alarme {a.fault.code}{a.fault.subId != null ? `.${a.fault.subId}` : ""}</small>
                  </>
                ) : <small>Sem interpretação no manual para este alarme ({a.type}).</small>}
                <small>Aberto {when(a.openedAt)}</small>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const MANUAL_KINDS: Array<[string, string]> = [["inverter", "Inversores"], ["battery", "Bateria"], ["smartlogger", "Concentrador de dados"], ["relay", "Automação e contator"], ["plant", "Planta"], ["other", "Outros"]];

/** Biblioteca de manuais (PDF), por tipo de equipamento. Abre em outra aba. */
function Manuais() {
  const q = trpc.manuals.list.useQuery(undefined, { staleTime: 10 * 60_000, retry: false });
  const manuals = q.data ?? [];
  return (
    <section className="cx-card" aria-labelledby="cx-man">
      <header><div><h2 id="cx-man" className="d">Manuais</h2><p className="cx-sub">Documentos dos equipamentos, em PDF. Abrem em outra aba.</p></div></header>
      {q.error ? <p className="cx-note" data-tone="warn">Não foi possível ler a biblioteca de manuais: {q.error.message}</p>
        : manuals.length === 0 ? <p className="cx-note">{q.isLoading ? "Lendo a biblioteca…" : "Nenhum manual cadastrado."}</p> : (
        <div className="cx-manuals">
          {MANUAL_KINDS.map(([kind, label]) => {
            const items = manuals.filter((m) => m.equipmentKind === kind);
            if (!items.length) return null;
            return (
              <div key={kind}>
                <h3 className="d">{label}</h3>
                <ul>
                  {items.map((m) => (
                    <li key={m.id}>
                      <a href={`/api/manuals/${m.id}/file`} target="_blank" rel="noopener noreferrer">
                        {/* Convenção: a marca e o modelo do equipamento de automação não aparecem na tela. */}
                        <b>{kind === "relay" ? "Manual do controlador de relé (automação)" : m.title}</b>
                        <small>{[kind === "relay" ? null : m.model, m.issue, m.pages ? `${m.pages} pág.` : null].filter(Boolean).join(" · ") || "PDF"}</small>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Atalhos do celular para os cartões de uma tela comprida: cada um leva ao cartão do título com aquele id. */
function Atalhos({ itens }: { itens: Array<[string, string]> }) {
  return (
    <nav className="cx-jump" aria-label="Nesta tela">
      {itens.map(([id, nome]) => (
        <button key={id} type="button" onClick={() => document.getElementById(id)?.closest("section")?.scrollIntoView({ behavior: "smooth", block: "start" })}>{nome}</button>
      ))}
    </nav>
  );
}

function Historico({ slug, devices }: { slug: string; devices: Device[] }) {
  const alarmes = useAlarmes(slug);
  const tem = (alarmes.data?.length ?? 0) > 0;
  const atalhos: Array<[string, string]> = [["cx-pump", "Bombas"], ["cx-energy", "Energia"], ["cx-dev", "Equip."]];
  return (
    <>
      <Atalhos itens={tem ? [["cx-alarm", "Alarmes"], ...atalhos] : [...atalhos, ["cx-alarm", "Alarmes"]]} />
      {tem && <Alarmes q={alarmes} />}
      <PumpHours key={`pump-${slug}`} slug={slug} />
      <EnergyCard slug={slug} />
      <DeviceHistory key={slug} devices={devices} />
      {!tem && <Alarmes q={alarmes} />}
    </>
  );
}

/* ───────────────────────────── Página ───────────────────────────── */

function Conta({ slug }: { slug: string }) {
  const { user, isAdmin, logout } = useAuth();
  if (!user) return null;
  return (
    <p className="cx-conta">
      <span>Conectado como {user.name || user.email}</span>
      {isAdmin && <Link href={`/configuracoes?planta=${slug}`}>Configurações do sistema</Link>}
      <button type="button" onClick={() => { void logout(); }}>Sair</button>
    </p>
  );
}

export default function EAbas({ slug, aba }: { slug: string; aba: Aba }) {
  const { nav } = useNav();
  useFundo(nav.escuro);

  const status = trpc.bess.getSiteStatus.useQuery({ slug }, { refetchInterval: 30_000 }).data;
  const tele = trpc.telemetry.site.useQuery({ slug }, { refetchInterval: 60_000, retry: false });
  const sl = useVivo(trpc.bess.liveSmartlogger.useQuery({ slug }, { refetchInterval: 10_000, retry: false }));
  const devices = useMemo(() => sortDevices(tele.data?.devices ?? []), [tele.data]);

  const fresh = !!sl && sl.ok && sl.ageMs < 30_000;
  const lastAt = fresh ? new Date(sl!.readAt) : status?.state.lastTelemetryAt ? new Date(status.state.lastTelemetryAt) : null;
  const live = fresh ? "leitura direta, ao vivo" : lastAt ? `leitura das ${lastAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : "sem leitura";
  const name = status ? plantName(status.site.name) : "";

  useEffect(() => { document.title = `${name || "Planta"}: ${TITULO[aba].toLowerCase()} · BESS Gama Solar`; }, [name, aba]);

  const tema = `cx${nav.escuro ? " dk" : ""}`;
  if (status === null) return <div className={tema}><p className="cx-note" style={{ margin: 24 }}>Planta não encontrada.</p></div>;

  return (
    <div className={tema}>
      <Barra slug={slug} secao={aba} nav={nav} />
      <main className="cx-main">
        <header className="cx-title">
          <p className="d"><i data-old={!fresh} aria-hidden="true" />{name || "Planta"} · {live}</p>
          <h1 className="d">{TITULO[aba]}</h1>
        </header>
        {aba === "regras" && <><Controle key={slug} slug={slug} /><Conta slug={slug} /></>}
        {aba === "historico" && <Historico slug={slug} devices={devices} />}
        {aba === "medicoes" && <Medicoes slug={slug} devices={devices} loading={tele.isLoading} />}
        {aba === "equipamentos" && <><Equipamentos slug={slug} slugs={nav.plants.length ? nav.plants.map((p) => p.slug) : [slug]} /><Manuais /></>}
      </main>
    </div>
  );
}
