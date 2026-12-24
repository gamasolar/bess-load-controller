import { describe, expect, it } from "vitest";
import { ALARM_POCOS_SEM_CONSUMO, createPocosSweep, pocosSites, stepPocos, type PocosReading } from "./pocos-alarm";

const MIN = 60_000;
const T0 = new Date("2026-12-23T10:00:20Z").getTime(); // 07:00:20 em Brasília

describe("aviso de poços com o contator fechado e sem consumo", () => {
  it("só vale para a planta com a régua dos poços pelo consumo", () => {
    expect(pocosSites()).toEqual(["piscinao"]);
    expect(stepPocos("barragem", null, { contactorClosed: true, loadKw: 0.3 }, T0)).toEqual({ since: null, open: false, close: false });
  });

  it("23/12: contator fechado e 3,8 kW por 30 min abre; antes disso só conta", () => {
    const r = { contactorClosed: true, loadKw: 3.8 };
    const a = stepPocos("piscinao", null, r, T0);
    expect(a).toEqual({ since: T0, open: false, close: false });
    expect(stepPocos("piscinao", a.since, r, T0 + 29 * MIN).open).toBe(false);
    expect(stepPocos("piscinao", a.since, r, T0 + 30 * MIN).open).toBe(true);
  });

  it("poços rodando (14 kW) ou contator aberto fecham e zeram", () => {
    expect(stepPocos("piscinao", T0, { contactorClosed: true, loadKw: 14 }, T0 + 40 * MIN)).toEqual({ since: null, open: false, close: true });
    expect(stepPocos("piscinao", T0, { contactorClosed: false, loadKw: 0.3 }, T0 + 40 * MIN)).toEqual({ since: null, open: false, close: true });
  });

  it("com a bomba de 100 CV ligada não dá para separar: não abre, não fecha, não zera", () => {
    expect(stepPocos("piscinao", T0, { contactorClosed: true, loadKw: 81 }, T0 + 90 * MIN)).toEqual({ since: T0, open: false, close: false });
  });

  it("sem leitura do contator ou do consumo não afirma nada", () => {
    expect(stepPocos("piscinao", T0, { contactorClosed: null, loadKw: 0.3 }, T0 + 90 * MIN)).toEqual({ since: T0, open: false, close: false });
    expect(stepPocos("piscinao", T0, { contactorClosed: true, loadKw: null }, T0 + 90 * MIN)).toEqual({ since: T0, open: false, close: false });
  });

  it("a varredura abre uma vez, avisa com a hora local e fecha quando os poços voltam", async () => {
    let now = T0;
    let r: PocosReading = { contactorClosed: true, loadKw: 3.8 };
    const abertos = new Set<string>();
    const msgs: string[] = [];
    const sweep = createPocosSweep({
      listSites: async () => [{ id: 1, slug: "barragem", name: "Barragem" }, { id: 2, slug: "piscinao", name: "Piscinão" }],
      reading: () => r,
      listOpen: async () => [...abertos],
      open: async () => { abertos.add(ALARM_POCOS_SEM_CONSUMO); },
      close: async () => { abertos.delete(ALARM_POCOS_SEM_CONSUMO); },
      event: async () => {},
      notify: async (_s, d) => { msgs.push(d); },
      now: () => now,
    });
    expect(await sweep()).toEqual({ opened: 0, closed: 0 });
    now += 30 * MIN;
    expect(await sweep()).toEqual({ opened: 1, closed: 0 });
    now += MIN;
    expect(await sweep()).toEqual({ opened: 0, closed: 0 });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("desde 07:00");
    expect(msgs[0]).toContain("3,8 kW");
    r = { contactorClosed: true, loadKw: 14.1 };
    expect(await sweep()).toEqual({ opened: 0, closed: 1 });
  });
});
