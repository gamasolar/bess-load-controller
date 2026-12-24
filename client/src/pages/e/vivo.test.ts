import { describe, expect, it } from "vitest";
import { idadeAgora } from "../../lib/vivo";

describe("idade das leituras ao vivo", () => {
  const CHEGOU = 1_000_000; // relógio do navegador quando a resposta chegou

  it("logo que chega, vale a idade que o servidor mediu", () => {
    expect(idadeAgora(8_000, CHEGOU, CHEGOU)).toBe(8_000);
  });

  it("continua envelhecendo sem resposta nova (navegador sem conexão)", () => {
    // Leitura de 8 s recebida há 3 min: 188 s, bem além dos 30 s em que ainda conta como ao vivo.
    const idade = idadeAgora(8_000, CHEGOU, CHEGOU + 180_000);
    expect(idade).toBe(188_000);
    expect(idade < 30_000).toBe(false);
  });

  it("relógio da tela atrás do recebimento não rejuvenesce a leitura", () => {
    expect(idadeAgora(8_000, CHEGOU, CHEGOU - 4_000)).toBe(8_000);
  });
});
