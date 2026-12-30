import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
  descreverEstado,
  escutarAgente,
  estadoDaCarga,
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
    expect(amanhaAs6(agora)).toBe("2026-12-24T06:00:00-03:00");
    expect(amanhaAs6(new Date("2026-12-24T02:30:00Z"))).toBe("2026-12-24T06:00:00-03:00"); // 23:30 do dia 23
    expect(amanhaAs6(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01-01T06:00:00-03:00"); // virada do ano
    const r = aplicarOrdem(leitura(), { carga: "bombas", acao: "desligar", por: "Daniel" }, agora, "o1");
    expect(r.ordem).toMatchObject({ acao: "desligar", ate: "2026-12-24T06:00:00-03:00" });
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
  it("relé sem resposta: ligar é recusado, desligar continua valendo", () => {
    const semRele = { ...leitura(), linha: { ...leitura().linha!, releRespondeu: false } };
    expect(() => aplicarOrdem(semRele, { carga: "pocos", acao: "ligar", por: "D" }, agora, "r1")).toThrow(/não está conseguindo falar com o relé/);
    expect(aplicarOrdem(semRele, { carga: "pocos", acao: "desligar", prazo: "nova-ordem", por: "D" }, agora, "r2").ordem?.acao).toBe("desligar");
  });
  it("automático tira só a ordem daquela carga", () => {
    const l = leitura();
    l.ordens = { bombas: { acao: "desligar", id: "a", por: "", em: "", ate: null }, pocos: { acao: "ligar", id: "b", por: "", em: "", ate: null } };
    const r = aplicarOrdem(l, { carga: "bombas", acao: "automatico", por: "D" }, agora, "o6");
    expect(r.ordens).toEqual({ pocos: l.ordens.pocos });
  });
  it("bombas no manual do local (poço baixo) não ligam por ordem; desligar segue valendo", () => {
    const l = { ...leitura(), manual: true };
    expect(() => aplicarOrdem(l, { carga: "bombas", acao: "ligar", por: "D" }, agora, "m1")).toThrow(/manual/);
    expect(aplicarOrdem(l, { carga: "pocos", acao: "ligar", por: "D" }, agora, "m2").ordem?.acao).toBe("ligar");
    expect(aplicarOrdem(l, { carga: "bombas", acao: "desligar", por: "D" }, agora, "m3").ordem?.acao).toBe("desligar");
  });
  it("ao regravar, ordens que a guarda já encerrou saem do arquivo", () => {
    const l = leitura();
    l.ordens = {
      bombas: { acao: "ligar", id: "velha", por: "", em: "", ate: null },
      pocos: { acao: "desligar", id: "viva", por: "", em: "", ate: null },
    };
    l.estadoOrdens = { bombas: { id: "velha", situacao: "concluida" }, pocos: { id: "viva", situacao: "vigente" } };
    const r = aplicarOrdem(l, { carga: "pocos", acao: "automatico", por: "D" }, agora, "x");
    expect(r.ordens).toEqual({});
    const r2 = aplicarOrdem(l, { carga: "bombas", acao: "desligar", por: "D" }, agora, "y");
    expect(Object.keys(r2.ordens).sort()).toEqual(["bombas", "pocos"]);
    expect(r2.ordens.bombas?.id).toBe("y");
  });
  it("modo manual: vale o que a guarda publica; sem isso, o arquivo", () => {
    const partes = saidaBarragem.split(SEP);
    partes[4] = JSON.stringify({ em: "2026-12-23T12:00:00-03:00", manual: true, cargas: {} });
    expect(parseLeituraPi(partes.join(SEP)).manual).toBe(true);
    expect(parseLeituraPi(partes.join(SEP)).estadoEm).toBe("2026-12-23T12:00:00-03:00");
    partes[4] = ""; partes[6] = "manual";
    expect(parseLeituraPi(partes.join(SEP)).manual).toBe(true);
    expect(COMANDO_LEITURA).toContain("${M:-/home/gama/bombas-manual}");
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

  function montar(opcoes: { confirma?: boolean; situacao?: string; registrarFalha?: boolean; semRele?: boolean } = {}) {
    let ordens: Partial<Record<"bombas" | "pocos", OrdemPi>> = {};
    let estadoOrdens: LeituraPi["estadoOrdens"] = {};
    let estadoEm: string | null = null;
    const gravadas: unknown[] = [];
    const registros: unknown[] = [];
    const avisos: string[] = [];
    const pi: CanalPi = {
      async ler(slug) {
        if (slug !== "barragem") throw new Error("ssh: sem rota");
        const l = parseLeituraPi(saidaBarragem);
        if (opcoes.semRele && l.linha) l.linha = { ...l.linha, releRespondeu: false };
        return { ...l, ordens, estadoOrdens, estadoEm };
      },
      async gravarOrdens(_slug, o) {
        gravadas.push(o);
        ordens = o;
        if (opcoes.confirma !== false) {
          estadoOrdens = {};
          estadoEm = "2026-12-23T12:00:30-03:00";
          for (const [c, v] of Object.entries(o))
            if (v) estadoOrdens[c] = { id: v.id, acao: v.acao, situacao: opcoes.situacao ?? "vigente", motivo: `ordem ${v.id}` };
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
        if (opcoes.registrarFalha) throw new Error("banco fora");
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
    expect(r.ordem?.ate).toBe("2026-12-24T06:00:00-03:00");
    expect(gravadas).toHaveLength(1);
    expect(registros).toHaveLength(1);
    expect(avisos[0]).toContain("desligar bombas até amanhã às 06:00");
  });

  it("relé sem resposta: a resposta da ordem não repete o ON pedido pela guarda", async () => {
    const { deps } = montar({ semRele: true });
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "bombas", acao: "desligar", prazo: "nova-ordem", por: "D" });
    expect(r.estadoAgora).toBe("NAO_CONFIRMADO");
    const a = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "pocos", acao: "automatico", por: "D" });
    expect(a.estadoAgora).toBe("NAO_CONFIRMADO");
  });

  it("guarda que não confirma: ordem gravada, resposta diz que falta confirmar", async () => {
    const { deps } = montar({ confirma: false });
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "pocos", acao: "ligar", por: "D" });
    expect(r.confirmada).toBe(false);
    expect(r.motivo).toContain("ainda não confirmou");
  });

  it("falha ao registrar não vira erro: a ordem já está no Pi", async () => {
    const { deps, gravadas } = montar({ registrarFalha: true });
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "bombas", acao: "desligar", por: "D" });
    expect(r.ok && r.confirmada).toBe(true);
    expect(gravadas).toHaveLength(1);
  });

  it("guarda que marca a ordem como inválida: não confirmada e ok=false", async () => {
    const { deps } = montar({ situacao: "invalida" });
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "pocos", acao: "desligar", prazo: "nova-ordem", por: "D" });
    expect(r.ok).toBe(false);
    expect(r.confirmada).toBe(false);
    expect(r.motivo).toContain("não aceitou");
  });

  it("automático numa carga sem ordem: não grava nada", async () => {
    const { deps, gravadas } = montar();
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "pocos", acao: "automatico", por: "D" });
    expect(r.confirmada).toBe(true);
    expect(r.resumo).toContain("já estava no automático");
    expect(gravadas).toHaveLength(0);
  });

  it("automático depois de uma ordem: confirma só com o estado regravado pela guarda", async () => {
    const { deps, gravadas } = montar();
    await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "bombas", acao: "desligar", por: "D" });
    const r = await darOrdem(deps, { contato: "daniel", site: "barragem", carga: "bombas", acao: "automatico", por: "D" });
    expect(gravadas.at(-1)).toEqual({});
    expect(r.confirmada).toBe(true);
    expect(r.situacao).toBe("automatico");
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

