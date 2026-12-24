import { describe, expect, it } from "vitest";
import { enderecoAtual, INICIO, PLANTA } from "./rotas";

describe("front E: endereços", () => {
  it("a entrada do sistema abre a Barragem", () => {
    expect(INICIO).toBe("/planta/barragem");
    expect(enderecoAtual("/")).toBe("/planta/barragem");
  });

  it("endereços dos fronts anteriores levam à tela equivalente", () => {
    expect(enderecoAtual("/tablet")).toBe("/planta/barragem");
    expect(enderecoAtual("/scada")).toBe("/planta/barragem");
    expect(enderecoAtual("/scada/piscinao")).toBe("/planta/piscinao");
    expect(enderecoAtual("/planta/barragem/sinotico")).toBe("/planta/barragem");
    expect(enderecoAtual("/planta/piscinao/sinotico/")).toBe("/planta/piscinao");
    expect(enderecoAtual("/planta/piscinao/sinotico/controle")).toBe("/planta/piscinao/regras");
    expect(enderecoAtual("/planta/barragem/sinotico/historico")).toBe("/planta/barragem/historico");
    expect(enderecoAtual("/planta/barragem/sinotico/medicoes")).toBe("/planta/barragem/medicoes");
    expect(enderecoAtual("/planta/barragem/sinotico/equipamentos")).toBe("/planta/barragem/equipamentos");
  });

  it("não mexe nos endereços atuais nem redireciona em laço", () => {
    for (const atual of ["/planta/barragem", "/planta/piscinao/esquema", "/planta/barragem/regras", "/cameras", "/cameras/1", "/configuracoes", "/login", "/convite/abc"]) {
      expect(enderecoAtual(atual), atual).toBeNull();
    }
    // O destino de todo redirecionamento é uma tela da planta, que não redireciona de novo.
    for (const antigo of ["/", "/tablet", "/scada/barragem", "/planta/piscinao/sinotico/controle"]) {
      const destino = enderecoAtual(antigo)!;
      expect(PLANTA.test(destino), destino).toBe(true);
      expect(enderecoAtual(destino), destino).toBeNull();
    }
  });

  it("reconhece as telas da planta e só as duas plantas", () => {
    expect("/planta/barragem".match(PLANTA)?.slice(1, 3)).toEqual(["barragem", undefined]);
    expect("/planta/piscinao/esquema".match(PLANTA)?.slice(1, 3)).toEqual(["piscinao", "esquema"]);
    expect("/planta/piscinao/regras/".match(PLANTA)?.[2]).toBe("regras");
    expect(PLANTA.test("/planta/outra")).toBe(false);
    expect(PLANTA.test("/planta/barragem/controle")).toBe(false);
  });
});
