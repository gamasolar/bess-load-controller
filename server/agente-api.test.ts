import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CanalPi,
  COMANDO_LEITURA,
  type DepsAgente,
  type LeituraPi,
  type OrdemPi,
  amanhaAs6,
  aplicarOrdem,
  chaveConfere,
  darOrdem,
  listarSites,
  parseLeituraPi,
  parseLinhaGuarda,
  parseSitesPorContato,
  regraDoPi,
} from "./agente-api";

const SEP = "\n@@fim-da-parte@@\n";
const saidaBarragem = [
  "SOC_ARMA=36 SOC_PARA=25 HORA_INI=07:00 HORA_FIM=19:00 POCOS_LIGA=60 POCOS_PARA=50 POCOS_INI=07:00 POCOS_FIM=18:30 MODO_ARQ=/home/gama/bombas-manual",
  "active",
  "2026-12-23 12:00:00,72.0,ON/OFF,B:ARMA P:-,10,10,modo: automático | bombas: mantém | pocos: SOC 72.0% < 60%",
  "",
  "",
  "1",
  "",
].join(SEP);

describe("leitura do Pi", () => {
  it("traduz ambiente, linha do CSV e versão da guarda", () => {
    const l = parseLeituraPi(saidaBarragem);
    expect(l.ativa).toBe(true);
    expect(l.aceitaOrdens).toBe(true);
    expect(l.manual).toBe(false);
    expect(l.regra.bombas).toEqual({ liga: 36, desliga: 25, ini: "07:00", fim: "19:00" });
    expect(l.regra.pocos?.desliga).toBe(50);
    expect(l.linha).toMatchObject({ soc: 72, estados: { bombas: "ON", pocos: "OFF" } });
  });
  it("Piscinão: só a rede dos poços, e o estado único vai para ela", () => {
    const env = { BOMBAS_ATIVO: "0", POCOS_CANAL: "0", POCOS_LIGA: "60", POCOS_PARA: "35", POCOS_INI: "00:00", POCOS_FIM: "24:00" };
    const regra = regraDoPi(env);
    expect(regra.bombas).toBeUndefined();
    expect(parseLinhaGuarda("2026-12-23 20:40:20,94.0,ON,P:ARMA,10,10,modo: automático | pocos: mantém", ["pocos"])?.estados).toEqual({ pocos: "ON" });
  });
  it("guarda antiga (sem ORDEM_ARQ) não aceita ordens; linha sem SOC vira null", () => {
    const l = parseLeituraPi(saidaBarragem.replace(`${SEP}1${SEP}`, `${SEP}0${SEP}`));
    expect(l.aceitaOrdens).toBe(false);
    expect(parseLinhaGuarda("2026-12-23 12:00:00,,OFF/OFF,B:- P:-,00,00,sem leitura", ["bombas", "pocos"])?.soc).toBeNull();
  });
  it("ordem.json com lixo é ignorado carga a carga", () => {
    const partes = saidaBarragem.split(SEP);
    partes[3] = JSON.stringify({ bombas: { acao: "girar", id: "x" }, pocos: { acao: "desligar", id: "o1", por: "D", em: "e", ate: null } });
    const l = parseLeituraPi(partes.join(SEP));
    expect(l.ordens.bombas).toBeUndefined();
    expect(l.ordens.pocos?.id).toBe("o1");
  });
  it("o comando de leitura é só leitura", () => {
    expect(COMANDO_LEITURA).not.toMatch(/\b(rm|mv|tee|sudo|systemctl (start|stop|restart))\b|>(?!\/dev\/null)/);
  });
});

