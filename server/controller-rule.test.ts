import { describe, expect, it } from "vitest";
import { parseControllerActions, parseControllerRule, parseRuleHosts } from "./controller-rule";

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

describe("parseControllerActions", () => {
  it("converte as manobras do registro da guarda (hora local da usina)", () => {
    const r = parseControllerActions({ desde: "2026-12-08 00:00:00", truncado: false, eventos: [
      { hora: "2026-12-09 08:51:00", carga: "bombas", acao: "LIGA", soc: 85, motivo: "SOC 85.0% >= 85% e janela", modo: "auto" },
      { hora: "2026-12-09 18:30:10", carga: "pocos", acao: "DESLIGA", soc: null, motivo: "fora da janela", modo: null },
    ] });
    expect(r.actions[0]).toEqual({ at: Date.parse("2026-12-09T11:51:00Z"), load: "pumps", action: "ON", soc: 85, reason: "SOC 85.0% >= 85% e janela", mode: "auto" });
    expect(r.actions[1].load).toBe("wells");
    expect(r.actions[1].action).toBe("OFF");
  });
  it("recusa ação desconhecida", () => {
    expect(() => parseControllerActions({ desde: "x", truncado: false, eventos: [{ hora: "x", carga: "bombas", acao: "ARMA", soc: 1, motivo: "", modo: null }] })).toThrow();
  });
});

describe("parseControllerRule — planta sem bombas na guarda", () => {
  it("Piscinão: bombas null vira pumps null; poços com a regra real", () => {
    const r = parseControllerRule({
      guarda: { ativa: true, sha16: "e43d6340909500cb", desde: 1797514713, regra_pendente: false },
      bombas: null,
      pocos: { liga: 60, desliga: 35, ini: "00:00", fim: "24:00", min_entre_min: 30, max_partidas: 3, desliga_manual: 30 },
      agora: { hora: "2026-12-24 00:43:50", soc: 92.5, bombas: null, pocos: "ON", manual: false, idade_s: 23 },
    });
    expect(r.pumps).toBeNull();
    expect(r.wells).toMatchObject({ on: 60, off: 35, from: "00:00", to: "24:00" });
    expect(r.state.wells).toBe("ON");
    expect(r.state.pumps).toBeNull();
  });
});
