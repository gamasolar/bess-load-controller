import { describe, expect, it } from "vitest";
import { parseControllerRelay, parseRelayHosts, relayAsLive } from "./controller-relay";

// Respostas reais do /rele.json em 24/12/2026 00:33 (Piscinão e Barragem).
const PISCINAO = { hora: "2026-12-24 00:33:20", idade_s: 25, ok: true, reles: [true, false], entradas: [true, false], cargas: { pocos: { canal: 0, estado: "ON" } } };
const BARRAGEM = { hora: "2026-12-24 00:33:19", idade_s: 29, ok: true, reles: [false, false], entradas: [false, false], cargas: { bombas: { canal: 0, estado: "OFF" }, pocos: { canal: 1, estado: "OFF" } } };

describe("parseControllerRelay", () => {
  it("Piscinão: carga principal são os poços no relé 1", () => {
    const r = parseControllerRelay(PISCINAO);
    expect(r).toEqual({ ok: true, relays: [true, false], inputs: [true, false], channel: 0, cycleAgeMs: 25_000 });
  });
  it("Barragem: carga principal são as bombas", () => {
    expect(parseControllerRelay(BARRAGEM).channel).toBe(0);
  });
  it("guarda sem leitura do relé (?): não ok", () => {
    const r = parseControllerRelay({ ...PISCINAO, ok: false, reles: null, entradas: null });
    expect(r.ok).toBe(false);
    expect(r.relays).toEqual([]);
  });
  it("resposta fora do formato lança erro", () => {
    expect(() => parseControllerRelay({ erro: "sem arquivo" })).toThrow();
  });
});

describe("relayAsLive", () => {
  const readAt = new Date("2026-12-24T03:33:45Z");
  it("contator e relé do canal da carga; idade = ciclo + tempo desde a resposta", () => {
    const v = relayAsLive({ slug: "piscinao", ok: true, err: null, relay: parseControllerRelay(PISCINAO), readAt }, readAt.getTime() + 10_000);
    expect(v.ok).toBe(true);
    expect(v.source).toBe("controlador");
    expect(v.pumpRelayClosed).toBe(true);
    expect(v.contactorConfirmed).toBe(true);
    expect(v.ageMs).toBe(35_000);
    expect(v.readAt?.getTime()).toBe(readAt.getTime() - 25_000);
  });
  it("relé fechado com contator aberto chega como está (a tela mostra a divergência)", () => {
    const v = relayAsLive({ slug: "piscinao", ok: true, err: null, relay: parseControllerRelay({ ...PISCINAO, entradas: [false, false] }), readAt }, readAt.getTime());
    expect(v.pumpRelayClosed).toBe(true);
    expect(v.contactorConfirmed).toBe(false);
  });
  it("Pi fora: mantém a última leitura, mas não ok", () => {
    const v = relayAsLive({ slug: "piscinao", ok: false, err: "timeout", relay: parseControllerRelay(PISCINAO), readAt }, readAt.getTime() + 120_000);
    expect(v.ok).toBe(false);
    expect(v.err).toBe("timeout");
    expect(v.contactorConfirmed).toBeNull();
    expect(v.ageMs).toBe(145_000);
  });
  it("guarda sem leitura do relé: não ok, sem afirmar contator", () => {
    const v = relayAsLive({ slug: "piscinao", ok: true, err: null, relay: parseControllerRelay({ ...PISCINAO, ok: false, reles: null, entradas: null }), readAt }, readAt.getTime());
    expect(v.ok).toBe(false);
    expect(v.pumpRelayClosed).toBe(false);
    expect(v.contactorConfirmed).toBeNull();
  });
});

describe("parseRelayHosts", () => {
  it("lê slug=host:porta", () => {
    expect(parseRelayHosts("piscinao=192.168.89.253:8091")).toEqual([{ slug: "piscinao", url: "http://192.168.89.253:8091/rele.json" }]);
    expect(parseRelayHosts(undefined)).toEqual([]);
  });
});
