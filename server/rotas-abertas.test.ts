import { describe, it, expect } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

// Rotas que mudam o banco, chamam a FusionSolar ou mandam notificação: só admin (24/12/2026).
// O middleware recusa antes de tocar no banco, então o teste roda sem MySQL.
function ctx(user: TrpcContext["user"]): TrpcContext {
  return { user, req: { protocol: "https", headers: {} } as TrpcContext["req"], res: { clearCookie: () => {} } as TrpcContext["res"] };
}
const comum = { id: 99, role: "user", openId: "comum@exemplo", email: "comum@exemplo", name: "Comum" } as TrpcContext["user"];

type Chamada = [string, (c: ReturnType<typeof appRouter.createCaller>) => Promise<unknown>];
const SO_ADMIN: Chamada[] = [
  ["fusionsolarStatus", (c) => c.bess.fusionsolarStatus()],
  ["fusionsolarDiscover", (c) => c.bess.fusionsolarDiscover()],
  ["fusionsolarFetch", (c) => c.bess.fusionsolarFetch({ slug: "barragem" })],
  ["fusionsolarAlarms", (c) => c.bess.fusionsolarAlarms({ slug: "barragem" })],
  ["configureSite", (c) => c.bess.configureSite({ slug: "barragem", fusionsolarPlantCode: "X" })],
  ["updateSoc", (c) => c.bess.updateSoc({ slug: "barragem", soc: 50 })],
  ["integrationStatus", (c) => c.bess.integrationStatus()],
  ["generateReport", (c) => c.bess.generateReport({ slug: "barragem", reportType: "daily" })],
  ["generateAllReports", (c) => c.bess.generateAllReports({ reportType: "daily" })],
  ["schedulerSettings", (c) => c.bess.schedulerSettings()],
  ["updateSchedulerSettings", (c) => c.bess.updateSchedulerSettings({ enabled: false })],
];

describe("rotas que mexem no sistema exigem admin", () => {
  for (const [nome, chamar] of SO_ADMIN) {
    it(`${nome}: sem login é recusada`, async () => {
      await expect(chamar(appRouter.createCaller(ctx(null)))).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    it(`${nome}: usuário comum é recusado`, async () => {
      await expect(chamar(appRouter.createCaller(ctx(comum)))).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }

  it("simulateTick não existe mais", () => {
    expect((appRouter._def.procedures as Record<string, unknown>)["bess.simulateTick"]).toBeUndefined();
  });
});
