// Testa o texto de "próxima ação" da tela (client/src/lib/controller-next.ts) contra a regra da guarda v2.1.
import { describe, expect, it } from "vitest";
import { controllerNext, type NextRule } from "../client/src/lib/controller-next";

const at = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00-03:00`);
const base: NextRule = {
  running: true, mode: "auto",
  pumps: { on: 85, off: 40, from: "07:00", to: "18:30", minGapMin: 30 },
  wells: { on: 60, off: 50, from: "07:00", to: "18:30", minGapMin: 30, maxStarts: 3, offManual: 30 },
  state: { pumps: "OFF", wells: "OFF", soc: 70, pumpsLastChangeAt: null, wellsLastChangeAt: null, wellsStartsToday: 0 },
};
const rule = (st: Partial<NextRule["state"]>, extra: Partial<NextRule> = {}): NextRule => ({ ...base, ...extra, state: { ...base.state, ...st } });
// Barragem: 1 unidade, 1,75 kWh por ponto.
const run = (r: NextRule, hhmm: string, batteryKw: number | null = null) =>
  Object.fromEntries(controllerNext(r, { now: at(hhmm), batteryKw, kwhPerPct: 1.75 }).map((a) => [a.key, a.text]));

describe("controllerNext — bombas", () => {
  it("ligadas descarregando: hora prevista para chegar ao limite", () => {
    // 60 % → 40 % = 20 pontos × 1,75 = 35 kWh a 35 kW = 1 h.
    expect(run(rule({ pumps: "ON", soc: 60 }), "14:00", -35).pumps)
      .toBe("Ligadas. Param por volta de 15:00, quando a bateria chegar a 40% (estimativa no ritmo atual). Se não, às 18:30.");
  });
  it("ligadas: fim do horário vem antes do limite", () => {
    expect(run(rule({ pumps: "ON", soc: 90 }), "17:00", -10).pumps)
      .toBe("Ligadas. Param às 18:30, fim do horário; no ritmo atual a bateria não chega a 40% antes disso.");
  });
  it("ligadas carregando", () => {
    expect(run(rule({ pumps: "ON", soc: 90 }), "11:00", 20).pumps)
      .toBe("Ligadas. A bateria está carregando; param às 18:30, fim do horário, ou se ela cair a 40%.");
  });
  it("ligadas sem potência da bateria: não inventa horário", () => {
    expect(run(rule({ pumps: "ON", soc: 90 }), "11:00", null).pumps)
      .toBe("Ligadas. Param quando a bateria chegar a 40% ou às 18:30, o que vier primeiro.");
  });
  it("desligadas carregando: quanto falta e quando chega", () => {
    // 70 → 85 = 15 pontos × 1,75 = 26,25 kWh a 52,5 kW = 30 min.
    expect(run(rule({ soc: 70 }), "09:00", 52.5).pumps)
      .toBe("Desligadas. Ligam quando a bateria chegar a 85% (agora 70%, faltam 15 pontos). No ritmo atual, por volta de 09:30.");
  });
  it("desligadas descarregando: sem horário", () => {
    expect(run(rule({ soc: 70 }), "09:00", -5).pumps).toBe("Desligadas. Ligam quando a bateria chegar a 85% (agora 70%, faltam 15 pontos).");
  });
  it("antes do horário", () => {
    expect(run(rule({ soc: 95 }), "06:10").pumps).toBe("Desligadas. O horário abre às 07:00; ligam se a bateria estiver com 85% ou mais.");
  });
  it("depois do horário", () => {
    expect(run(rule({ soc: 95 }), "18:30").pumps).toContain("até amanhã: o horário terminou às 18:30");
  });
  it("aguardando o intervalo entre manobras", () => {
    expect(run(rule({ soc: 90, pumpsLastChangeAt: at("10:05").getTime() }), "10:20").pumps)
      .toBe("Desligadas. A bateria já permite; ligam às 10:35, quando completar 30 min da última manobra.");
  });
  it("tudo liberado: liga no próximo ciclo", () => {
    expect(run(rule({ soc: 90, pumpsLastChangeAt: at("09:00").getTime() }), "10:20").pumps).toContain("próximo ciclo");
  });
  it("85% exatos já liga (a guarda usa SOC < liga para esperar)", () => {
    expect(run(rule({ soc: 85 }), "10:00").pumps).toContain("próximo ciclo");
  });
});

describe("controllerNext — poços", () => {
  it("limite de partidas vence qualquer outra espera", () => {
    expect(run(rule({ soc: 55, wellsStartsToday: 3 }), "12:00").wells)
      .toBe("Desligados até amanhã: já foram 3 partidas hoje, o limite do controlador.");
  });
  it("partidas sem leitura não viram bloqueio", () => {
    expect(run(rule({ soc: 65, wellsStartsToday: null }), "12:00").wells).toContain("próximo ciclo");
  });
  it("bombas fora do automático: poços valem 24 h e param no limite do manual", () => {
    const r = run(rule({ wells: "ON", soc: 50 }, { mode: "manual" }), "22:00", -10);
    expect(r.pumps).toBe("Fora do automático: o controlador não liga as bombas. Elas só rodam se ligadas no quadro.");
    // 50 → 30 = 20 pontos × 1,75 = 35 kWh a 10 kW = 3,5 h.
    expect(r.wells).toBe("Ligados. Param por volta de 01:30, quando a bateria chegar a 30% (estimativa no ritmo atual).");
  });
});

describe("controllerNext — controlador", () => {
  it("guarda parada", () => {
    const out = controllerNext(rule({}, { running: false }), { now: at("10:00"), batteryKw: null, kwhPerPct: 1.75 });
    expect(out).toHaveLength(1);
    expect(out[0].text).toContain("está parado");
  });
  it("sem SOC no ciclo: avisa que ela mantém desligado", () => {
    expect(run(rule({ soc: null }), "10:00").pumps).toBe("Sem leitura da bateria no controlador: ele mantém as bombas desligadas.");
  });
  it("modo sem leitura", () => {
    expect(run(rule({}, { mode: null }), "10:00").pumps).toBe("Modo do controlador sem leitura.");
  });
});

describe("controllerNext — ligada no quadro", () => {
  const runP = (r: NextRule, hhmm: string, kw: number | null, panel: { pumps?: boolean; wells?: boolean }) =>
    Object.fromEntries(controllerNext(r, { now: at(hhmm), batteryKw: kw, kwhPerPct: 1.75, panel }).map((a) => [a.key, a]));
  it("bomba ligada no quadro à noite: avisa e prevê quando chega a 25%", () => {
    // 50 → 25 = 25 pontos × 1,75 = 43,75 kWh a 43,75 kW = 1 h.
    const r = runP(rule({ soc: 50 }, { pumps: { ...base.pumps, on: 36, off: 25, to: "19:00" } }), "21:00", -43.75, { pumps: true });
    expect(r.pumps.state).toBe("ON");
    expect(r.pumps.tone).toBe("warn");
    expect(r.pumps.text).toBe("Ligadas no quadro, fora do controlador: nada as desliga pela bateria. No ritmo atual a bateria chega a 25% por volta de 22:00.");
  });
  it("poços ligados no quadro", () => {
    expect(runP(rule({ soc: 50 }), "22:00", null, { wells: true }).wells.text).toBe("Ligados no quadro, fora do controlador: nada os desliga pela bateria. Bateria em 50%.");
  });
  it("vale mesmo com o programa do Pi parado", () => {
    const out = controllerNext(rule({ soc: 60 }, { running: false }), { now: at("22:00"), batteryKw: null, kwhPerPct: 1.75, panel: { pumps: true } });
    expect(out.map((a) => a.label)).toEqual(["Controlador", "Bombas"]);
  });
});

describe("controllerNext — Piscinão (guarda só com a rede dos poços)", () => {
  // Regra real do Pi do Piscinão em 24/12/2026: poços 60/35, 00:00–24:00, 30 min, até 3 partidas; manual 30.
  const pisc = (st: Partial<NextRule["state"]>, extra: Partial<NextRule> = {}): NextRule => ({
    running: true, mode: "auto", pumps: null,
    wells: { on: 60, off: 35, from: "00:00", to: "24:00", minGapMin: 30, maxStarts: 3, offManual: 30 },
    state: { pumps: null, wells: "ON", soc: 92, pumpsLastChangeAt: null, wellsLastChangeAt: null, wellsStartsToday: 1 },
    ...extra, ...{ state: { pumps: null, wells: "ON", soc: 92, pumpsLastChangeAt: null, wellsLastChangeAt: null, wellsStartsToday: 1, ...st } },
  });
  it("só a linha dos poços, sem inventar bombas", () => {
    const out = controllerNext(pisc({}), { now: at("02:00"), batteryKw: null, kwhPerPct: 3.5 });
    expect(out.map((a) => a.key)).toEqual(["wells"]);
    expect(out[0].text).toContain("35%");
  });
  it("poços ligados no quadro com o relé aberto: avisa com o piso dos poços, não o das bombas", () => {
    // 50% → 35% a 10 kW com 3,5 kWh por ponto: ~5 h, dentro do horizonte da estimativa.
    const out = controllerNext(pisc({ wells: "OFF", soc: 50 }), { now: at("10:00"), batteryKw: -10, kwhPerPct: 3.5, panel: { wells: true } });
    expect(out).toHaveLength(1);
    expect(out[0].panel).toBe(true);
    expect(out[0].text).toContain("35%");
  });
  it("programa do Pi parado: aviso único, sem linha de bombas", () => {
    const out = controllerNext(pisc({}, { running: false }), { now: at("10:00"), batteryKw: null, kwhPerPct: 3.5 });
    expect(out.map((a) => [a.key, a.label])).toEqual([["wells", "Controlador"]]);
  });
});

describe("controllerNext — Barragem: poços ligados no quadro usam o piso deles", () => {
  it("não o das bombas", () => {
    const out = controllerNext(rule({ soc: 70, wells: "OFF" }), { now: at("10:00"), batteryKw: -10, kwhPerPct: 1.75, panel: { wells: true } });
    const w = out.find((a) => a.key === "wells")!;
    expect(w.text).toContain("50%");
    expect(w.text).not.toContain("40%");
  });
});
