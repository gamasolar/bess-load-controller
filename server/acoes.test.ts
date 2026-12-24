// Testa client/src/lib/acoes.ts (a configuração do vitest só procura testes em server/ e pages/e).
import { describe, expect, it } from "vitest";
import { agruparTentativas, semEfeito, textoTentativa } from "../client/src/lib/acoes";

// Registro real da Barragem em 19/12/2026 (id 6432 e 6433).
const tentativa = (iso: string) => ({ timestamp: iso, action: "TURN_OFF", source: "AUTO", pumpStateBefore: "ON", pumpStateAfter: "ON",
  metadata: { mqttTopic: "bess_sonoff", mqttMessage: "Timeout: a automação não confirmou o comando OFF em 10s. O dispositivo pode estar offline." } });

describe("ações do painel", () => {
  it("comando sem resposta e sem mudança é tentativa sem efeito", () => {
    expect(semEfeito(tentativa("2026-12-19T09:33:15Z"))).toBe(true);
    expect(semEfeito({ timestamp: "2026-12-19T09:33:15Z", action: "TURN_OFF", source: "AUTO", pumpStateBefore: "ON", pumpStateAfter: "OFF", metadata: {} })).toBe(false);
    expect(semEfeito({ timestamp: "2026-12-05T12:48:00Z", action: "MODE_CHANGE", source: "MANUAL" })).toBe(false);
  });
  it("tentativas seguidas viram uma linha com a contagem e o período", () => {
    const g = agruparTentativas([tentativa("2026-12-19T09:39:35Z"), tentativa("2026-12-19T09:36:25Z"), tentativa("2026-12-19T09:33:15Z"),
      { timestamp: "2026-12-05T12:48:00Z", action: "MODE_CHANGE", source: "MANUAL" }]);
    expect(g).toHaveLength(2);
    expect(g[0].tentativas).toBe(3);
    const t = textoTentativa(g[0], "a bomba")!;
    expect(t.what).toBe("Tentou desligar a bomba 3 vezes, sem efeito");
    expect(t.note).toContain("das ");
    expect(textoTentativa(g[1], "a bomba")).toBeNull();
  });
});
