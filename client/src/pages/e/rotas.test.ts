import { describe, expect, it } from "vitest";
import { enderecoAtual, INICIO, lerPlanta, PLANTA } from "./rotas";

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
    for (const atual of ["/planta/barragem", "/planta/piscinao/esquema", "/planta/barragem/regras", "/planta/piscinao/cameras", "/planta/piscinao/cameras/1", "/cameras/1", "/configuracoes", "/login", "/convite/abc"]) {
      expect(enderecoAtual(atual), atual).toBeNull();
    }
    // O destino de todo redirecionamento é uma tela da planta, que não redireciona de novo.
    for (const antigo of ["/", "/tablet", "/scada/barragem", "/planta/piscinao/sinotico/controle", "/cameras"]) {
      const destino = enderecoAtual(antigo)!;
      expect(PLANTA.test(destino), destino).toBe(true);
      expect(enderecoAtual(destino), destino).toBeNull();
    }
  });

  it("reconhece as telas da planta e só as duas plantas", () => {
    expect(lerPlanta("/planta/barragem")).toEqual({ slug: "barragem", parte: undefined, camera: undefined });
    expect(lerPlanta("/planta/piscinao/esquema")).toEqual({ slug: "piscinao", parte: "esquema", camera: undefined });
    expect(lerPlanta("/planta/piscinao/regras/")?.parte).toBe("regras");
    expect(PLANTA.test("/planta/outra")).toBe(false);
    expect(PLANTA.test("/planta/barragem/controle")).toBe(false);
    expect(lerPlanta("/planta/barragem/cameras")).toEqual({ slug: "barragem", parte: "cameras", camera: undefined });
    expect(lerPlanta("/planta/piscinao/cameras/12")).toEqual({ slug: "piscinao", parte: "cameras", camera: "12" });
    expect(PLANTA.test("/planta/barragem/regras/3")).toBe(false);
    expect(PLANTA.test("/planta/barragem/cameras/abc")).toBe(false);
    expect(lerPlanta("/configuracoes")).toBeNull();
  });

  it("câmeras: o endereço antigo da lista leva às câmeras da primeira planta", () => {
    expect(enderecoAtual("/cameras")).toBe("/planta/barragem/cameras");
  });
});
