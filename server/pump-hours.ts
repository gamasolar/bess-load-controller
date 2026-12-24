/**
 * Horas de bomba por dia, por carga, a partir da potência consumida pela planta. SÓ LEITURA.
 *
 * Não depende do registro de ações (bess_actions): desde 17/10 quem comanda a Barragem é o Pi, que
 * não registra nada, e a bomba de 100 CV do Piscinão é ligada à mão. A potência medida é a única
 * fonte que enxerga todas as partidas.
 *
 * Fonte por dia: a leitura direta do SmartLogger (30 s) quando ela cobre o dia; senão a nuvem do
 * fabricante (bess_readings, ~4 a 16 min). Cada leitura vale até a próxima, com teto (lacuna maior
 * que o teto não conta como bomba ligada nem desligada: vira "sem dado").
 *
 * Critérios (histograma de 01/05 a 08/12/2026):
 *  - Barragem: 0–15 kW parada, 45–55 kW as duas bombas; quase nada entre 15 e 40. Ligada = ≥ 30 kW.
 *  - Piscinão: < 10 kW piso (auxiliares); 10–45 kW rede dos poços; ≥ 45 kW bomba de 100 CV.
 *    Levantamento de 24/12 (leitura direta de 06 a 24/12 cruzada com as manobras da guarda do Pi):
 *    poços ≈ 14 kW (13,5–14,1 kW em 6 manobras), às vezes ~30 kW; bomba de 100 CV parte com ≈ +78 kW e
 *    roda entre 55 e 80 kW (sozinha já chegou a 101 kW), só em dia útil, ligada à mão. Com ela ligada não
 *    há como separar os poços pelo consumo: essas horas não entram como poços (antes, ≥ 85 kW contava
 *    como as duas juntas, o que era falso).
 */
import { and, asc, eq, gte } from "drizzle-orm";
import { bessReadings, smartloggerLive } from "../drizzle/schema";
import { getDb } from "./db";

/** `minRunMin`: corrida mais curta que isso é descartada (passagem pela faixa durante a partida ou a
 *  parada de outra carga, não a carga em si). */
export type LoadDef = { key: string; label: string; isOn: (kw: number) => boolean; minRunMin?: number };

export const PUMP_LOADS: Record<string, { loads: LoadDef[]; rule: string }> = {
  barragem: {
    rule: "bombas ligadas quando o consumo passa de 30 kW",
    loads: [{ key: "bombas", label: "Bombas (2 × 30 CV)", isOn: (kw) => kw >= 30 }],
  },
  piscinao: {
    rule: "bomba de 100 CV acima de 45 kW; rede dos poços entre 10 e 45 kW (com a bomba de 100 CV ligada, os poços não são contados: não dá para separar pelo consumo)",
    loads: [
      { key: "bomba100", label: "Bomba 100 CV", isOn: (kw) => kw >= 45 },
      // A bomba de 100 CV passa pela faixa de 10–45 kW ao partir e ao parar (uma leitura da nuvem vale
      // até 16 min): sem o mínimo de 30 min, isso aparecia como 0,3 h/dia de "poços" antes de outubro.
      { key: "pocos", label: "Rede dos poços", isOn: (kw) => kw >= 10 && kw < 45, minRunMin: 30 },
    ],
  },
};

export type Sample = { t: number; kw: number | null; soc: number | null; batteryOff?: boolean };

export type LoadDay = { hours: number; starts: number; firstOn: number | null; lastOff: number | null };
export type DaySummary = {
  date: string; // AAAA-MM-DD no horário local do servidor (-03)
  source: "direct" | "cloud";
  /** Horas com dado entre 06h e 19h (13 h no máximo). Dia com menos de 11 h é parcial. */
  daytimeCoverageH: number;
  partial: boolean;
  minSoc: number | null;
  /** Horas com o conversor da bateria parado e a leitura respondendo. Só na leitura direta. */
  batteryOffH: number | null;
  loads: Record<string, LoadDay>;
};

const HOUR = 3_600_000;
const MIN_DAYTIME_H = 11;