describe("regra da ordem", () => {
  const leitura = (): LeituraPi => parseLeituraPi(saidaBarragem);
  const agora = new Date("2026-12-23T15:00:00Z"); // 12:00 em Brasília

  it("desligar até amanhã grava 06:00 de Brasília do dia seguinte", () => {
    expect(amanhaAs6(agora)).toBe("2026-12-24T09:00:00Z");
    expect(amanhaAs6(new Date("2026-12-24T02:30:00Z"))).toBe("2026-12-24T09:00:00Z"); // 23:30 do dia 23
    const r = aplicarOrdem(leitura(), { carga: "bombas", acao: "desligar", por: "Daniel" }, agora, "o1");
    expect(r.ordem).toMatchObject({ acao: "desligar", ate: "2026-12-24T09:00:00Z" });
    expect(r.resumo).toContain("até amanhã às 06:00");
  });
  it("desligar até nova ordem não tem prazo", () => {
    const r = aplicarOrdem(leitura(), { carga: "pocos", acao: "desligar", prazo: "nova-ordem", por: "Daniel" }, agora, "o2");
    expect(r.ordem?.ate).toBeNull();
    expect(r.resumo).toContain("fora do automático");
  });
  it("ligar acima do piso vale; no piso ou sem SOC é recusado", () => {
    expect(aplicarOrdem(leitura(), { carga: "bombas", acao: "ligar", por: "D" }, agora, "o3").resumo).toBe("ligar bombas até o piso de 25 %");
    const baixa = { ...leitura(), linha: { ...leitura().linha!, soc: 25 } };
    expect(() => aplicarOrdem(baixa, { carga: "bombas", acao: "ligar", por: "D" }, agora, "o4")).toThrow(/piso de 25/);
    const sem = { ...leitura(), linha: { ...leitura().linha!, soc: null } };
    expect(() => aplicarOrdem(sem, { carga: "pocos", acao: "ligar", por: "D" }, agora, "o5")).toThrow(/sem leitura/);
  });
  it("automático tira só a ordem daquela carga", () => {
    const l = leitura();
    l.ordens = { bombas: { acao: "desligar", id: "a", por: "", em: "", ate: null }, pocos: { acao: "ligar", id: "b", por: "", em: "", ate: null } };
    const r = aplicarOrdem(l, { carga: "bombas", acao: "automatico", por: "D" }, agora, "o6");
    expect(r.ordens).toEqual({ pocos: l.ordens.pocos });
  });
  it("recusa carga inexistente, guarda parada e guarda antiga", () => {
    const pisc = { ...leitura(), regra: { pocos: leitura().regra.pocos } };
    expect(() => aplicarOrdem(pisc, { carga: "bombas", acao: "ligar", por: "D" }, agora, "x")).toThrow(/não tem bombas/);
    expect(() => aplicarOrdem({ ...leitura(), ativa: false }, { carga: "bombas", acao: "desligar", por: "D" }, agora, "x")).toThrow(/não está rodando/);
    expect(() => aplicarOrdem({ ...leitura(), aceitaOrdens: false }, { carga: "bombas", acao: "desligar", por: "D" }, agora, "x")).toThrow(/2\.5/);
  });
});

describe("autorização", () => {
  it("sites por contato e chave", () => {
    const m = parseSitesPorContato(" ABC-1 : piscinao, barragem ; def:barragem;lixo");
    expect(m.get("abc-1")).toEqual(["piscinao", "barragem"]);
    expect(m.get("def")).toEqual(["barragem"]);
    expect(m.size).toBe(2);
    expect(chaveConfere("abc", "abc")).toBe(true);
    expect(chaveConfere("abd", "abc")).toBe(false);
    expect(chaveConfere(undefined, "abc")).toBe(false);
    expect(chaveConfere("abc", undefined)).toBe(false);
  });
});

