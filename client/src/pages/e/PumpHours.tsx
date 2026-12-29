/**
 * Horas de bomba por dia, por carga, no visual do front E. Fonte: bess.pumpHours (potência medida:
 * leitura direta da usina quando cobre o dia, senão a nuvem do fabricante). Só leitura.
 */
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";

type Data = NonNullable<inferRouterOutputs<AppRouter>["bess"]["pumpHours"]>;
type Day = Data["days"][number];

// Cores do tema (claro ou escuro), definidas em e-abas.css.
// Segunda carga em roxo: azul-claro e ciano ficavam iguais no tema escuro.
const COLORS = ["var(--load)", "var(--load2)"];
const MUT = "var(--mut)", LINE = "var(--line)", CRIT = "var(--crit)";

const h = (v: number | null | undefined) => (v == null ? "–" : v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const hm = (t: number | null) => (t == null ? "–" : new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
const dm = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;

/** Dias desde 1º de maio (início do histórico útil). */
function sinceMay(): number {
  const now = new Date();
  const may = new Date(now.getFullYear() - (now.getMonth() < 4 ? 1 : 0), 4, 1);
  return Math.min(400, Math.ceil((now.getTime() - may.getTime()) / 86_400_000) + 1);
}

export default function PumpHours({ slug }: { slug: string }) {
  const [period, setPeriod] = useState<"30" | "90" | "maio">("30");
  const days = period === "30" ? 30 : period === "90" ? 90 : sinceMay();
  const { data, isLoading, error } = trpc.bess.pumpHours.useQuery({ slug, days }, { refetchInterval: 5 * 60_000, retry: false });

  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const loads = data?.loads ?? [];
  const main = loads[0]?.key;

  const rows = useMemo(() => (data?.days ?? []).map((d) => ({
    ...d,
    label: dm(d.date),
    ...Object.fromEntries(Object.entries(d.loads).map(([k, v]) => [k, v.hours])),
  })), [data]);

  // Média do período: só dias completos (hoje e dias com falha de leitura ficam fora).
  const valid = (data?.days ?? []).filter((d) => !d.partial && d.date !== todayKey);
  const avg = (k: string) => (valid.length ? valid.reduce((s, d) => s + (d.loads[k]?.hours ?? 0), 0) / valid.length : null);
  const thisMonth = data?.months.find((m) => m.month === todayKey.slice(0, 7));
  const offDays = (data?.days ?? []).filter((d) => (d.batteryOffH ?? 0) >= 0.25).length;
  const todayRow = data?.days.find((d) => d.date === todayKey);

  if (error) {
    return (
      <section className="cx-card" aria-labelledby="cx-pump">
        <h2 id="cx-pump" className="d">Horas de bomba</h2>
        <p className="cx-note" data-tone="warn">Não foi possível carregar as horas de bomba: {error.message}</p>
      </section>
    );
  }

  return (
    <section className="cx-card" aria-labelledby="cx-pump">
      <header>
        <div>
          <h2 id="cx-pump" className="d">Horas de bomba</h2>
          <p className="cx-sub">Por dia, pela potência consumida: {data?.rule ?? "…"}. Leitura direta da usina quando cobre o dia, senão a nuvem do fabricante.</p>
        </div>
        <div className="cx-seg" role="group" aria-label="Período">
          {([["30", "30 dias"], ["90", "90 dias"], ["maio", "Desde maio"]] as const).map(([p, l]) => (
            <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}>{l}</button>
          ))}
        </div>
      </header>

      <dl className="cx-facts">
        {loads.map((l) => (
          <div key={`today-${l.key}`}><dt>{l.label}, hoje até agora</dt><dd>{h(todayRow?.loads[l.key]?.hours ?? 0)}<small>h</small></dd></div>
        ))}
        {loads.map((l) => (
          <div key={`m-${l.key}`}><dt>{l.label}, média deste mês</dt><dd>{h(thisMonth?.loads[l.key]?.avgH)}<small>h/dia</small></dd></div>
        ))}
        {loads.map((l) => (
          <div key={`p-${l.key}`}><dt>{l.label}, média do período</dt><dd>{h(avg(l.key))}<small>h/dia</small></dd></div>
        ))}
        <div><dt>Dias em que a bateria desligou</dt><dd>{offDays}<small>no período</small></dd></div>
      </dl>

      {loads.length > 1 && (
        <ul className="cx-legend" aria-hidden="true">
          {loads.map((l, i) => <li key={l.key} style={{ ["--c" as string]: COLORS[i] }}><i />{l.label}, horas</li>)}
        </ul>
      )}

      {rows.length < 2 ? <p className="cx-note">{isLoading ? "Calculando as horas de bomba…" : "Ainda há poucas leituras neste período."}</p> : (
        <div className="cx-chart sm">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -18 }} barCategoryGap={rows.length > 60 ? 1 : "18%"}>
              <CartesianGrid stroke={LINE} vertical={false} />
              <XAxis dataKey="label" stroke={MUT} tick={{ fontSize: 12, fill: MUT }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis domain={[0, 24]} ticks={[0, 6, 12, 18, 24]} unit=" h" stroke={MUT} tick={{ fontSize: 12, fill: MUT }} tickLine={false} axisLine={false} />
              {main && avg(main) != null && (
                <ReferenceLine y={avg(main)!} stroke={MUT} strokeDasharray="4 4"
                  label={{ value: `média ${h(avg(main))} h`, position: "insideTopLeft", fill: MUT, fontSize: 12 }} />
              )}
              <Tooltip cursor={{ fill: "var(--hover)" }} content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const d = payload[0].payload as Day & { label: string };
                return (
                  <div className="cx-tip">
                    <p>{new Date(`${d.date}T12:00`).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" })}{d.date === todayKey ? ", até agora" : ""}</p>
                    {loads.map((l, i) => {
                      const v = d.loads[l.key];
                      return (
                        <p key={l.key}><i style={{ background: COLORS[i] }} />{l.label}<b>{h(v?.hours)} h · {v?.starts ?? 0} partida{v?.starts === 1 ? "" : "s"}{v?.firstOn ? ` · ${hm(v.firstOn)}–${hm(v.lastOff)}` : ""}</b></p>
                      );
                    })}
                    <p>Carga mínima da bateria<b>{d.minSoc == null ? "–" : `${d.minSoc}%`}</b></p>
                    {(d.batteryOffH ?? 0) >= 0.25 && <p style={{ color: CRIT }}>Bateria desligada por {h(d.batteryOffH)} h</p>}
                    {d.partial && d.date !== todayKey && <p>Dia incompleto: leitura em {h(d.daytimeCoverageH)} de 13 h do dia</p>}
                    <p>{d.source === "direct" ? "Leitura direta da usina" : "Nuvem do fabricante"}</p>
                  </div>
                );
              }} />
              {loads.map((l, i) => (
                <Bar key={l.key} dataKey={l.key} fill={COLORS[i]} radius={[3, 3, 0, 0]} isAnimationActive={false}>
                  {rows.map((r) => (
                    <Cell key={r.date} fill={(r.batteryOffH ?? 0) >= 0.25 && i === 0 ? CRIT : COLORS[i]} fillOpacity={r.partial ? 0.4 : 1} />
                  ))}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="cx-sub">Barras vermelhas: dia em que a bateria desligou. Barras claras: dia com leitura incompleta, fora das médias.</p>

      {data && data.months.length > 0 && (
        <div className="cx-tablewrap">
          <table className="cx-table cx-table-m">
            <caption className="cx-sub">Por mês, só com os dias de leitura completa.</caption>
            <thead>
              <tr>
                <th scope="col">Mês</th>
                {loads.map((l) => <th key={l.key} scope="col">{l.label}<br /><span>média · mediana, h/dia</span></th>)}
                {loads.map((l) => <th key={`on-${l.key}`} scope="col">{loads.length > 1 ? l.label : "Dias"}<br /><span>dias ligada · h nesses dias</span></th>)}
                <th scope="col">Partidas<br /><span>por dia</span></th>
                <th scope="col">Bateria<br /><span>dias desligada</span></th>
                <th scope="col">Dias<br /><span>completos</span></th>
              </tr>
            </thead>
            <tbody>
              {[...data.months].reverse().map((m) => (
                <tr key={m.month}>
                  <th scope="row">{monthName(m.month)}{m.month === todayKey.slice(0, 7) ? " (até hoje)" : ""}</th>
                  {/* data-th: o nome da coluna, que no celular aparece ao lado do valor (cada mês vira um cartão). */}
                  {loads.map((l) => <td key={l.key} data-th={`${l.label}: média · mediana, h/dia`}><span><b>{h(m.loads[l.key]?.avgH)}</b> · {h(m.loads[l.key]?.medianH)}</span></td>)}
                  {loads.map((l) => <td key={`on-${l.key}`} data-th={`${loads.length > 1 ? `${l.label}: dias` : "Dias"} ligada · h nesses dias`}><span>{m.loads[l.key]?.daysOn ?? 0} · {h(m.loads[l.key]?.avgOnDaysH)}</span></td>)}
                  <td data-th="Partidas por dia">{main ? h(m.loads[main]?.startsPerDay) : "–"}</td>
                  <td data-th="Bateria: dias desligada" data-crit={m.batteryOffDays > 0 ? "true" : undefined}>{m.batteryOffDays}</td>
                  <td data-th="Dias completos"><span>{m.validDays}{m.partialDays ? <span className="cx-mut"> (+{m.partialDays})</span> : null}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="cx-sub">A bateria desligada só é detectada pela leitura direta (Barragem desde 21/10, Piscinão desde 06/12). Quando a planta apaga de vez, a internet cai junto e esse período aparece como dia incompleto.</p>
    </section>
  );
}
