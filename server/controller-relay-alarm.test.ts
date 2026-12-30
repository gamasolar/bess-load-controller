import { describe, expect, it } from "vitest";
import type { ControllerRelayLive } from "./controller-relay";
import { createControllerRelaySweep, relayDescription, stepRelay, viewOf } from "./controller-relay-alarm";
import { ALARM_TYPE_RELE_OFFLINE } from "./waveshare-live";

const MIN = 60_000;
const T0 = new Date("2026-12-27T12:15:00Z").getTime(); // 09:15 em Brasília

/** Resposta do Pi lida em `readAt`, com o ciclo da guarda `cycleAgeS` segundos velho. */
function pi(readAt: number, opts: { piOk?: boolean; relayOk?: boolean; cycleAgeS?: number } = {}): ControllerRelayLive {
  const { piOk = true, relayOk = true, cycleAgeS = 10 } = opts;
  return {
    slug: "piscinao", ok: piOk, err: piOk ? null : "The operation was aborted due to timeout", readAt: new Date(readAt),
    relay: {
      ok: relayOk, relays: relayOk ? [true, false, false, false, false, false, false, false] : [],
      inputs: relayOk ? [true, false, false, false, false, false, false, false] : [],
      pumpsChannel: null, wellsChannel: 0, cycleAgeMs: cycleAgeS * 1000,
    },
  };
}

describe("o que a leitura do Pi diz do relé", () => {
  it("Pi respondeu há pouco e leu o relé: ok", () => {
    expect(viewOf(pi(T0 - 10_000), T0)).toBe("ok");
  });

  it("30/12: Pi responde com ok=false (não leu o relé): sem relé", () => {
    expect(viewOf(pi(T0 - 10_000, { relayOk: false }), T0)).toBe("sem_rele");
  });

  it("Pi responde mas o ciclo da guarda está parado: sem relé", () => {
    expect(viewOf(pi(T0 - 10_000, { cycleAgeS: 300 }), T0)).toBe("sem_rele");
  });

  it("Pi não responde, ou a última resposta é velha, ou nunca respondeu: sem controlador", () => {
    expect(viewOf(pi(T0 - 10_000, { piOk: false }), T0)).toBe("sem_controlador");
    expect(viewOf(pi(T0 - 5 * MIN), T0)).toBe("sem_controlador");
    expect(viewOf(null, T0)).toBe("sem_controlador");
  });
});

describe("regra de 30 min", () => {
  it("conta desde a primeira leitura ruim e abre aos 30 min; ok fecha e zera", () => {
    const a = stepRelay(null, "sem_rele", T0);
    expect(a).toEqual({ since: T0, open: false, close: false });
    expect(stepRelay(a.since, "sem_rele", T0 + 29 * MIN).open).toBe(false);
    expect(stepRelay(a.since, "sem_controlador", T0 + 30 * MIN).open).toBe(true);
    expect(stepRelay(a.since, "ok", T0 + 31 * MIN)).toEqual({ since: null, open: false, close: true });
  });

  it("o texto não cita marca de equipamento e diz a hora local", () => {
    for (const v of ["sem_rele", "sem_controlador"] as const) {
      const d = relayDescription("BESS (Piscinão)", v, T0);
      expect(d).toContain("09:15");
      expect(d).not.toMatch(/waveshare|sonoff|raspberry|tasmota/i);
    }
  });
});

describe("varredura", () => {
  function setup() {
    let now = T0;
    let live: ControllerRelayLive | null = pi(T0, { relayOk: false });
    const abertos = new Set<string>();
    const eventos: string[] = [];
    const msgs: string[] = [];
    let consultas = 0;
    const sweep = createControllerRelaySweep({
      listSites: async () => [{ id: 2, slug: "piscinao", name: "BESS (Piscinão)" }, { id: 1, slug: "barragem", name: "BESS (Barragem)" }],
      slugs: () => ["piscinao"],
      live: (slug) => (slug === "piscinao" ? live : null),
      listOpen: async () => { consultas++; return Array.from(abertos); },
      open: async () => { abertos.add(ALARM_TYPE_RELE_OFFLINE); },
      close: async () => { abertos.delete(ALARM_TYPE_RELE_OFFLINE); },
      event: async (_id, type) => { eventos.push(type); },
      notify: async (_n, d) => { msgs.push(d); },
      now: () => now,
    });
    return {
      sweep, abertos, eventos, msgs,
      consultas: () => consultas,
      at: (t: number, l: ControllerRelayLive | null) => { now = t; live = l; },
    };
  }

  it("27/12: relé some, abre uma vez aos 30 min, avisa e fecha quando volta", async () => {
    const s = setup();
    expect(await s.sweep()).toEqual({ opened: 0, closed: 0 });
    s.at(T0 + 15 * MIN, pi(T0 + 15 * MIN - 5_000, { relayOk: false }));
    expect(await s.sweep()).toEqual({ opened: 0, closed: 0 });
    s.at(T0 + 30 * MIN, pi(T0 + 30 * MIN - 5_000, { relayOk: false }));
    expect(await s.sweep()).toEqual({ opened: 1, closed: 0 });
    expect(s.msgs[0]).toContain("não consegue ler o relé desde 09:15");
    s.at(T0 + 31 * MIN, pi(T0 + 31 * MIN - 5_000, { relayOk: false }));
    expect(await s.sweep()).toEqual({ opened: 0, closed: 0 });
    expect(s.msgs).toHaveLength(1);
    s.at(T0 + 40 * MIN, pi(T0 + 40 * MIN - 5_000));
    expect(await s.sweep()).toEqual({ opened: 0, closed: 1 });
    expect(s.abertos.size).toBe(0);
    expect(s.eventos).toEqual([ALARM_TYPE_RELE_OFFLINE, "RELE_ONLINE"]);
  });

  it("piscada curta (menos de 30 min) não abre nada", async () => {
    const s = setup();
    await s.sweep();
    s.at(T0 + 10 * MIN, pi(T0 + 10 * MIN - 5_000));
    expect(await s.sweep()).toEqual({ opened: 0, closed: 0 });
    s.at(T0 + 35 * MIN, pi(T0 + 35 * MIN - 5_000, { relayOk: false }));
    expect(await s.sweep()).toEqual({ opened: 0, closed: 0 });
  });

  it("fecha alarme que ficou aberto de antes do reinício, e depois não consulta o banco a cada volta", async () => {
    const s = setup();
    s.abertos.add(ALARM_TYPE_RELE_OFFLINE);
    s.at(T0, pi(T0 - 5_000));
    expect(await s.sweep()).toEqual({ opened: 0, closed: 1 });
    const n = s.consultas();
    s.at(T0 + MIN, pi(T0 + MIN - 5_000));
    await s.sweep();
    expect(s.consultas()).toBe(n);
  });

  it("só olha as plantas da lista (a Barragem tem leitura direta e alarme próprio)", async () => {
    const s = setup();
    s.at(T0 + 60 * MIN, null);
    await s.sweep();
    s.at(T0 + 120 * MIN, null);
    expect(await s.sweep()).toEqual({ opened: 1, closed: 0 });
    expect(s.msgs[0]).toContain("Piscinão");
    expect(s.msgs[0]).toContain("não responde");
  });
});
