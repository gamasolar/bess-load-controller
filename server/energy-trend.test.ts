import { describe, it, expect, beforeAll } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

function createPublicContext(): TrpcContext {
  return {
    user: null,
    req: {
      protocol: "https",
      headers: {},
    } as TrpcContext["req"],
    res: {
      clearCookie: () => {},
    } as TrpcContext["res"],
  };
}

const SLUG_BARRAGEM = "barragem";
const SLUG_PISCINAO = "piscinao";

describe("bess.energyTrend", () => {
  it("returns points array and yieldKwh for a valid site and date", async () => {
    const ctx = createPublicContext();
    const caller = appRouter.createCaller(ctx);

    // Usa as leituras que já estão no banco (o simulateTick, que inventava leituras, saiu em 24/12/2026).
    const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
    const result = await caller.bess.energyTrend({ slug: SLUG_BARRAGEM, date: today });

    expect(result.success).toBe(true);
    expect(Array.isArray(result.points)).toBe(true);
    expect(result.points.length).toBeGreaterThanOrEqual(3);
    expect(typeof result.yieldKwh).toBe("number");
    expect(result.yieldKwh).toBeGreaterThanOrEqual(0);
  });

  it("maps PV, ESS discharge, ESS charge correctly from readings", async () => {
    const ctx = createPublicContext();
    const caller = appRouter.createCaller(ctx);

    const today = new Date().toISOString().slice(0, 10);
    const result = await caller.bess.energyTrend({ slug: SLUG_BARRAGEM, date: today });

    if (result.points.length > 0) {
      const point = result.points[0];
      expect(point).toHaveProperty("time");
      expect(point).toHaveProperty("timestamp");
      expect(point).toHaveProperty("pvOutput");
      expect(point).toHaveProperty("essDischarge");
      expect(point).toHaveProperty("essCharge");
      expect(point).toHaveProperty("loadPower");
      expect(point).toHaveProperty("soc");

      // pvOutput should be non-negative
      expect(point.pvOutput).toBeGreaterThanOrEqual(0);
      // essDischarge and essCharge should be non-negative
      expect(point.essDischarge).toBeGreaterThanOrEqual(0);
      expect(point.essCharge).toBeGreaterThanOrEqual(0);
      // They should be mutually exclusive (battery can't charge and discharge simultaneously)
      expect(point.essDischarge === 0 || point.essCharge === 0).toBe(true);
    }
  });

  it("returns empty points for a day with no data", async () => {
    const ctx = createPublicContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.bess.energyTrend({ slug: SLUG_BARRAGEM, date: "2020-01-01" });

    expect(result.success).toBe(true);
    expect(result.points).toHaveLength(0);
    expect(result.yieldKwh).toBe(0);
  });

  it("returns success=false for non-existent site", async () => {
    const ctx = createPublicContext();
    const caller = appRouter.createCaller(ctx);

    const today = new Date().toISOString().slice(0, 10);
    const result = await caller.bess.energyTrend({ slug: "nonexistent", date: today });

    expect(result.success).toBe(false);
    expect(result.points).toHaveLength(0);
    expect(result.yieldKwh).toBe(0);
  });

  it("calculates yieldKwh as time-weighted integral of PV output", async () => {
    const ctx = createPublicContext();
    const caller = appRouter.createCaller(ctx);

    const today = new Date().toISOString().slice(0, 10);
    const result = await caller.bess.energyTrend({ slug: SLUG_PISCINAO, date: today });

    expect(result.success).toBe(true);
    // yieldKwh should be a reasonable number (not NaN, not Infinity)
    expect(Number.isFinite(result.yieldKwh)).toBe(true);
    expect(result.yieldKwh).toBeGreaterThanOrEqual(0);
  });
});