const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const nextMidnight = (t: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
};
const atHour = (t: number, h: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime();
};
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Resume as leituras em dias. `samples` em ordem de tempo; `maxGapMs` é o quanto uma leitura vale no
 * máximo (2 min na direta, 20 min na nuvem). Uma parada de até `mergeGapMs` conta como a mesma corrida
 * (na nuvem uma leitura baixa isolada não é partida; na direta usamos 3 min, só a partida em sequência
 * das duas bombas). Função pura, testada em pump-hours.test.ts.
 */
export function summarizeDays(samples: Sample[], maxGapMs: number, loads: LoadDef[], source: "direct" | "cloud", now = Date.now(), mergeGapMs = 10 * 60_000): DaySummary[] {
  type Acc = { cover: number; minSoc: number | null; off: number; runs: Record<string, Array<[number, number]>> };
  const days = new Map<string, Acc>();
  const acc = (date: string): Acc => {
    let a = days.get(date);
    if (!a) {
      a = { cover: 0, minSoc: null, off: 0, runs: Object.fromEntries(loads.map((l) => [l.key, []])) };
      days.set(date, a);
    }
    return a;
  };

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const next = i + 1 < samples.length ? samples[i + 1].t : now;
    // A leitura vale até a próxima (com teto) e nunca atravessa a meia-noite.
    const end = Math.min(next, s.t + maxGapMs, nextMidnight(s.t), now);
    if (end <= s.t) continue;
    const a = acc(localDate(s.t));
    if (s.soc != null && s.soc > 0) a.minSoc = a.minSoc == null ? s.soc : Math.min(a.minSoc, s.soc);
    if (s.batteryOff) a.off += end - s.t;
    if (s.kw == null) continue;
    const day0 = atHour(s.t, 6), day1 = atHour(s.t, 19);
    a.cover += Math.max(0, Math.min(end, day1) - Math.max(s.t, day0));
    for (const l of loads) {
      if (!l.isOn(s.kw)) continue;
      const runs = a.runs[l.key];
      const last = runs[runs.length - 1];
      const lastEnd = last ? last[last.length - 1] : -Infinity;
      if (last && s.t <= lastEnd) last[last.length - 1] = Math.max(lastEnd, end); // leitura seguida
      else if (last && s.t - lastEnd <= mergeGapMs) last.push(s.t, end); // parada curta: mesma corrida, soma só o tempo ligado
      else runs.push([s.t, end]);
    }
  }

  return Array.from(days.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([date, a]) => {
    const out: Record<string, LoadDay> = {};
    for (const l of loads) {
      const runMs = (r: number[]) => { let m = 0; for (let k = 0; k < r.length; k += 2) m += r[k + 1] - r[k]; return m; };
      const runs = a.runs[l.key].filter((r) => runMs(r) >= (l.minRunMin ?? 0) * 60_000);
      const ms = runs.reduce((sum, r) => sum + runMs(r), 0);
      out[l.key] = {
        hours: round(ms / HOUR),
        starts: runs.length,
        firstOn: runs.length ? runs[0][0] : null,
        lastOff: runs.length ? runs[runs.length - 1][runs[runs.length - 1].length - 1] : null,
      };
    }
    const daytimeCoverageH = round(a.cover / HOUR, 1);
    return {
      date, source, daytimeCoverageH,
      partial: daytimeCoverageH < MIN_DAYTIME_H,
      minSoc: a.minSoc == null ? null : Math.round(a.minSoc),
      batteryOffH: source === "direct" ? round(a.off / HOUR, 1) : null,
      loads: out,
    };
  });
}

