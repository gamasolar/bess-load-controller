import { describe, it, expect, vi, beforeEach } from "vitest";

// applyDecision sem automação no painel (24/12/2026): TURN_ON/TURN_OFF só viram texto em
// lastDecision. Nada de linha em bess_actions, nada de loadStatus/cooldown.
const calls: Array<{ op: string; values: Record<string, unknown> }> = [];
const fakeDb = {
  update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { calls.push({ op: "update", values }); } }) }),
  insert: () => ({ values: async (values: Record<string, unknown>) => { calls.push({ op: "insert", values }); } }),
};
vi.mock("./db", () => ({ getDb: async () => fakeDb }));

const { applyDecision } = await import("./control-engine");

const runtime = { site: { id: 2, slug: "barragem" }, config: { cooldownAcao: 5 } } as unknown as Parameters<typeof applyDecision>[0];

describe("applyDecision sem automação no painel", () => {
  beforeEach(() => { calls.length = 0; });

  it("TURN_OFF não grava ação nem mexe no estado da carga", async () => {
    const r = await applyDecision(runtime, { kind: "TURN_OFF", reason: "AUTO desliga: SOC 25.0% <= socMinDesliga 25%" }, "AUTO");
    expect(r.success).toBe(false);
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0].values)).toEqual(["lastDecision"]);
    expect(String(calls[0].values.lastDecision)).toMatch(/^TURN_OFF não enviado: o painel não comanda a carga/);
  });

  it("TURN_ON também não", async () => {
    const r = await applyDecision(runtime, { kind: "TURN_ON", reason: "AUTO religa" }, "AUTO");
    expect(r.success).toBe(false);
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(0);
    expect(Object.keys(calls[0].values)).toEqual(["lastDecision"]);
  });

  it("NONE só anota o motivo", async () => {
    const r = await applyDecision(runtime, { kind: "NONE", reason: "Nenhuma condição satisfeita" }, "AUTO");
    expect(r.success).toBe(true);
    expect(calls).toEqual([{ op: "update", values: { lastDecision: "Nenhuma condição satisfeita" } }]);
  });
});
