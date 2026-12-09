import { describe, expect, it } from "vitest";
import { parseControllerRule, parseRuleHosts } from "./controller-rule";

const exemplo = {
  guarda: { ativa: true, sha16: "f5b0e7595f3fd483", desde: 1796800000, regra_pendente: false },
  bombas: { liga: 85, desliga: 40, ini: "07:00", fim: "18:30", min_entre_min: 30 },
  pocos: { liga: 60, desliga: 50, ini: "07:00", fim: "18:30", min_entre_min: 30, max_partidas: 3, desliga_manual: 30 },
  agora: { hora: "2026-12-09 10:30:00", soc: 94, bombas: "ON", pocos: "ON", manual: false, idade_s: 12 },
};

describe("parseControllerRule", () => {
  it("traduz a resposta do Pi", () => {
    const r = parseControllerRule(exemplo);
    expect(r.pumps).toEqual({ on: 85, off: 40, from: "07:00", to: "18:30", minGapMin: 30 });
    expect(r.wells?.offManual).toBe(30);
    expect(r.mode).toBe("auto");
    expect(r.state).toEqual({
      pumps: "ON", wells: "ON", soc: 94, cycleAgeS: 12,
      pumpsLastChangeAt: null, wellsLastChangeAt: null, wellsStartsToday: null,
    });
  });
  it("lê a memória da guarda (última manobra e partidas)", () => {
    const r = parseControllerRule({ ...exemplo, memoria: { bombas_ultima_s: 1796820000, pocos_ultima_s: null, pocos_partidas_hoje: 2 } });
    expect(r.state.pumpsLastChangeAt).toBe(1796820000000);
    expect(r.state.wellsLastChangeAt).toBeNull();
    expect(r.state.wellsStartsToday).toBe(2);
  });
  it("memória com erro não vira zero partidas", () => {
    expect(parseControllerRule({ ...exemplo, memoria: { erro: "permissão" } }).state.wellsStartsToday).toBeNull();
  });
  it("modo desconhecido quando o CSV da guarda não pôde ser lido", () => {
    expect(parseControllerRule({ ...exemplo, agora: { erro: "sem arquivo" } }).mode).toBeNull();
  });
  it("sem poços", () => {
    expect(parseControllerRule({ ...exemplo, pocos: null }).wells).toBeNull();
  });
  it("recusa resposta sem os limites das bombas", () => {
    expect(() => parseControllerRule({ ...exemplo, bombas: undefined })).toThrow();
  });
});

describe("parseRuleHosts", () => {
  it("monta a URL por planta", () => {
    expect(parseRuleHosts("barragem=192.168.88.248:8091, x")).toEqual([{ slug: "barragem", url: "http://192.168.88.248:8091/regra.json" }]);
    expect(parseRuleHosts(undefined)).toEqual([]);
  });
});