/** Junta as duas fontes: em cada dia fica a direta se ela cobre o dia; senão a que cobre mais. */
export function pickDays(direct: DaySummary[], cloud: DaySummary[]): DaySummary[] {
  const byDate = new Map<string, DaySummary>();
  for (const d of cloud) byDate.set(d.date, d);
  for (const d of direct) {
    const c = byDate.get(d.date);
    if (!c || !d.partial || d.daytimeCoverageH >= c.daytimeCoverageH) byDate.set(d.date, d);
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export type MonthSummary = {
  month: string; // AAAA-MM
  validDays: number;
  partialDays: number;
  batteryOffDays: number;
  loads: Record<string, { avgH: number | null; medianH: number | null; daysOn: number; avgOnDaysH: number | null; startsPerDay: number | null }>;
};

export function summarizeMonths(days: DaySummary[], loads: LoadDef[]): MonthSummary[] {
  const months = new Map<string, DaySummary[]>();
  for (const d of days) {
    const m = d.date.slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), d]);
  }
  const avg = (v: number[]) => (v.length ? round(v.reduce((s, x) => s + x, 0) / v.length, 1) : null);
  const median = (v: number[]) => {
    if (!v.length) return null;
    const s = [...v].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2, 1);
  };
  return Array.from(months.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([month, list]) => {
    const valid = list.filter((d) => !d.partial);
    const out: MonthSummary["loads"] = {};
    for (const l of loads) {
      const hours = valid.map((d) => d.loads[l.key]?.hours ?? 0);
      const on = valid.filter((d) => (d.loads[l.key]?.hours ?? 0) >= 0.25);
      out[l.key] = {
        avgH: avg(hours),
        medianH: median(hours),
        daysOn: on.length,
        avgOnDaysH: avg(on.map((d) => d.loads[l.key].hours)),
        startsPerDay: avg(valid.map((d) => d.loads[l.key]?.starts ?? 0)),
      };
    }
    return {
      month,
      validDays: valid.length,
      partialDays: list.length - valid.length,
      batteryOffDays: list.filter((d) => (d.batteryOffH ?? 0) >= 0.5).length,
      loads: out,
    };
  });
}

type Result = {
  rule: string;
  loads: Array<{ key: string; label: string }>;
  days: DaySummary[];
  months: MonthSummary[];
  generatedAt: number;
};

const cache = new Map<string, { at: number; value: Result }>();
const CACHE_MS = 5 * 60_000;

/** Horas por dia dos últimos `days` dias (consulta só de leitura; resultado guardado por 5 min). */
export async function getPumpHours(siteId: number, slug: string, days: number): Promise<Result | null> {
  const def = PUMP_LOADS[slug];
  if (!def) return null;
  const key = `${siteId}:${days}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const db = await getDb();
  if (!db) return null;
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));

  const directRows = await db
    .select({ at: smartloggerLive.createdAt, ok: smartloggerLive.ok, kw: smartloggerLive.loadKw, soc: smartloggerLive.soc, pcs: smartloggerLive.pcsRunning })
    .from(smartloggerLive)
    .where(and(eq(smartloggerLive.siteId, siteId), gte(smartloggerLive.createdAt, from)))
    .orderBy(asc(smartloggerLive.createdAt));
  // ok=false = a leitura falhou (link caído): sem dado. ok=true com o conversor da bateria parado
  // (pcsRunning=0) = a bateria desligou; foi assim em 02/12 18:19, depois de chegar a 9 %. Quando a
  // planta apaga de vez, o link também cai e o resto da noite fica "sem dado", não "desligada".
  const direct: Sample[] = directRows.map((r) => ({
    t: new Date(r.at).getTime(),
    kw: r.ok && r.kw != null ? Math.max(0, Number(r.kw)) : null,
    soc: r.ok && r.soc != null ? Number(r.soc) : null,
    batteryOff: r.ok && r.pcs === 0,
  }));

  const cloudRows = await db
    .select({ at: bessReadings.createdAt, kw: bessReadings.loadPower, soc: bessReadings.soc })
    .from(bessReadings)
    .where(and(eq(bessReadings.siteId, siteId), eq(bessReadings.valid, true), gte(bessReadings.createdAt, from)))
    .orderBy(asc(bessReadings.createdAt));
  const cloud: Sample[] = cloudRows.map((r) => ({
    t: new Date(r.at).getTime(),
    kw: r.kw == null ? null : Math.max(0, Number(r.kw)),
    soc: r.soc == null ? null : Number(r.soc),
  }));

  const picked = pickDays(
    summarizeDays(direct, 2 * 60_000, def.loads, "direct", Date.now(), 3 * 60_000),
    summarizeDays(cloud, 20 * 60_000, def.loads, "cloud"),
  );
  const value: Result = {
    rule: def.rule,
    loads: def.loads.map(({ key, label }) => ({ key, label })),
    days: picked,
    months: summarizeMonths(picked, def.loads),
    generatedAt: Date.now(),
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}
