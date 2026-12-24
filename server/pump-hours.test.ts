import { describe, expect, it } from "vitest";
import { PUMP_LOADS, pickDays, summarizeDays, summarizeMonths, type Sample } from "./pump-hours";

const MIN = 60_000;
const at = (h: number, m = 0, day = 2) => new Date(2026, 11, day, h, m).getTime(); // dez/2026, hora local
const barragem = PUMP_LOADS.barragem.loads;
const piscinao = PUMP_LOADS.piscinao.loads;

/** Uma leitura a cada `step` min, de h0 a h1, com o consumo dado por fn(hora decimal). */
function series(h0: number, h1: number, step: number, fn: (h: number) => number | null, day = 2): Sample[] {
  const out: Sample[] = [];
  for (let t = at(h0, 0, day); t < at(h1, 0, day); t += step * MIN) {
    const h = new Date(t).getHours() + new Date(t).getMinutes() / 60;
    out.push({ t, kw: fn(h), soc: 80 });
  }
  return out;
}

describe("summarizeDays", () => {
  it("conta as horas acima de 30 kW na Barragem, com uma partida", () => {
    const s = series(0, 24, 0.5, (h) => (h >= 7 && h < 18 ? 53 : 5));
    const [d] = summarizeDays(s, 2 * MIN, barragem, "direct", at(23, 59, 3), 3 * MIN);
    expect(d.loads.bombas.hours).toBeCloseTo(11, 1);
    expect(d.loads.bombas.starts).toBe(1);
    expect(d.partial).toBe(false);
    expect(new Date(d.loads.bombas.firstOn!).getHours()).toBe(7);
  });

  it("parada curta na nuvem não vira partida, mas não soma o tempo parado", () => {
    const s = series(6, 19, 4, (h) => (h >= 8 && h < 16 && !(h >= 12 && h < 12.1) ? 50 : 5));
    const [d] = summarizeDays(s, 20 * MIN, barragem, "cloud", at(23, 0, 3));
    expect(d.loads.bombas.starts).toBe(1);
    expect(d.loads.bombas.hours).toBeLessThan(8);
    expect(d.loads.bombas.hours).toBeGreaterThan(7.7);
  });

  it("parada longa vira nova partida (liga-desliga de dia nublado)", () => {
    const s = series(6, 19, 1, (h) => ((h >= 9 && h < 10) || (h >= 11 && h < 12) || (h >= 13 && h < 14) ? 50 : 5));
    const [d] = summarizeDays(s, 2 * MIN, barragem, "direct", at(23, 0, 3), 3 * MIN);
    expect(d.loads.bombas.starts).toBe(3);
    expect(d.loads.bombas.hours).toBeCloseTo(3, 1);
  });

  it("lacuna maior que o teto não conta como bomba ligada e deixa o dia parcial", () => {
    const s = [...series(6, 9, 0.5, () => 50), ...series(15, 19, 0.5, () => 50)];
    const [d] = summarizeDays(s, 2 * MIN, barragem, "direct", at(23, 0, 3), 3 * MIN);
    expect(d.loads.bombas.hours).toBeCloseTo(7, 1);
    expect(d.partial).toBe(true);
  });

  it("Piscinão separa bomba de 100 CV e poços; com a bomba ligada (até 101 kW) os poços não contam", () => {
    const s = series(0, 24, 1, (h) => (h >= 8 && h < 10 ? 75 : h >= 10 && h < 12 ? 95 : h >= 12 && h < 20 ? 20 : 4));
    const [d] = summarizeDays(s, 2 * MIN, piscinao, "direct", at(23, 59, 3), 3 * MIN);
    expect(d.loads.bomba100.hours).toBeCloseTo(4, 1);
    expect(d.loads.pocos.hours).toBeCloseTo(8, 1);
  });

  it("bateria fora: horas com SmartLogger respondendo e sem SOC", () => {
    const s: Sample[] = series(0, 24, 1, () => 0).map((x) => {
      const h = new Date(x.t).getHours();
      return h >= 19 ? { ...x, soc: null, batteryOff: true } : x;
    });
    const [d] = summarizeDays(s, 2 * MIN, barragem, "direct", at(23, 59, 3), 3 * MIN);
    expect(d.batteryOffH).toBeCloseTo(5, 1);
  });

  it("não atravessa a meia-noite", () => {
    const s = series(22, 24, 1, () => 50).concat(series(0, 2, 1, () => 50, 3));
    const days = summarizeDays(s, 2 * MIN, barragem, "direct", at(23, 0, 4), 3 * MIN);
    expect(days.map((d) => d.date)).toEqual(["2026-12-02", "2026-12-03"]);
    expect(days[0].loads.bombas.hours).toBeCloseTo(2, 1);
    expect(days[1].loads.bombas.hours).toBeCloseTo(2, 1);
  });
});

describe("pickDays e summarizeMonths", () => {
  it("prefere a leitura direta quando ela cobre o dia", () => {
    const direct = summarizeDays(series(0, 24, 0.5, () => 50), 2 * MIN, barragem, "direct", at(23, 59, 3), 3 * MIN);
    const cloud = summarizeDays(series(0, 24, 4, () => 5), 20 * MIN, barragem, "cloud", at(23, 59, 3));
    const [d] = pickDays(direct, cloud);
    expect(d.source).toBe("direct");
  });

  it("média do mês só com dias completos; mediana e dias com bomba", () => {
    const days = [10, 11, 0].flatMap((h, i) =>
      summarizeDays(series(0, 24, 1, (x) => (x >= 7 && x < 7 + h ? 50 : 5), i + 1), 2 * MIN, barragem, "direct", at(23, 59, 9), 3 * MIN));
    const [m] = summarizeMonths(days, barragem);
    expect(m.month).toBe("2026-12");
    expect(m.validDays).toBe(3);
    expect(m.loads.bombas.avgH).toBeCloseTo(7, 1);
    expect(m.loads.bombas.medianH).toBeCloseTo(10, 1);
    expect(m.loads.bombas.daysOn).toBe(2);
    expect(m.loads.bombas.avgOnDaysH).toBeCloseTo(10.5, 1);
  });
});