describe("relé sem resposta", () => {
  const linhaSemRele =
    "2026-12-30 12:37:22,94.5,ON,P:-,?,?,modo: automático | pocos: mantém; relé: [Errno 113] No route to host";
  it("a linha diz se a guarda leu o relé", () => {
    expect(parseLinhaGuarda(linhaSemRele, ["pocos"])?.releRespondeu).toBe(false);
    expect(parseLinhaGuarda("2026-12-30 12:41:51,94.0,ON/ON,B:ARMA P:ARMA,11,11,ok", ["bombas", "pocos"])?.releRespondeu).toBe(true);
  });
  it("o estado vira NAO_CONFIRMADO e o pedido da guarda fica à parte", () => {
    const l = parseLeituraPi(saidaBarragem);
    l.linha = parseLinhaGuarda(linhaSemRele.replace(",ON,", ",ON/ON,"), ["bombas", "pocos"]);
    const d = descreverEstado({ id: 1, slug: "barragem", name: "B" }, l, null, {});
    expect(d.cargas[0]).toMatchObject({ estado: "NAO_CONFIRMADO", pedidoPelaGuarda: "ON" });
    expect(d.guarda).toMatchObject({ releRespondeu: false, aviso: expect.stringContaining("relé") });
  });
  it("sem linha da guarda o estado fica nulo, não NAO_CONFIRMADO", () => {
    expect(estadoDaCarga(null, "pocos")).toBeNull();
    const l = parseLeituraPi(saidaBarragem);
    l.linha = null;
    expect(descreverEstado({ id: 1, slug: "barragem", name: "B" }, l, null, {}).cargas[0].estado).toBeNull();
  });
});

