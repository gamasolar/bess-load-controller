import { ControllerNext, ControllerRuleCard, ctlHistItems, ruleIsStale, useControllerActions, useControllerNext, useControllerRule, type HistItem } from "@/components/controle/ControllerRule";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useRoute } from "wouter";
import { Area, CartesianGrid, ComposedChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { PlantScene, type SceneDetail } from "./PlantScene";
import { PlantSceneArt } from "./PlantSceneArt";
import "./plant.css";

type Outputs = inferRouterOutputs<AppRouter>;
export type Device = Outputs["telemetry"]["site"]["devices"][number];
type Point = Device["points"][number];

type TabId = "agora" | "controle" | "inversores" | "historico" | "leituras";

/** Conexão lenta ou economia de dados: mostra só a imagem, sem vídeo. */
const slowLink = (() => {
  const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  return reduce || !!c?.saveData || /(^|-)2g$|^3g$/.test(c?.effectiveType ?? "");
})();

const STALE_SECONDS = 45 * 60;
const FLOW_MIN_KW = 0.3;

const GROUP_TITLES: Record<string, string> = {
  estado: "Estado",
  "potência": "Potência",
  bateria: "Bateria",
  temperatura: "Temperatura",
  rede: "Saída CA",
  strings: "Strings",
  energia: "Energia",
  limites: "Limites",
  alarmes: "Alarmes",
  "identificação": "Identificação",
  outros: "Outros campos recebidos",
};

/** Hora local da planta (as duas ficam no fuso de Brasília). */
export function plantHour(): number {
  // ?hora=12 força a hora da cena, para conferir a versão de dia ou de noite.
  const forced = Number(new URLSearchParams(window.location.search).get("hora"));
  if (window.location.search.includes("hora=") && Number.isFinite(forced)) return forced;
  const parts = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") + get("minute") / 60;
}

export function num(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function ago(seconds: number | null | undefined): string {
  if (seconds == null) return "sem leitura";
  if (seconds < 90) return "agora há pouco";
  const min = Math.round(seconds / 60);
  if (min < 90) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 36) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}

export function pointValue(d: Device, key: string): number | null {
  const p = d.points.find((x) => x.rawKey === key);
  return p && typeof p.value === "number" ? p.value : null;
}

function showPoint(p: Point): string {
  if (p.text) return p.text;
  if (p.value == null) return "—";
  if (p.unit === "epoch ms" && typeof p.value === "number") {
    return new Date(p.value).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  if (typeof p.value === "number") return `${num(p.value, 2)}${p.unit ? ` ${p.unit}` : ""}`;
  return String(p.value);
}

export function deviceTitle(d: Device, index: number): string {
  if (d.name) return d.name;
  if (d.kind === "ess") return `Bateria ${index + 1}`;
  if (d.kind === "inverter") return `Inversor ${index + 1}`;
  return `Equipamento ${index + 1}`;
}

/** Frase única que diz, em português comum, o que a planta está fazendo. */
export function sentence(soc: number | null, battery: number | null, pv: number | null, load: number | null): string {
  if (soc == null) return "Ainda sem leitura da bateria.";
  const parts: string[] = [];
  let first = `Bateria em ${num(soc, 0)}%`;
  if (battery != null && battery > FLOW_MIN_KW) first += `, carregando a ${num(battery)} kW`;
  else if (battery != null && battery < -FLOW_MIN_KW) first += `, descarregando a ${num(-battery)} kW`;
  else first += ", em repouso";
  parts.push(`${first}.`);
  if (pv != null) parts.push(pv > FLOW_MIN_KW ? `O sol entrega ${num(pv)} kW.` : "Sem geração solar agora.");
  if (load != null && load > FLOW_MIN_KW) parts.push(`A planta consome ${num(load)} kW.`);
  return parts.join(" ");
}

function Tank({ title, serial, soc, power, soh, marks }: {
  title: string;
  serial: string | null;
  soc: number | null;
  power: number | null;
  soh: number | null;
  marks: { kind: "off" | "on" | "blackout"; at: number; label: string }[];
}) {
  const level = Math.max(0, Math.min(100, soc ?? 0));
  const off = marks.find((m) => m.kind === "off")?.at;
  const moving = power != null && Math.abs(power) > FLOW_MIN_KW;
  const doing = power == null ? "sem leitura de potência"
    : power > FLOW_MIN_KW ? `carregando ${num(power)} kW`
    : power < -FLOW_MIN_KW ? `descarregando ${num(-power)} kW`
    : "em repouso";
  return (
    <figure
      className="tank"
      style={{ ["--level" as string]: `${level}%`, margin: 0 }}
      data-low={soc != null && off != null && soc <= off}
      data-shallow={level < 22}
      data-moving={moving}
    >
      <div className="tank-well" role="img" aria-label={`${title}: ${num(soc, 0)}% de carga, ${doing}`}>
        <div className="tank-water" />
        <div className="tank-read">{soc == null ? "—" : `${num(soc, 0)}%`}</div>
      </div>
      <div className="tank-ruler" aria-hidden="true">
        {marks.map((m) => (
          <span key={m.kind} className="tank-mark" data-kind={m.kind} style={{ ["--at" as string]: `${m.at}%` }}>
            {m.label} {m.at}%
          </span>
        ))}
      </div>
      <figcaption className="tank-caption">
        <strong>{title}</strong>
        <span>{doing}{soh != null ? `, saúde ${num(soh, 0)}%` : ""}</span>
        {serial && <span style={{ display: "block" }}>Nº de série {serial}</span>}
      </figcaption>
    </figure>
  );
}

export function Inverter({ device, title }: { device: Device; title: string }) {
  const [picked, setPicked] = useState<number | null>(null);
  const state = device.summary.status ?? "sem informação de estado";
  const tone = /falha|parado|desligado/i.test(state) ? "bad" : /rede|off-grid|gerando|operando/i.test(state) ? "ok" : "idle";

  const strings = useMemo(() => {
    const map = new Map<number, { n: number; v: number | null; i: number | null }>();
    for (const p of device.points) {
      const m = /^pv(\d+)_(u|i)$/.exec(p.rawKey);
      if (!m) continue;
      const n = Number(m[1]);
      const s = map.get(n) ?? { n, v: null, i: null };
      if (typeof p.value === "number") {
        if (m[2] === "u") s.v = p.value;
        else s.i = p.value;
      }
      map.set(n, s);
    }
    return Array.from(map.values()).sort((a, b) => a.n - b.n);
  }, [device.points]);
  const maxI = Math.max(0.01, ...strings.map((s) => s.i ?? 0));
  const anyCurrent = strings.some((s) => (s.i ?? 0) > 0.05);

  const mppts = useMemo(() => device.points
    .map((p) => ({ m: /^mppt_(\d+)_cap$/.exec(p.rawKey), p }))
    .filter((x): x is { m: RegExpExecArray; p: Point } => !!x.m && typeof x.p.value === "number")
    .map((x) => ({ n: Number(x.m[1]), kwh: x.p.value as number }))
    .sort((a, b) => a.n - b.n), [device.points]);
  const maxKwh = Math.max(1, ...mppts.map((m) => m.kwh));
  const emptyMppts = mppts.filter((m) => m.kwh < maxKwh * 0.01);

  const sel = picked != null ? strings.find((s) => s.n === picked) : null;
  const [part, setPart] = useState<"resumo" | "strings" | "saida">("resumo");

  return (
    <article className="inv" data-part={part}>
      <div>
        <h3>{title}</h3>
        <p className="inv-serial">
          {device.serial ? `Nº de série ${device.serial}` : "Sem número de série"}<br />Leitura {ago(device.ageSeconds)}
        </p>
        <p className="inv-state" data-tone={tone}>{state.charAt(0).toUpperCase() + state.slice(1)}</p>
        <div className="plant-picks inv-parts">
          {([["resumo", "Resumo"], ["strings", "Strings"], ["saida", "Saída"]] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={part === id} onClick={() => setPart(id)}>{label}</button>
          ))}
        </div>
        <dl className="facts" data-sec="resumo">
          <div><dt>Potência</dt><dd>{num(pointValue(device, "active_power"))}<small>kW</small></dd></div>
          <div><dt>Temperatura interna</dt><dd>{num(pointValue(device, "temperature"))}<small>°C</small></dd></div>
          <div><dt>Gerado hoje</dt><dd>{num(pointValue(device, "day_cap"))}<small>kWh</small></dd></div>
          <div><dt>Gerado no total</dt><dd>{num((pointValue(device, "total_cap") ?? NaN) / 1000)}<small>MWh</small></dd></div>
          <div><dt>Eficiência</dt><dd>{num(pointValue(device, "efficiency"))}<small>%</small></dd></div>
          <div><dt>Frequência</dt><dd>{num(pointValue(device, "elec_freq"), 2)}<small>Hz</small></dd></div>
        </dl>
      </div>

      <div className="inv-detail">
        <div data-sec="strings">
        {strings.length > 0 && (
          <>
            <h4>Corrente em cada string</h4>
            <div className="strings">
              {strings.map((s) => (
                <button
                  key={s.n}
                  type="button"
                  data-idle={(s.i ?? 0) <= 0.05}
                  style={{ ["--h" as string]: `${((s.i ?? 0) / maxI) * 100}%` }}
                  aria-label={`String ${s.n}: ${num(s.i, 2)} A, ${num(s.v)} V`}
                  onMouseEnter={() => setPicked(s.n)}
                  onFocus={() => setPicked(s.n)}
                >
                  <i />
                </button>
              ))}
            </div>
            <div className="strings-axis" aria-hidden="true">
              {strings.map((s) => <span key={s.n}>{s.n}</span>)}
            </div>
            <p className="strings-pick">
              {sel
                ? `String ${sel.n}: ${num(sel.i, 2)} A e ${num(sel.v)} V`
                : anyCurrent
                  ? "Passe o cursor sobre uma coluna para ver corrente e tensão."
                  : "Sem corrente nas strings agora. O desenho se preenche quando houver sol."}
            </p>
          </>
        )}

        {mppts.length > 0 && (
          <>
            <h4>Energia acumulada por entrada (MPPT)</h4>
            <ul className="mppt">
              {mppts.map((m) => (
                <li key={m.n} data-empty={m.kwh < maxKwh * 0.01}>
                  <span>MPPT {m.n}</span>
                  <span className="mppt-bar"><i style={{ ["--w" as string]: `${(m.kwh / maxKwh) * 100}%` }} /></span>
                  <span>{num(m.kwh / 1000, 2)} MWh</span>
                </li>
              ))}
            </ul>
            {emptyMppts.length > 0 && (
              <p className="plant-note" style={{ marginTop: "0.6rem" }}>
                {emptyMppts.length === 1 ? "A entrada" : "As entradas"} {emptyMppts.map((m) => m.n).join(", ")}{" "}
                quase não {emptyMppts.length === 1 ? "acumulou" : "acumularam"} energia. Pode ser entrada sem strings ligadas; vale conferir no local.
              </p>
            )}
          </>
        )}

        </div>

        <div data-sec="saida">
        <h4>Saída em corrente alternada</h4>
        <table className="phases">
          <thead>
            <tr><th scope="col">Fase</th><th scope="col">Tensão</th><th scope="col">Corrente</th><th scope="col">Entre fases</th></tr>
          </thead>
          <tbody>
            {([["A", "a", "ab_u", "A–B"], ["B", "b", "bc_u", "B–C"], ["C", "c", "ca_u", "C–A"]] as const).map(([name, k, line, pair]) => (
              <tr key={name}>
                <td>{name}</td>
                <td>{num(pointValue(device, `${k}_u`))} V</td>
                <td>{num(pointValue(device, `${k}_i`), 2)} A</td>
                <td>{pair} {num(pointValue(device, line))} V</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </article>
  );
}

const HISTORY_KEYS: Record<string, { left: string; right: string }> = {
  ess: { left: "battery_soc", right: "ch_discharge_power" },
  inverter: { left: "active_power", right: "temperature" },
};

export function History({ devices, titles }: { devices: Device[]; titles: Map<number, string> }) {
  const usable = devices.filter((d) => HISTORY_KEYS[d.kind]);
  const [deviceId, setDeviceId] = useState<number | null>(null);
  const [hours, setHours] = useState(24);
  const device = usable.find((d) => d.id === deviceId) ?? usable[0];
  const keys = device ? HISTORY_KEYS[device.kind] : null;
  const { data, isLoading } = trpc.telemetry.history.useQuery(
    { deviceId: device?.id ?? 0, hours, keys: keys ? [keys.left, keys.right] : ["-"] },
    { enabled: !!device, refetchInterval: 5 * 60_000 },
  );
  if (!device || !keys) return null;

  const rows = (data?.series ?? []).map((s) => ({ t: s.t, left: s.values[keys.left], right: s.values[keys.right] }));
  const meta = (k: string) => data?.keys.find((x) => x.rawKey === k);
  const leftName = keys.left === "battery_soc" ? "Carga" : meta(keys.left)?.label ?? "";
  const rightName = keys.right === "ch_discharge_power" ? "Potência" : meta(keys.right)?.label ?? "";
  const leftUnit = meta(keys.left)?.unit ?? "";
  const rightUnit = meta(keys.right)?.unit ?? "";
  const fmtT = (t: number) => new Date(t).toLocaleString("pt-BR", hours > 24
    ? { day: "2-digit", month: "2-digit", hour: "2-digit" }
    : { hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <div className="plant-picks">
        {usable.map((d) => (
          <button key={d.id} type="button" aria-pressed={d.id === device.id} onClick={() => setDeviceId(d.id)}>
            {titles.get(d.id)}
          </button>
        ))}
        <button type="button" className="plant-gap" aria-pressed={hours === 24} onClick={() => setHours(24)}>24 horas</button>
        <button type="button" aria-pressed={hours === 168} onClick={() => setHours(168)}>7 dias</button>
      </div>
      {rows.length < 2 ? (
        <p className="plant-note">
          {isLoading ? "Carregando o histórico…" : "Ainda há poucas leituras guardadas deste equipamento. O gráfico aparece conforme elas chegam."}
        </p>
      ) : (
        <>
          <p className="plant-note" style={{ marginBottom: "0.75rem" }}>
            <span style={{ color: "var(--pl-tide)" }}>■</span> {leftName} ({leftUnit}), escala à esquerda{"  "}
            <span style={{ color: "var(--pl-sun)", marginLeft: "1rem" }}>■</span> {rightName} ({rightUnit}), escala à direita
            {keys.right === "ch_discharge_power" ? ", positivo quando carrega" : ""}
          </p>
          <div className="plant-chart">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                <CartesianGrid stroke="#1f5262" strokeOpacity={0.5} vertical={false} />
                <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmtT} stroke="#9db8bd" tick={{ fontSize: 12 }} tickLine={false} minTickGap={48} />
                <YAxis yAxisId="left" stroke="#5cc6c0" tick={{ fontSize: 12, fill: "#5cc6c0" }} unit={leftUnit === "%" ? "%" : undefined} tickLine={false} axisLine={false} domain={keys.left === "battery_soc" ? [0, 100] : ["auto", "auto"]} />
                <YAxis yAxisId="right" orientation="right" stroke="#f4a636" tick={{ fontSize: 12, fill: "#f4a636" }} tickLine={false} axisLine={false} />
                <Tooltip
                  cursor={{ stroke: "#9db8bd", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const r = payload[0].payload as { t: number; left: number | null; right: number | null };
                    return (
                      <div className="plant-tip">
                        <p>{new Date(r.t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</p>
                        <p className="plant-tip-row"><i style={{ background: "var(--pl-tide)" }} />{leftName}<b>{num(r.left, 2)} {leftUnit}</b></p>
                        <p className="plant-tip-row"><i style={{ background: "var(--pl-sun)" }} />{rightName}<b>{num(r.right, 2)} {rightUnit}</b></p>
                      </div>
                    );
                  }}
                />
                <Line yAxisId="left" dataKey="left" stroke="#5cc6c0" strokeWidth={2} dot={false} activeDot={{ r: 5, fill: "#5cc6c0", stroke: "#071f27", strokeWidth: 2 }} connectNulls isAnimationActive={false} />
                <Line yAxisId="right" dataKey="right" stroke="#f4a636" strokeWidth={2} dot={false} activeDot={{ r: 5, fill: "#f4a636", stroke: "#071f27", strokeWidth: 2 }} connectNulls isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </>
  );
}

export function AllReadings({ devices, titles }: { devices: Device[]; titles: Map<number, string> }) {
  const [deviceId, setDeviceId] = useState<number | null>(null);
  const device = devices.find((d) => d.id === deviceId) ?? devices[0];
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches;

  const groups = useMemo(() => {
    const g = new Map<string, Point[]>();
    for (const p of device?.points ?? []) g.set(p.group, [...(g.get(p.group) ?? []), p]);
    return Array.from(g.entries());
  }, [device]);

  if (!device) return null;
  return (
    <div className="all">
      <div className="plant-picks">
        {devices.map((d) => (
          <button key={d.id} type="button" aria-pressed={d.id === device.id} onClick={() => setDeviceId(d.id)}>
            {titles.get(d.id)}
          </button>
        ))}
        <span className="plant-gap plant-note" style={{ alignSelf: "center" }}>
          {device.points.length} leituras, {ago(device.ageSeconds)}
        </span>
      </div>
      {/* Ficha única: todos os grupos lado a lado. No celular, os grupos longos começam fechados. */}
      <div className="sheet" key={device.id}>
        {groups.map(([group, points], gi) => {
          const strings = group === "strings" ? stringPairs(points) : [];
          return (
            <details key={group} open={!narrow || gi === 0}>
              <summary>{GROUP_TITLES[group] ?? group}<small>{strings.length || points.length}</small></summary>
              {strings.length > 0 ? (
                <div className="sheet-strings">
                  {strings.map((r) => (
                    <div key={r.n}><span>PV{r.n}</span><span>{num(r.v, 0)} V</span><span>{num(r.i, 2)} A</span></div>
                  ))}
                </div>
              ) : group === "rede" && points.some((p) => p.rawKey === "a_u") ? (
                <>
                  <div className="sheet-phases">
                    <div><span>Fase</span><span>Tensão</span><span>Corrente</span><span>Linha</span></div>
                    {([["A", "a", "ab_u"], ["B", "b", "bc_u"], ["C", "c", "ca_u"]] as const).map(([name, k, line]) => (
                      <div key={name}>
                        <span>{name}</span>
                        <span>{num(pointValue(device, `${k}_u`))} V</span>
                        <span>{num(pointValue(device, `${k}_i`), 2)} A</span>
                        <span>{num(pointValue(device, line))} V</span>
                      </div>
                    ))}
                  </div>
                  <dl>
                    {points.filter((p) => !/^(a|b|c|ab|bc|ca)_(u|i)$/.test(p.rawKey)).map((p) => (
                      <div key={p.rawKey}><dt>{p.label}</dt><dd>{showPoint(p)}</dd></div>
                    ))}
                  </dl>
                </>
              ) : (
                <dl>
                  {points.map((p) => (
                    <div key={p.rawKey}><dt>{shortLabel(p.label, group)}</dt><dd>{showPoint(p)}</dd></div>
                  ))}
                </dl>
              )}
            </details>
          );
        })}
      </div>
    </div>
  );
}

/** Uma linha por string, com tensão e corrente lado a lado. */
function stringPairs(points: Point[]): { n: number; v: number | null; i: number | null }[] {
  const rows = new Map<number, { n: number; v: number | null; i: number | null }>();
  for (const p of points) {
    const m = /^pv(\d+)_(u|i)$/.exec(p.rawKey);
    if (!m || typeof p.value !== "number") continue;
    const r = rows.get(Number(m[1])) ?? { n: Number(m[1]), v: null, i: null };
    if (m[2] === "u") r.v = p.value; else r.i = p.value;
    rows.set(r.n, r);
  }
  return Array.from(rows.values()).sort((a, b) => a.n - b.n);
}

/** Dentro do grupo, o rótulo não precisa repetir o que o título já diz. */
function shortLabel(label: string, group: string): string {
  if (group === "energia") return label.replace(/^Energia CC acumulada do /, "").replace(/^Energia /, "").replace(/^./, (c) => c.toUpperCase());
  return label;
}

const PERIODS: [1 | 7 | 30, string][] = [[1, "Hoje"], [7, "7 dias"], [30, "30 dias"]];
const HOUR_MS = 3_600_000;

/** Solar, consumo e carga da bateria ao longo do tempo (médias por faixa, dado medido). */
function EnergyChart({ slug }: { slug: string }) {
  const [days, setDays] = useState<1 | 7 | 30>(1);
  const { data, isLoading } = trpc.bess.energyHistory.useQuery({ slug, days }, { enabled: !!slug, refetchInterval: days === 1 ? 5 * 60_000 : false });
  const pts = data?.points ?? [];
  const from = data?.from ?? 0;
  const today = days === 1 && from > 0;
  const fmtT = (t: number) => today
    ? `${new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit" })}h`
    : new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const sub = days === 1 ? "Hoje, desde 00h · dado medido, média a cada 30 min"
    : days === 7 ? "Últimos 7 dias · média a cada 2 h" : "Últimos 30 dias · média a cada 6 h";

  return (
    <section className="pe-card" aria-labelledby="pe-energy">
      <header className="pe-head">
        <div><h3 id="pe-energy">Energia ao longo do tempo</h3><p>{sub}</p></div>
        <div className="pe-seg" role="group" aria-label="Período">
          {PERIODS.map(([d, l]) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>{l}</button>)}
        </div>
      </header>
      <ul className="pe-legend" aria-hidden="true"><li data-k="sun">Solar</li><li data-k="load">Consumo</li><li data-k="soc">Carga da bateria</li></ul>
      {pts.length < 2 ? (
        <p className="plant-note">{isLoading ? "Carregando o histórico…" : "Ainda há poucas leituras neste período."}</p>
      ) : (
        <>
          <div className="pe-units" aria-hidden="true"><span>kW</span><span>%</span></div>
          <div className="pe-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={pts} margin={{ top: 6, right: 0, bottom: 0, left: -14 }}>
                <CartesianGrid stroke="#1f5262" strokeOpacity={0.55} vertical={false} />
                <XAxis dataKey="t" type="number" scale="time"
                  domain={today ? [from, from + 24 * HOUR_MS] : ["dataMin", "dataMax"]}
                  ticks={today ? [0, 6, 12, 18, 23].map((h) => from + h * HOUR_MS) : undefined}
                  tickFormatter={fmtT} stroke="#9db8bd" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={36} />
                <YAxis yAxisId="kw" stroke="#9db8bd" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis yAxisId="pct" orientation="right" domain={[0, 100]} ticks={[0, 50, 100]} stroke="#9db8bd" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                <Tooltip
                  cursor={{ stroke: "#9db8bd", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const r = payload[0].payload as { t: number; pv: number | null; load: number | null; soc: number | null };
                    return (
                      <div className="plant-tip">
                        <p>{new Date(r.t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</p>
                        <p className="plant-tip-row"><i style={{ background: "var(--pl-sun)" }} />Solar<b>{num(r.pv)} kW</b></p>
                        <p className="plant-tip-row"><i style={{ background: "var(--pl-sky)" }} />Consumo<b>{num(r.load)} kW</b></p>
                        <p className="plant-tip-row"><i style={{ background: "var(--pl-tide)" }} />Carga<b>{num(r.soc, 0)}%</b></p>
                      </div>
                    );
                  }}
                />
                <Area yAxisId="kw" dataKey="pv" stroke="#f4a636" strokeWidth={2.2} fill="#f4a636" fillOpacity={0.13} connectNulls={false} isAnimationActive={false} />
                <Line yAxisId="kw" dataKey="load" stroke="#e4f0f1" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                <Line yAxisId="pct" dataKey="soc" stroke="#5cc6c0" strokeWidth={2} strokeDasharray="4 4" dot={false} connectNulls={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
      <p className="pe-foot">Potência em kW · carga da bateria em %</p>
    </section>
  );
}

/** Energia CA medida por 1% de SOC numa LUNA2000-215 (docs/engenharia/ENERGIA-CA-ENTREGUE-LUNA2000-215.md:
 *  ~1,72–1,81 kWh). Usada na autonomia — não o rótulo de 215 kWh, que superestima ~15%. */
const KWH_PER_PCT_UNIT = 1.75;

function BatteryCard({ units, soc, load, sohs, offAt, cycles, onTech }: {
  units: number;
  soc: number | null;
  load: number | null;
  sohs: number[];
  offAt: number | null;
  cycles: { since: Date | string | null; cycles: number; warrantyCycles: number; cyclesPerDay: number; warrantyYears: number } | undefined;
  onTech: () => void;
}) {
  const kwhPerPct = Math.max(1, units) * KWH_PER_PCT_UNIT;
  const consuming = load != null && load > FLOW_MIN_KW;
  const above = soc != null && offAt != null ? soc - offAt : null;
  const autonomyH = consuming && above != null && above > 0 ? (above * kwhPerPct) / load! : null;
  const autonomyText = autonomyH != null
    ? `~${num(autonomyH, autonomyH < 10 ? 1 : 0)} h até ${offAt}%`
    : soc == null ? "Não calculada"
    : !consuming ? "Sem consumo agora"
    : above != null && above <= 0 ? "No limite de desliga"
    : "Não calculada";
  const hasCycles = !!cycles && !!cycles.since && cycles.cycles > 0;
  const left = hasCycles ? Math.max(0, cycles!.warrantyCycles - cycles!.cycles) : 0;
  const years = hasCycles && cycles!.cyclesPerDay > 0 ? left / cycles!.cyclesPerDay / 365 : null;

  return (
    <section className="pe-card pe-bat" aria-labelledby="pe-battery">
      <div className="pe-bat-text">
        <h3 id="pe-battery">Dados da bateria</h3>
        <p className="pe-bat-sub">Uso e disponibilidade</p>
        <p className="pe-bat-note">
          Autonomia = energia acima do limite de desliga ÷ consumo atual, com a capacidade medida em campo
          (~{num(KWH_PER_PCT_UNIT * 100, 0)} kWh CA por unidade, não os 215 kWh do rótulo).
          {years != null && (years > (cycles?.warrantyYears ?? 0)
            ? ` No ritmo atual, os ciclos da garantia durariam ~${num(years, 0)} anos — o prazo de ${cycles!.warrantyYears} anos vence antes.`
            : ` No ritmo atual, os ciclos da garantia se completam em ~${num(years, 1)} anos.`)}
        </p>
        <button type="button" className="pe-link" onClick={onTech}>Ver dados técnicos ↗</button>
      </div>
      <dl className="pe-bat-rows">
        <div>
          <dt>Ciclos acumulados</dt>
          <dd className={hasCycles ? "pe-big" : "pe-na"}>
            {hasCycles ? `≈ ${num(cycles!.cycles, 0)}` : "Não informado"}
            {hasCycles && <small>de {num(cycles!.warrantyCycles, 0)} da garantia · desde {new Date(cycles!.since!).toLocaleDateString("pt-BR")}</small>}
          </dd>
        </div>
        <div>
          <dt>Saúde · SOH</dt>
          <dd className={sohs.length ? undefined : "pe-na"}>{sohs.length ? sohs.map((v) => `${num(v, 0)}%`).join(" · ") : "Não informado"}</dd>
        </div>
        <div>
          <dt>Autonomia</dt>
          <dd className={autonomyH != null ? undefined : "pe-na"}>{autonomyText}</dd>
        </div>
      </dl>
    </section>
  );
}

function Stepper({ value, onChange, min, max, suffix = "" }: { value: number; onChange: (v: number) => void; min: number; max: number; suffix?: string }) {
  return (
    <span className="pc-stepper">
      <button type="button" aria-label="Diminuir" onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <b>{value}{suffix}</b>
      <button type="button" aria-label="Aumentar" onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </span>
  );
}

type NextItems = ReturnType<typeof useControllerNext>["items"];
const stateOf = (items: NextItems, key: "pumps" | "wells") => items?.find((a) => a.key === key && a.label !== "Controlador")?.state ?? null;
const panelOf = (items: NextItems, key: "pumps" | "wells") => !!items?.find((a) => a.key === key && a.panel);
const SRC_LABEL: Record<string, string> = { AUTO: "Automático", MANUAL: "Manual", BLACKOUT: "Proteção", SYSTEM: "Sistema" };
const ACT_LABEL: Record<string, string> = { TURN_ON: "Ligou a bomba", TURN_OFF: "Desligou a bomba", MODE_CHANGE: "Mudou o modo", CONFIG_CHANGE: "Mudou a configuração", ALERT: "Alerta" };

/** Operação da bomba + limites + câmera + histórico. Reusa as mesmas rotas da
 *  operação (command/setControlMode/updateConfigV2) e a mesma trava: o dashboard
 *  só comanda pela via legada (sonoff); onde há relé Waveshare, quem comanda é o
 *  Pi na planta (supervisão, Fase 2). Nada do laço de controle é tocado. */
function Controle({ slug }: { slug: string }) {
  const utils = trpc.useUtils();
  const status = trpc.bess.getSiteStatus.useQuery({ slug }, { enabled: !!slug, refetchInterval: 30_000 });
  const liveWave = trpc.bess.liveWaveshare.useQuery({ slug }, { refetchInterval: 10_000, retry: false }).data;
  const ruleQ = useControllerRule(slug).data;
  const next = useControllerNext(slug).items;
  const cams = trpc.camera.list.useQuery(undefined, { refetchInterval: 60_000 }).data ?? [];
  const siteCams = (cams as Array<{ slug: string; cameras: Array<{ id: number; name: string }> }>).find((x) => x.slug === slug)?.cameras ?? [];
  const actions = trpc.bess.getActions.useQuery({ slug, limit: 25 }, { enabled: !!slug, refetchInterval: 60_000 }).data ?? [];
  const ctlActs = useControllerActions(slug, 2, ruleQ != null).data;

  const invalidate = () => { utils.bess.getSiteStatus.invalidate({ slug }); utils.bess.getActions.invalidate({ slug }); };
  const command = trpc.bess.command.useMutation({ onSuccess: (r) => { (r.success ? toast.success : toast.error)(r.message); invalidate(); }, onError: (e) => toast.error(e.message) });
  const setMode = trpc.bess.setControlMode.useMutation({ onSuccess: (r) => { (r.success ? toast.success : toast.error)(r.message); invalidate(); }, onError: (e) => toast.error(e.message) });
  const saveLimits = trpc.bess.updateConfigV2.useMutation({ onSuccess: (r) => { (r.success ? toast.success : toast.error)(r.success ? "Limites salvos." : r.message); invalidate(); }, onError: (e) => toast.error(e.message) });

  const s = status.data;
  const [lim, setLim] = useState<{ off: number; on: number; cd: number } | null>(null);
  useEffect(() => { if (s && lim === null) setLim({ off: s.config.socMinDesliga, on: s.config.socMinReliga, cd: s.config.cooldownAcao ?? 5 }); }, [s, lim]);

  if (!s) return <p className="plant-note">Lendo o estado da planta…</p>;

  const hasWave = !!liveWave;
  const waveOk = hasWave && !!liveWave!.ok && liveWave!.ageMs < 30_000;
  const sonoffOnline = !!s.state.sonoffOnline;
  const hasAutomation = hasWave || !!s.site.mqttTopic;
  const automationOnline = hasWave ? waveOk : sonoffOnline;
  const canCommand = !hasWave && sonoffOnline;
  const mode = s.config.controlMode;
  const pumpState = s.derived.pumpState;
  const ctl = ruleQ?.rule ?? null;
  // Ações do painel + manobras do controlador numa lista só, da mais nova para a mais antiga.
  const hist: HistItem[] = [
    ...actions.map((a) => ({
      key: `p-${a.id}`, at: new Date(a.timestamp).getTime(), who: SRC_LABEL[a.source] ?? a.source, src: a.source,
      what: ACT_LABEL[a.action] ?? a.action, soc: a.socAtTime ?? null, note: a.userName ?? null,
    })),
    ...ctlHistItems(slug, ctlActs),
  ].sort((x, y) => y.at - x.at).slice(0, 25);
  const dirty = !!lim && (lim.off !== s.config.socMinDesliga || lim.on !== s.config.socMinReliga || lim.cd !== (s.config.cooldownAcao ?? 5));
  const limErr = lim && lim.on - lim.off < 3 ? "A religa precisa ficar ao menos 3 pontos acima da desliga." : null;

  return (
    <div className="pc">
      <section className="pc-card">
        <h3>Operação da bomba</h3>
        <p className="pc-sub">
          Controlador <b data-tone={automationOnline ? "ok" : "bad"}>{!hasAutomation ? "não instalado" : hasWave ? (waveOk ? "relé online" : "relé sem resposta") : automationOnline ? "online" : "sem comunicação"}</b>
          {ruleQ ? <>
            {" · "}Modo <b>{ctl?.mode === "manual" ? "bombas fora do automático" : ctl?.mode === "auto" ? "automático" : "sem leitura"}</b>
            {" · "}Bombas <b data-tone={panelOf(next, "pumps") ? "bad" : stateOf(next, "pumps") === "ON" ? "ok" : "idle"}>{panelOf(next, "pumps") ? "ligadas no quadro" : stateOf(next, "pumps") === "ON" ? "ligadas" : stateOf(next, "pumps") === "OFF" ? "desligadas" : "—"}</b>
            {ctl?.wells && <>{" · "}Poços <b data-tone={panelOf(next, "wells") ? "bad" : stateOf(next, "wells") === "ON" ? "ok" : "idle"}>{panelOf(next, "wells") ? "ligados no quadro" : stateOf(next, "wells") === "ON" ? "ligados" : stateOf(next, "wells") === "OFF" ? "desligados" : "—"}</b></>}
          </> : <>
            {" · "}Modo <b>{mode === "AUTO" ? "automático" : "manual"}</b>
            {pumpState && <> · Bomba <b data-tone={pumpState === "ON" ? "ok" : "idle"}>{pumpState === "ON" ? "ligada" : pumpState === "OFF" ? "desligada" : "—"}</b></>}
          </>}
        </p>
        {!ruleQ && <div className="pc-actions">
          <button type="button" className="pc-btn pc-on" disabled={!canCommand || command.isPending} onClick={() => command.mutate({ slug, action: "on" })}>Ligar bomba</button>
          <button type="button" className="pc-btn pc-off" disabled={!canCommand || command.isPending} onClick={() => command.mutate({ slug, action: "off" })}>Desligar</button>
          <button type="button" className="pc-btn pc-ghost" disabled={setMode.isPending} onClick={() => setMode.mutate({ slug, mode: mode === "AUTO" ? "MANUAL" : "AUTO" })}>Mudar para {mode === "AUTO" ? "manual" : "automático"}</button>
        </div>}
        {ruleQ
          ? <p className="pc-note">Quem liga e desliga é o controlador na planta, pela regra abaixo. Ligar, desligar e trocar o modo pelo painel entram na Fase 2.</p>
          : hasWave
          ? <p className="pc-note">A bomba é comandada pelo controlador na planta (relé). O comando pelo dashboard entra na Fase 2, depois do teste em campo.</p>
          : !hasAutomation ? <p className="pc-note">Bomba operada no local; sem automação cadastrada.</p>
          : !automationOnline ? <p className="pc-note pc-warn">Automação sem comunicação: um comando enviado agora não chega à bomba.</p>
          : null}
      </section>

      {ruleQ ? <ControllerRuleCard slug={slug} q={ruleQ} soc={s.derived.soc ?? s.state.currentSoc ?? null} kind="pc" /> : (
      <section className="pc-card">
        <h3>Limites de operação</h3>
        {lim && (
          <>
            <div className="pc-lim">
              <div><span>Desliga em</span><Stepper value={lim.off} min={5} max={60} suffix="%" onChange={(v) => setLim({ ...lim, off: v })} /></div>
              <div><span>Religa em</span><Stepper value={lim.on} min={10} max={80} suffix="%" onChange={(v) => setLim({ ...lim, on: v })} /></div>
              <div><span>Cooldown</span><Stepper value={lim.cd} min={0} max={30} suffix=" min" onChange={(v) => setLim({ ...lim, cd: v })} /></div>
            </div>
            <p className="pc-note">Janela horária {s.config.horarioLiberacao}–{s.config.horarioCorte}. A faixa é a regra: desliga no limite inferior e religa no superior, dentro da janela.</p>
            {limErr && <p className="pc-note pc-warn">{limErr}</p>}
            <div className="pc-actions">
              <button type="button" className="pc-btn pc-save" disabled={!dirty || !!limErr || saveLimits.isPending} onClick={() => saveLimits.mutate({ slug, socMinDesliga: lim.off, socMinReliga: lim.on, cooldownAcao: lim.cd })}>Salvar limites</button>
              {dirty && <button type="button" className="pc-btn pc-ghost" onClick={() => setLim({ off: s.config.socMinDesliga, on: s.config.socMinReliga, cd: s.config.cooldownAcao ?? 5 })}>Desfazer</button>}
            </div>
          </>
        )}
      </section>
      )}

      {siteCams.length > 0 && (
        <section className="pc-card">
          <h3>Câmera · casa de bombas</h3>
          <div className="pc-cams">
            {siteCams.map((c) => (
              <Link key={c.id} href={`/cameras/${c.id}`} className="pc-cam">
                <img src={`/api/camera/${c.id}/frame.jpg`} alt={c.name} loading="lazy" />
                <span className="pc-cam-live"><i />ao vivo</span>
                <span className="pc-cam-name">{c.name} <small>abrir →</small></span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="pc-card">
        <h3>Histórico de ações</h3>
        {ruleQ && <p className="pc-note">
          Manobras do controlador da usina dos últimos 2 dias, junto com as ações feitas pelo painel.
          {ctlActs && !ctlActs.ok && <> <b className="pc-warn">Sem resposta do controlador agora ({ctlActs.err}); só as ações do painel aparecem.</b></>}
        </p>}
        {hist.length === 0
          ? <p className="plant-note">Nenhuma ação registrada ainda.</p>
          : (
            <ul className="pc-hist">
              {hist.map((a) => (
                <li key={a.key}>
                  <time>{new Date(a.at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</time>
                  <span className="pc-src" data-src={a.src}>{a.who}</span>
                  <span className="pc-act">{a.what}</span>
                  {a.soc != null && <span className="pc-soc">SOC {Math.round(a.soc)}%</span>}
                  {a.note && <span className="pc-user">{a.note}</span>}
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  );
}

export default function Plant() {
  const [, params] = useRoute("/planta/:slug");
  const slug = params?.slug ?? "";
  const { data: sites } = trpc.bess.sites.useQuery(undefined, { staleTime: 5 * 60_000 });
  const status = trpc.bess.getSiteStatus.useQuery({ slug }, { enabled: !!slug, refetchInterval: 30_000 });
  const telemetry = trpc.telemetry.site.useQuery({ slug }, { enabled: !!slug, refetchInterval: 30_000, retry: false });
  const { q: ruleMain, items: nextMain } = useControllerNext(slug);

  const lastRound = useRef<{ slug: string; battery: number; pv: number; load: number; byBattery: Record<number, number | null> } | null>(null);
  const [tab, setTab] = useState<TabId>("agora");
  const [inverterId, setInverterId] = useState<number | null>(null);

  const cycles = trpc.telemetry.cycles.useQuery({ slug }, { enabled: !!slug, staleTime: 10 * 60_000 }).data;
  const alarmsQuery = trpc.bess.alarms.useQuery({ slug }, { enabled: !!slug, refetchInterval: 60_000 });
  const alarms = (alarmsQuery.data ?? []).filter((a) => a.active);

  // Ordem do portal da Huawei (INV1, INV2, BESS1, BESS2), não a de descoberta.
  const devices = [...(telemetry.data?.devices ?? [])].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "pt-BR", { numeric: true }));
  const batteries = devices.filter((d) => d.kind === "ess");
  const inverters = devices.filter((d) => d.kind === "inverter");
  const titles = useMemo(() => {
    const t = new Map<number, string>();
    batteries.forEach((d, i) => t.set(d.id, deviceTitle(d, i)));
    inverters.forEach((d, i) => t.set(d.id, deviceTitle(d, i)));
    devices.filter((d) => !t.has(d.id)).forEach((d, i) => t.set(d.id, deviceTitle(d, i)));
    return t;
  }, [telemetry.data]);

  const nav = (
    <nav className="plant-nav" aria-label="Plantas">
      <span className="plant-brand"><img src="/gama-mark.png" alt="" />GAMA<b>SOLAR</b></span>
      <Link href="/" className="plant-back">Voltar à operação</Link>
      {(sites ?? []).map((s) => (
        <Link key={s.slug} href={`/planta/${s.slug}`} aria-current={s.slug === slug ? "page" : undefined}>{s.name}</Link>
      ))}
    </nav>
  );

  if (telemetry.error || status.data === null) {
    return (
      <div className="plant">
        <div style={{ position: "relative", minHeight: "4rem" }}>{nav}</div>
        <p className="plant-empty">Não encontramos esta planta. Escolha uma das plantas acima ou volte à operação.</p>
      </div>
    );
  }

  const s = status.data;
  const soc = s?.derived.soc ?? s?.state.currentSoc ?? null;
  // A coleta lê a bateria e, 70 s depois, os inversores. Nesse intervalo o
  // estado mistura bateria nova com solar da rodada anterior (ao amanhecer dá
  // "carrega 2,8 kW com sol de 2 kW"). Só mostramos potências de uma rodada
  // completa: inversores lidos depois da bateria.
  const round = (() => {
    if (batteries.length === 0 || inverters.length === 0) return null;
    const at = (d: Device) => (d.lastSampleAt ? new Date(d.lastSampleAt).getTime() : 0);
    const bat = batteries.reduce((a, d) => a + (pointValue(d, "ch_discharge_power") ?? 0), 0);
    const sun = inverters.reduce((a, d) => a + (pointValue(d, "active_power") ?? 0), 0);
    return {
      complete: Math.min(...inverters.map(at)) >= Math.max(...batteries.map(at)),
      battery: bat, pv: sun, load: Math.max(0, sun - bat),
      byBattery: Object.fromEntries(batteries.map((d) => [d.id, pointValue(d, "ch_discharge_power")])) as Record<number, number | null>,
    };
  })();
  if (round?.complete) lastRound.current = { slug, ...round };
  const held = lastRound.current?.slug === slug ? lastRound.current : null;
  const battery = held?.battery ?? s?.state.currentBatteryPower ?? null;
  const pv = held?.pv ?? s?.state.currentPvPower ?? null;
  const load = held?.load ?? s?.state.currentLoadPower ?? null;
  const batteryPower = (b: Device) => (held && b.id in held.byBattery ? held.byBattery[b.id] : pointValue(b, "ch_discharge_power"));
  const age = s?.derived.socAgeSeconds ?? null;
  const media = s?.site.backgroundUrl ?? null;
  const isVideo = !!media && /\.(mp4|webm)$/i.test(media);
  const lightVideo = isVideo ? media!.replace(/\.(mp4|webm)$/i, ".hero.mp4") : null;
  const poster = isVideo ? media!.replace(/\.(mp4|webm)$/i, ".hero.jpg") : null;
  // Planta com controlador: só a regra lida dele, e só se a leitura for recente. Sem ela, nenhuma marca.
  const ctlRule = ruleMain && !ruleIsStale(ruleMain) ? ruleMain.rule : null;
  const marks = s && ruleMain && !ctlRule ? [] : s ? [
    { kind: "on" as const, at: ctlRule ? ctlRule.pumps.on : s.config.socMinReliga, label: ctlRule ? "bombas ligam" : "religa" },
    { kind: "off" as const, at: ctlRule ? ctlRule.pumps.off : s.config.socMinDesliga, label: ctlRule ? "bombas param" : "desliga" },
    ...(!ruleMain && s.config.socBlackout != null && s.config.socMinDesliga - s.config.socBlackout >= 6
      ? [{ kind: "blackout" as const, at: s.config.socBlackout, label: "limite" }] : []),
  ] : [];

  const socs = batteries.map((b) => pointValue(b, "battery_soc")).filter((v): v is number => v != null);
  const spread = socs.length > 1 ? Math.max(...socs) - Math.min(...socs) : 0;
  const hottest = inverters
    .map((d) => ({ t: pointValue(d, "temperature"), name: titles.get(d.id) }))
    .filter((x): x is { t: number; name: string } => x.t != null)
    .sort((a, b) => b.t - a.t)[0];

  // Padrão: cena em vetor. A versão com arte gerada fica em ?cena=arte.
  const Scene = new URLSearchParams(window.location.search).get("cena") === "arte" ? PlantSceneArt : PlantScene;
  const unit = (v: number | null, u: string, d = 1) => (v == null ? "—" : `${num(v, d)} ${u}`);
  const loadWord = (v: "ON" | "OFF" | null, g: "a" | "o") => (v === "ON" ? `ligad${g}s` : v === "OFF" ? `desligad${g}s` : "—");
  const panelWord = (v: "ON" | "OFF" | null, g: "a" | "o", panel: boolean) => (panel ? `ligad${g}s no quadro` : loadWord(v, g));
  const ctlText = !ruleMain ? null : !ctlRule ? "sem leitura do controlador"
    : `bombas ${panelWord(stateOf(nextMain, "pumps") ?? ctlRule.state.pumps, "a", panelOf(nextMain, "pumps"))}${ctlRule.wells ? `, poços ${panelWord(stateOf(nextMain, "wells") ?? ctlRule.state.wells, "o", panelOf(nextMain, "wells"))}` : ""}`;
  const pumpText = ctlText ?? (!s ? "—" : !s.state.sonoffOnline ? "automação sem comunicação" : s.derived.pumpState === "ON" ? "ligada" : s.derived.pumpState === "OFF" ? "desligada" : "estado desconhecido");
  // Contagem do painel vem da era da automação antiga; onde o controlador da planta comanda ela não vale.
  const onToday = ruleMain ? null : s?.state.pumpOnSecondsToday ?? null;
  const sceneDetails: Record<string, SceneDetail> = {
    solar: {
      title: "Geração solar",
      rows: [
        ["Potência agora", unit(pv, "kW")],
        ...inverters.map((d): [string, string] => [titles.get(d.id) ?? "Inversor", unit(pointValue(d, "active_power"), "kW")]),
        ["Gerado hoje", unit(inverters.reduce((a, d) => a + (pointValue(d, "day_cap") ?? 0), 0), "kWh")],
      ],
      tab: "inversores", tabLabel: "Ver inversores",
    },
    load: {
      title: "Consumo e bomba",
      rows: [
        ["Consumo agora", unit(load, "kW")],
        [ruleMain ? "Cargas" : "Bomba", pumpText],
        ...(onToday != null ? [["Ligada hoje", `${Math.floor(onToday / 3600)} h ${Math.round((onToday % 3600) / 60)} min`] as [string, string]] : []),
      ],
      tab: "historico", tabLabel: "Ver histórico",
    },
  };
  for (const b of batteries) {
    sceneDetails[`bat:${b.id}`] = {
      title: titles.get(b.id) ?? "Bateria",
      rows: [
        ["Carga", unit(pointValue(b, "battery_soc"), "%", 0)],
        ["Potência", unit(batteryPower(b), "kW")],
        ["Saúde", unit(pointValue(b, "battery_soh"), "%", 0)],
        ["Carregado hoje", unit(pointValue(b, "charge_cap"), "kWh")],
        ["Descarregado hoje", unit(pointValue(b, "discharge_cap"), "kWh")],
        ["Nº de série", b.serial ?? "—"],
      ],
      tab: "leituras", tabLabel: "Ver todas as leituras",
    };
  }
  for (const d of inverters) {
    const st = d.summary.status ?? "—";
    sceneDetails[`inv:${d.id}`] = {
      title: titles.get(d.id) ?? "Inversor",
      rows: [
        ["Estado", st],
        ["Potência", unit(pointValue(d, "active_power"), "kW")],
        ["Temperatura", unit(pointValue(d, "temperature"), "°C")],
        ["Gerado hoje", unit(pointValue(d, "day_cap"), "kWh")],
        ["Eficiência", unit(pointValue(d, "efficiency"), "%")],
      ],
      tab: `inversores:${d.id}`, tabLabel: "Abrir este inversor",
    };
  }

  const shownInverter = inverters.find((d) => d.id === inverterId) ?? inverters[0];

  return (
    <div className="plant">
      <header className="plant-hero">
        {media && (isVideo
          ? (slowLink
              ? <img className="plant-hero-media" src={poster!} alt="" onError={(e) => { e.currentTarget.style.display = "none"; }} />
              : <video
                  className="plant-hero-media"
                  src={lightVideo!}
                  poster={poster!}
                  autoPlay muted loop playsInline preload="metadata" aria-hidden="true"
                  onError={(e) => { if (!e.currentTarget.src.endsWith(media)) e.currentTarget.src = media; }}
                />)
          : <img className="plant-hero-media" src={media} alt="" />)}
        {nav}
        <div className="plant-hero-inner">
          <p className="plant-name">{s?.site.name ?? telemetry.data?.name ?? " "}</p>
          <h1 className="plant-sentence">{s ? sentence(soc, battery, pv, load) : "Lendo a planta…"}</h1>
          {s && (
            <p className="plant-fresh" data-stale={age != null && age > STALE_SECONDS}>
              Leitura {ago(age)}{age != null && age > STALE_SECONDS ? ". Os números abaixo podem estar desatualizados." : ""}
            </p>
          )}
        </div>
      </header>

      <div className="plant-tabs" role="tablist" aria-label="Seções da planta">
        {([
          ["agora", "Agora"],
          ["controle", "Controle"],
          ["inversores", `Inversores${inverters.length ? ` (${inverters.length})` : ""}`],
          ["historico", "Histórico"],
          ["leituras", "Todas as leituras"],
        ] as [TabId, string][]).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      <div className="plant-body">
        {tab === "agora" && alarms.length > 0 && (
          <section className="plant-alarms" aria-label="Alarmes ativos">
            {alarms.map((a) => (
              <p key={a.id} data-severity={a.severity}>
                <strong>{a.severity === "CRITICAL" ? "Alarme crítico" : a.severity === "WARNING" ? "Alarme" : "Aviso"}</strong>
                {a.description.split(/(?<=\.)\s/)[0]}
                <span>aberto {ago(Math.round((Date.now() - new Date(a.openedAt).getTime()) / 1000))}</span>
              </p>
            ))}
          </section>
        )}

        {tab === "agora" && (
        <section className="plant-section plant-now-tab" data-alarms={alarms.length > 0} aria-labelledby="pl-now">
          <h2 id="pl-now" className="plant-sr">Energia agora</h2>
          <Scene
            hour={plantHour()}
            pv={pv}
            load={load}
            batteries={batteries.length > 0
              ? batteries.map((b) => ({ id: b.id, title: titles.get(b.id) ?? "Bateria", soc: pointValue(b, "battery_soc"), power: batteryPower(b) }))
              : [{ id: 0, title: "Bateria", soc, power: battery }]}
            inverters={inverters.map((d) => {
              const st = d.summary.status ?? "";
              return {
                id: d.id, title: titles.get(d.id) ?? "Inversor", kw: pointValue(d, "active_power"),
                tone: /falha|parado|desligado/i.test(st) ? "bad" as const : /rede|off-grid|gerando|operando/i.test(st) ? "ok" as const : "idle" as const,
              };
            })}
            marks={marks}
            pumpNote={ctlText ?? (!s ? "" : !s.state.sonoffOnline ? "automação sem comunicação" : s.derived.pumpState === "ON" ? "bomba ligada" : s.derived.pumpState === "OFF" ? "bomba desligada" : "")}
            fmt={num}
            details={sceneDetails}
            onGo={(target) => {
              const [name, id] = target.split(":");
              if (name === "inversores" && id) setInverterId(Number(id));
              setTab(name as TabId);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
          <div className="pe-stack">
            <ControllerNext slug={slug} className="pe-card" style={{ padding: "14px 16px" }} />
            <EnergyChart slug={slug} />
            <BatteryCard
              units={batteries.length}
              soc={soc}
              load={load}
              sohs={batteries.map((b) => pointValue(b, "battery_soh")).filter((v): v is number => v != null)}
              offAt={ruleMain ? ctlRule?.pumps.off ?? null : s?.config.socMinDesliga ?? null}
              cycles={cycles ?? undefined}
              onTech={() => { setTab("leituras"); window.scrollTo({ top: 0, behavior: "smooth" }); }}
            />
          </div>
          {spread >= 10 && (
            <div className="plant-strip">
              <p className="plant-warn">Baterias com {num(spread, 0)} pontos de diferença de carga</p>
            </div>
          )}
        </section>
        )}

        {tab === "controle" && (
          <section className="plant-section" aria-labelledby="pl-ctl">
            <h2 id="pl-ctl">Controle</h2>
            <p className="plant-lead">Operação da bomba, limites de carga e o histórico do que o sistema fez.</p>
            <Controle slug={slug} />
          </section>
        )}

        {tab === "inversores" && (inverters.length === 0
          ? <p className="plant-note plant-section">Nenhum inversor enviou leitura ainda.</p>
          : (
          <section className="plant-section" aria-labelledby="pl-inv">
            <h2 id="pl-inv">Inversores</h2>
            <p className="plant-lead">
              {hottest ? `O mais quente agora é o ${hottest.name}, a ${num(hottest.t)} °C.` : "Estado, saída e strings de cada inversor."}
            </p>
            {inverters.length > 1 && (
              <div className="plant-picks">
                {inverters.map((d) => (
                  <button key={d.id} type="button" aria-pressed={d.id === shownInverter?.id} onClick={() => setInverterId(d.id)}>
                    {titles.get(d.id)}
                  </button>
                ))}
              </div>
            )}
            {shownInverter && <Inverter key={shownInverter.id} device={shownInverter} title={titles.get(shownInverter.id) ?? "Inversor"} />}
          </section>
        ))}

        {tab === "historico" && (
          <section className="plant-section" aria-labelledby="pl-hist">
            <h2 id="pl-hist">Histórico</h2>
            <p className="plant-lead">Escolha o equipamento e o período.</p>
            <History devices={devices} titles={titles} />
          </section>
        )}

        {tab === "leituras" && (
        <section className="plant-section" aria-labelledby="pl-all">
          <h2 id="pl-all">Todas as leituras</h2>
          <p className="plant-lead">Tudo o que cada equipamento informou na última leitura, sem filtro.</p>
          {devices.length > 0
            ? <AllReadings devices={devices} titles={titles} />
            : <p className="plant-note">{telemetry.isLoading ? "Carregando os equipamentos…" : "Nenhum equipamento enviou leitura ainda. A primeira chega em até 15 minutos."}</p>}
        </section>
        )}
      </div>
    </div>
  );
}