describe("serviço com Pi falso", () => {
  const envAntes = process.env.AGENTE_SITES_POR_CONTATO;
  beforeEach(() => {
    process.env.AGENTE_SITES_POR_CONTATO = "daniel:barragem,piscinao;outro:piscinao";
  });
  afterEach(() => {
    process.env.AGENTE_SITES_POR_CONTATO = envAntes;
  });

  function montar(opcoes: { confirma?: boolean } = {}) {
    let ordens: Partial<Record<"bombas" | "pocos", OrdemPi>> = {};
    let estadoOrdens: LeituraPi["estadoOrdens"] = {};
    const gravadas: unknown[] = [];
    const registros: unknown[] = [];
    const avisos: string[] = [];
    const pi: CanalPi = {
      async ler(slug) {
        if (slug !== "barragem") throw new Error("ssh: sem rota");
        return { ...parseLeituraPi(saidaBarragem), ordens, estadoOrdens };
      },
      async gravarOrdens(_slug, o) {
        gravadas.push(o);
        ordens = o;
        if (opcoes.confirma !== false) {
          estadoOrdens = {};
          for (const [c, v] of Object.entries(o)) if (v) estadoOrdens[c] = { id: v.id, acao: v.acao, situacao: "vigente", motivo: `ordem ${v.id}` };
        }
      },
    };
    const deps: DepsAgente = {
      pi,
      sites: async () => [
        { id: 1, slug: "piscinao", name: "BESS - Piscinão" },
        { id: 2, slug: "barragem", name: "BESS - Barragem" },
        { id: 3, slug: "outra", name: "Outra" },
      ],
      extras: async () => ({ alarmesAbertos: [] }),
      registrar: async (_s, o) => {
        registros.push(o);
      },
      avisar: async (_t, texto) => {
        avisos.push(texto);
      },
      agora: () => new Date("2026-12-23T15:00:00Z"),
      esperarMs: 10,
      intervaloMs: 5,
      dormir: async () => undefined,
    };
    return { deps, gravadas, registros, avisos };
  }

  it("lista só as plantas do contato; Pi fora não derruba a lista", async () => {
    const { deps } = montar();
    const s = await listarSites(deps, "daniel");
    expect(s.map((x) => x.site).sort()).toEqual(["barragem", "piscinao"]);
    const pisc = s.find((x) => x.site === "piscinao");
    expect(pisc?.guarda).toEqual({ erro: "ssh: sem rota" });
    const barr = s.find((x) => x.site === "barragem");
    expect(barr?.cargas.map((c) => [c.carga, c.estado])).toEqual([["bombas", "ON"], ["pocos", "OFF"]]);
    await expect(listarSites(deps, "ninguem")).rejects.toThrow(/não tem planta/);
  });

  it("desligar: grava no Pi, registra, avisa e confirma pela guarda", async () => {
    const { deps, gravadas, registros, avisos } = montar();
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "bombas", acao: "desligar", por: "Daniel Medeiros (WhatsApp)" });
    expect(r.confirmada).toBe(true);
    expect(r.ordem?.ate).toBe("2026-12-24T09:00:00Z");
    expect(gravadas).toHaveLength(1);
    expect(registros).toHaveLength(1);
    expect(avisos[0]).toContain("desligar bombas até amanhã às 06:00");
  });

  it("guarda que não confirma: ordem gravada, resposta diz que falta confirmar", async () => {
    const { deps } = montar({ confirma: false });
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "pocos", acao: "ligar", por: "D" });
    expect(r.confirmada).toBe(false);
    expect(r.motivo).toContain("ainda não confirmou");
  });

  it("planta de outro dono é recusada antes de tocar no Pi", async () => {
    const { deps, gravadas } = montar();
    await expect(darOrdem(deps, { contato: "outro", site: "barragem", carga: "bombas", acao: "desligar", por: "X" })).rejects.toThrow(/não está liberada/);
    expect(gravadas).toHaveLength(0);
  });

  it("ordens simultâneas na mesma planta não se perdem (fila por planta)", async () => {
    const { deps, gravadas } = montar();
    await Promise.all([
      darOrdem(deps, { contato: "daniel", site: "barragem", carga: "bombas", acao: "desligar", por: "D" }),
      darOrdem(deps, { contato: "daniel", site: "barragem", carga: "pocos", acao: "ligar", por: "D" }),
    ]);
    const ultima = gravadas.at(-1) as Record<string, OrdemPi>;
    expect(Object.keys(ultima).sort()).toEqual(["bombas", "pocos"]);
  });
});