describe("segundo endereço só com a API do agente", () => {
  const portaLivre = () =>
    new Promise<number>((ok) => {
      const t = createServer();
      t.listen(0, "127.0.0.1", () => {
        const p = (t.address() as AddressInfo).port;
        t.close(() => ok(p));
      });
    });
  it("responde a API e nada do resto; JSON ruim volta em JSON; endereço inexistente tenta de novo", async () => {
    const chaveAntes = process.env.AGENTE_API_KEY;
    const logs: string[] = [];
    const porta = await portaLivre();
    const deps = (() => ({})) as unknown as () => DepsAgente;
    let noAr!: () => void;
    const pronto = new Promise<void>((r) => (noAr = r));
    const a = escutarAgente("127.0.0.1", porta, deps, { esperaMs: 20, log: (m) => logs.push(m), aoEscutar: () => noAr() });
    const ruim = escutarAgente("192.0.2.123", porta, deps, { esperaMs: 20, log: (m) => logs.push(m) });
    try {
      await pronto;
      process.env.AGENTE_API_KEY = "k";
      const base = `http://127.0.0.1:${porta}`;
      expect((await fetch(`${base}/api/agente/v1/sites?contato=x`)).status).toBe(401);
      expect((await fetch(`${base}/`)).status).toBe(404);
      expect((await fetch(`${base}/api/trpc/x`)).status).toBe(404);
      const r = await fetch(`${base}/api/agente/v1/ordens`, { method: "POST", headers: { "content-type": "application/json" }, body: "{ruim" });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ erro: "pedido inválido" });
      await new Promise((ok) => setTimeout(ok, 80));
      expect(logs.filter((m) => m.includes("192.0.2.123")).length).toBeGreaterThan(1);
    } finally {
      a.fechar();
      ruim.fechar();
      if (chaveAntes === undefined) delete process.env.AGENTE_API_KEY;
      else process.env.AGENTE_API_KEY = chaveAntes;
    }
  });
  it("fechar antes de subir não deixa a porta presa", async () => {
    const porta = await portaLivre();
    const a = escutarAgente("127.0.0.1", porta, (() => ({})) as unknown as () => DepsAgente, { log: () => {} });
    a.fechar();
    await new Promise((ok) => setTimeout(ok, 50));
    const livre = await new Promise<boolean>((ok) => {
      const t = createServer();
      t.once("error", () => ok(false));
      t.listen(porta, "127.0.0.1", () => t.close(() => ok(true)));
    });
    expect(livre).toBe(true);
  });
});
