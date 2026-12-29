import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PUMP_LOADS } from "../../../../server/pump-hours";
import { buildBarra, buildE, hmin, LIGADA, type Nav, type PlantData, type Vista } from "./e-vals";

const modelo = (nome: string) => readFileSync(path.join(__dirname, nome), "utf8");

const nav: Nav = {
  escuro: true, setEscuro: () => {}, go: () => {},
  plants: [{ slug: "barragem", name: "Barragem", warn: false }, { slug: "piscinao", name: "Piscinão", warn: true }],
};

/** 22/12/2026 14:10, com a leitura direta de 10 s atrás. */
const AGORA = new Date(2026, 11, 22, 14, 10, 0);
const meiaNoite = new Date(2026, 11, 22).getTime();
const HORA = 3_600_000;

/** Dia em faixas de 5 min: sol das 6h às 18h, bombas das 8h às 12h e das 13h em diante. */
function serie(kwBomba: number): PlantData["series"] {
  return Array.from({ length: 288 }, (_, i) => {
    const h = i / 12;
    if (h > 14.17) return { pv: null, load: null, soc: null };
    const sol = h >= 6 && h <= 18 ? Math.round(120 * Math.sin(((h - 6) / 12) * Math.PI)) : 0;
    const bomba = (h >= 8 && h < 12) || h >= 13;
    return { pv: sol, load: bomba ? kwBomba : 5, soc: 60 + Math.round(h) };
  });
}

function barragem(extra: Partial<PlantData> = {}): PlantData {
  return {
    slug: "barragem", name: "Barragem", now: AGORA, fresh: true, batOff: false, cloudOk: true, readAt: new Date(AGORA.getTime() - 10_000),
    soc: 79.4, socs: [79], units: 1, floor: 20, religa: 30, win: "07:00 às 17:00", mode: "AUTO", ruleMissing: false,
    next: [{ key: "pumps", text: "Desligam se a bateria chegar a 20%." }, { key: "wells", text: "Seguem as bombas." }],
    pv: 96.2, bat: -3.1, load: 47.3, busV: 381, busHz: 60.02, availKwh: 118, genKwh: 412, peakKw: 120, soh: "99%",
    invs: [
      { name: "Inversor 1", kw: 49.1, temp: 41, mppt: [10, 11], dead: -1, vdc: 610, idc: 21, acA: 70 },
      { name: "Inversor 2", kw: 47.1, temp: 40, mppt: [10, 11], dead: -1, vdc: 612, idc: 21, acA: 68 },
    ],
    series: serie(47), stepMin: 5,
    bomba: { name: "Bombas", many: true, cv: "2 × 30 CV", sys: true, on: true, kw: 47.3, relay: "fechado", contactor: "fechado" },
    rede: { name: "Rede dos poços", desc: "2 poços", on: true, kw: null, k: "K2", contactor: "fechado" },
    loggerOk: true, alarmCount: 1, alarmText: "Inversor 2: temperatura alta",
    log: [{ when: "hoje 13:00", what: "Ligou as bombas", note: "automático" }],
    pump: { rule: PUMP_LOADS.barragem.rule, at: AGORA.getTime() - 60_000, loads: [{ label: "Bombas (2 × 30 CV)", hours: 5.17, starts: 2, firstOn: meiaNoite + 8 * HORA, lastOff: AGORA.getTime(), avg30: 6.4 }] },
    ...extra,
  };
}

function piscinao(extra: Partial<PlantData> = {}): PlantData {
  return {
    ...barragem(),
    slug: "piscinao", name: "Piscinão", socs: [93, 70], units: 2, soc: 81.5, next: null, load: 74, series: serie(74),
    bomba: { name: "Bomba do café", many: false, cv: "100 CV", sys: false, on: true, kw: 74, relay: null, contactor: null },
    rede: { name: "Rede dos poços", desc: "4 bombas, 50 CV", on: false, kw: null, k: "K1", contactor: null },
    alarmCount: 0, alarmText: "", log: [],
    pump: {
      rule: PUMP_LOADS.piscinao.rule, at: AGORA.getTime() - 60_000,
      loads: [
        { label: "Bomba 100 CV", hours: 5.17, starts: 2, firstOn: meiaNoite + 8 * HORA, lastOff: AGORA.getTime(), avg30: 4.2 },
        { label: "Rede dos poços", hours: 1.5, starts: 1, firstOn: meiaNoite + 6 * HORA, lastOff: meiaNoite + 7.5 * HORA, avg30: 2 },
      ],
    },
    ...extra,
  };
}

type Escopo = Array<{ nome: string; item: unknown }>;

/** Todo {{ campo }} do modelo tem valor; devolve as listas de <sc-for> que tinham item para conferir. */
function conferir(src: string, vals: Record<string, unknown>): { faltando: string[]; listasVistas: Set<string>; listas: Set<string> } {
  const faltando: string[] = [], listasVistas = new Set<string>(), listas = new Set<string>();
  const pilha: Escopo = [];
  let mudo = 0; // dentro de um <sc-for> de lista vazia: os campos do item não têm como ser conferidos
  const achar = (expr: string): unknown => {
    const e = expr.trim();
    if (e === "true" || e === "false" || /^-?\d+(\.\d+)?$/.test(e)) return e;
    const partes = e.split(".");
    let v: unknown;
    const esc = [...pilha].reverse().find((x) => x.nome === partes[0]);
    v = esc ? esc.item : vals[partes[0]];
    if (!esc && !(partes[0] in vals)) return undefined;
    for (let i = 1; i < partes.length && v != null; i++) v = (v as Record<string, unknown>)[partes[i]];
    return v;
  };
  const re = /<sc-for\s+list="\{\{\s*([^}]+?)\s*\}\}"\s+as="(\w+)"[^>]*>|<\/sc-for>|\{\{\s*([^}]+?)\s*\}\}/g;
  const abertos: boolean[] = [];
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[0] === "</sc-for>") {
      if (abertos.pop()) pilha.pop(); else mudo--;
    } else if (m[2]) {
      listas.add(m[1]);
      const lista = mudo ? undefined : achar(m[1]);
      if (!mudo && !Array.isArray(lista)) faltando.push(`${m[1]} (lista)`);
      if (!mudo && Array.isArray(lista) && lista.length > 0) { pilha.push({ nome: m[2], item: lista[0] }); abertos.push(true); listasVistas.add(m[1]); }
      else { mudo++; abertos.push(false); }
    } else if (!mudo) {
      if (achar(m[3]) === undefined) faltando.push(m[3]);
    }
  }
  return { faltando, listasVistas, listas };
}

const MODELOS: Array<[string, Vista]> = [["e-foto.dc.html", "foto"], ["e-esquema.dc.html", "esquema"], ["e-cel-foto.dc.html", "foto"], ["e-cel-esquema.dc.html", "esquema"]];

describe("front E: valores das telas", () => {
  it("fornece todo campo que os modelos pedem, nas duas plantas", () => {
    for (const [arquivo, vista] of MODELOS) {
      const src = modelo(arquivo);
      const vistas = new Set<string>();
      let todas = new Set<string>();
      for (const dados of [barragem(), piscinao()]) {
        const r = conferir(src, buildE(dados, vista, nav));
        expect(r.faltando, `${arquivo} em ${dados.slug}`).toEqual([]);
        r.listasVistas.forEach((l) => vistas.add(l));
        todas = r.listas;
      }
      // Cada lista do modelo teve item em pelo menos uma das plantas (senão os campos do item não foram conferidos).
      expect([...todas].filter((l) => !vistas.has(l)), `listas sem item em ${arquivo}`).toEqual([]);
    }
  });

  it("fornece todo campo da barra de cima", () => {
    const r = conferir(modelo("e-barra.dc.html"), buildBarra("piscinao", "historico", nav));
    expect(r.faltando).toEqual([]);
    expect([...r.listas].filter((l) => !r.listasVistas.has(l))).toEqual([]);
  });

  it("fornece todo campo do topo de celular", () => {
    const r = conferir(modelo("e-cel-topo.dc.html"), buildBarra("piscinao", "historico", nav));
    expect(r.faltando).toEqual([]);
    expect([...r.listas].filter((l) => !r.listasVistas.has(l))).toEqual([]);
  });

  it("o menu de baixo do celular tem as seis seções, com nome que cabe na largura da tela", () => {
    const menu = buildBarra("barragem", "regras", nav).menu as Array<Record<string, string>>;
    expect(menu.map((m) => m.id)).toEqual(["agora", "historico", "medicoes", "equipamentos", "cameras", "regras"]);
    expect(menu.every((m) => m.curto.length <= 9)).toBe(true);
    expect(menu.filter((m) => m.cur === "page").map((m) => m.id)).toEqual(["regras"]);
    // Em Configurações nenhuma seção da planta fica marcada.
    expect((buildBarra("barragem", "config", nav).menu as Array<Record<string, string>>).some((m) => m.cur === "page")).toBe(false);
  });

  it("no celular, cabeçalho e menu são um só para todas as telas (fora dos modelos da tela Agora)", () => {
    for (const arquivo of ["e-cel-foto.dc.html", "e-cel-esquema.dc.html"]) {
      expect(modelo(arquivo), arquivo).not.toMatch(/<header|aria-label="Seções"|aria-label="Planta"|width: 390px/);
    }
    // Monitor: as três barras de cima têm a mesma marcação.
    const barra = (arquivo: string) => modelo(arquivo).match(/<header[\s\S]*?<\/header>/)?.[0];
    expect(barra("e-foto.dc.html")).toBe(barra("e-barra.dc.html"));
    expect(barra("e-esquema.dc.html")).toBe(barra("e-barra.dc.html"));
  });

  it("celular: os marcadores da foto trazem o valor lido de cada equipamento", () => {
    const pinos = (d: PlantData) => Object.fromEntries((buildE(d, "foto", nav).pinsCel as Array<{ nome: string; val: string }>).map((x) => [x.nome, x.val]));
    expect(pinos(barragem())).toEqual({ Placas: "96 kW", Bateria: "79%", Bombas: "47 kW", Poços: "ligados" });
    // Carga sem como saber (sem retorno e sem leitura do consumo): o marcador fica só com o nome, não vira "desligada".
    const semSaber = barragem({ load: null, bomba: { ...barragem().bomba, on: null, kw: null }, rede: { ...barragem().rede, on: null } });
    expect([pinos(semSaber).Bombas, pinos(semSaber)["Poços"]]).toEqual(["", ""]);
    // Piscinão: o marcador dos reservatórios é só um nome; contator fechado sem consumo aparece como tal.
    expect(pinos(piscinao())).toEqual({ Piscinões: "", Bomba: "74 kW", Baterias: "82%", Inversores: "96 kW" });
    const sem = barragem({ bomba: { ...barragem().bomba, kw: null, semConsumo: true } });
    expect(pinos(sem).Bombas).toBe("sem consumo");
  });

  it("celular: o caminho da energia só anda para onde há potência lida", () => {
    const fx = (d: PlantData) => { const x = buildE(d, "foto", nav).fx as Record<string, any>; return { arco: x.arcoCls, solBat: x.l1Cls, batCarga: x.l2Cls }; };
    // Dia, descarregando: sol alimenta o consumo e a bateria completa.
    expect(fx(barragem())).toEqual({ arco: "on", solBat: "", batCarga: "on" });
    // Dia, carregando: sol alimenta o consumo e carrega a bateria.
    expect(fx(barragem({ bat: 40 }))).toEqual({ arco: "on", solBat: "on", batCarga: "" });
    // Noite: só a bateria alimenta o consumo.
    expect(fx(barragem({ pv: 0, bat: -47 }))).toEqual({ arco: "", solBat: "", batCarga: "on" });
    // Bateria desligada: nada sai dela nem entra nela, mesmo que a leitura traga potência.
    expect(fx(barragem({ batOff: true, pv: 0 }))).toEqual({ arco: "", solBat: "", batCarga: "" });
    const b = buildE(barragem(), "foto", nav).fx as Record<string, any>;
    expect([b.sol.v, b.bat.v, b.bat.u, b.carga.v, b.bat.sub, b.bat.sub2]).toEqual(["96", "79", "%", "47", "descarregando", "3,1 kW"]);
  });

  it("celular: a energia anda sobre a foto só onde há potência lida", () => {
    const anda = (d: PlantData) => (buildE(d, "foto", nav).fluxosCel as Array<{ cls: string }>).map((x) => x.cls);
    // Barragem: placas → bateria, bateria → bombas, bateria → poços.
    expect(anda(barragem())).toEqual(["on", "on", "on"]);
    // Noite: sem sol, a linha das placas para; as cargas seguem.
    expect(anda(barragem({ pv: 0, bat: -47 }))).toEqual(["", "on", "on"]);
    // Contator fechado sem consumo não é carga puxando energia.
    expect(anda(barragem({ bomba: { ...barragem().bomba, kw: null, semConsumo: true } }))).toEqual(["on", "", "on"]);
    // Leitura velha: nada anda.
    expect(anda(barragem({ fresh: false, readAt: new Date(AGORA.getTime() - 3 * HORA) }))).toEqual(["", "", ""]);
    // Piscinão: a foto não tem marcador dos poços; ficam duas linhas.
    expect(anda(piscinao())).toEqual(["on", "on"]);
    // Cada linha é uma curva entre dois marcadores, dentro do quadro da foto (400 × 300).
    for (const x of buildE(barragem(), "foto", nav).fluxosCel as Array<{ d: string; dur: string }>) {
      expect(x.d).toMatch(/^M [\d.]+ [\d.]+ Q [\d.]+ [\d.]+ [\d.]+ [\d.]+$/);
      expect(x.dur).toMatch(/^[\d.]+s$/);
    }
  });

  it("celular: tocar num marcador abre a folha daquele equipamento; sem folha, leva ao esquema", () => {
    const ev = { preventDefault: () => {} } as Event;
    const abertas: string[] = [], idas: string[] = [];
    const comFolha: Nav = { ...nav, abrir: (k) => abertas.push(k), go: (p) => idas.push(p) };
    const pinos = buildE(barragem(), "foto", comFolha).pinsCel as Array<{ nome: string; go: (ev: Event) => void; aria: string; sobe: boolean; desce: boolean }>;
    pinos.forEach((p) => p.go(ev));
    expect(abertas).toEqual(["pv", "bat", "a", "b"]);
    expect(idas).toEqual([]);
    expect(pinos[1].aria).toBe("Bateria: 79%, descarregando. Abrir os detalhes");
    // A seta da bateria acompanha a potência lida.
    expect([pinos[1].sobe, pinos[1].desce]).toEqual([false, true]);
    const carregando = buildE(barragem({ bat: 40 }), "foto", comFolha).pinsCel as Array<{ sobe: boolean; desce: boolean }>;
    expect([carregando[1].sobe, carregando[1].desce]).toEqual([true, false]);
    // Marcador que é só um nome (reservatórios) continua levando ao esquema.
    const semK = (buildE(piscinao(), "foto", comFolha).pinsCel as Array<{ nome: string; go: (ev: Event) => void }>).find((p) => p.nome === "Piscinões");
    semK?.go(ev);
    expect(idas).toEqual(["/planta/piscinao/esquema"]);
    // Sem a folha (monitor), o toque leva ao esquema.
    const semFolha: Nav = { ...nav, go: (p) => idas.push(p) };
    (buildE(barragem(), "foto", semFolha).pinsCel as Array<{ go: (ev: Event) => void }>)[0].go(ev);
    expect(idas[1]).toBe("/planta/barragem/esquema");
  });

  it("celular: a folha mostra cada inversor e cada bateria, só com o que foi lido", () => {
    const folhas = (d: PlantData) => buildE(d, "foto", nav).folhas as Record<string, any>;
    const b = folhas(barragem());
    expect(b.pv.unidades.map((u: any) => [u.nome, u.v, u.extra])).toEqual([["Inversor 1", "49,1 kW", "41 °C"], ["Inversor 2", "47,1 kW", "40 °C"]]);
    expect(b.pv.linhas.map((l: any) => [l.r, l.v])).toEqual([["Gerado hoje", "412 kWh"], ["Pico de hoje", "120,0 kW"]]);
    expect([b.bat.anel.num, b.bat.sub, b.bat.regua.larg, b.bat.regua.marcas.map((m: any) => m.l)]).toEqual(["79", "descarregando", "79.4%", ["20%", "30%"]]);
    expect(b.bat.linhas[0]).toEqual({ r: "Potência", v: "3,1 kW, saindo", amostra: "" });
    expect(b.load.linhas.map((l: any) => l.r)).toEqual(["Do sol", "Da bateria", "Tensão do barramento", "Frequência"]);
    // Cargas: estado lido, horas de hoje e os botões desabilitados só onde o controlador comanda.
    expect([b.a.titulo, b.a.chip.txt, b.a.botoes, b.a.linhas[0].r]).toEqual(["Bombas 2 × 30 CV", "Ligadas", true, "Ligadas hoje"]);
    expect(b.a.cmdNota).toContain("Só leitura");
    // Piscinão: a bomba do café é operada em campo (sem botões); a rede dos poços é do controlador.
    const p = folhas(piscinao({ rede: { ...piscinao().rede, sys: true } }));
    expect([p.a.titulo, p.a.botoes, p.b.botoes]).toEqual(["Bomba do café 100 CV", false, true]);
    expect(p.bat.unidades.map((u: any) => u.v)).toEqual(["93%", "70%"]);
    // Leitura por equipamento velha (nuvem): os totais ficam, as linhas por equipamento saem.
    expect(folhas(barragem({ cloudOk: false })).pv.unidades).toEqual([]);
    // Leitura velha: sem número, sem régua, sem linha por equipamento.
    const velha = folhas(barragem({ fresh: false, readAt: new Date(AGORA.getTime() - 3 * HORA) }));
    expect([velha.pv.anel.num, velha.bat.anel.num, velha.bat.regua, velha.pv.unidades, velha.a.chip.txt]).toEqual(["–", "–", null, [], "Sem leitura"]);
  });

  it("celular: o gráfico do dia não passa da hora atual e some sem leitura", () => {
    const v = buildE(barragem(), "foto", nav) as Record<string, any>;
    expect(v.temDia).toBe(true);
    expect(v.agoraL).toBe("59.03%"); // 14:10 de 24 h
    const xs = (d: string) => (d.match(/[ML] ([\d.]+) /g) ?? []).map((t) => Number(t.slice(2)));
    for (const d of [v.solArea, v.solLinha, v.socLinha]) {
      expect(d === "").toBe(false);
      expect(Math.max(...xs(d)) <= 28.4).toBe(true);
    }
    const semSerie = buildE(barragem({ series: [] }), "foto", nav) as Record<string, any>;
    expect([semSerie.temDia, semSerie.solArea, semSerie.socLinha]).toEqual([false, "", ""]);
  });

  it("celular: a foto escurece à noite só com leitura dizendo que não há sol", () => {
    const as22 = new Date(2026, 11, 22, 22, 0, 0);
    const noite = (extra: Partial<PlantData>) => buildE(barragem({ now: as22, readAt: new Date(as22.getTime() - 10_000), ...extra }), "foto", nav).noite;
    expect(noite({ pv: 0 })).toBe(true);
    expect(noite({ pv: null })).toBe(false);
    expect(noite({ pv: 0, fresh: false, readAt: new Date(as22.getTime() - 3 * HORA) })).toBe(false);
    expect(buildE(barragem({ pv: 0 }), "foto", nav).noite).toBe(false); // 14h sem geração não é noite
  });

  it("celular: cada carga tem etiqueta com o estado lido e a origem da leitura", () => {
    const linhas = (d: PlantData) => (buildE(d, "foto", nav).cargas as Array<Record<string, any>>).map((c) => [c.nome, c.chip, c.det]);
    expect(linhas(barragem())).toEqual([["Bombas 2 × 30 CV", "Ligadas", "Contator fechado"], ["Rede dos poços", "Ligada", "Contator fechado"]]);
    expect(linhas(piscinao())).toEqual([["Rede dos poços", "Desligada", "Pelo consumo medido"], ["Bomba do café 100 CV", "Ligada", "Pelo consumo medido"]]);
    // Contator fechado sem consumo: aviso, não "ligada".
    const sem = buildE(barragem({ rede: { ...barragem().rede, semConsumo: true } }), "foto", nav).cargas as Array<Record<string, any>>;
    expect([sem[1].chip, sem[1].chipCor]).toEqual(["Sem consumo", "var(--aviso)"]);
    // Sem como saber: etiqueta neutra.
    const nulo = buildE(barragem({ rede: { ...barragem().rede, on: null, contactor: null } }), "foto", nav).cargas as Array<Record<string, any>>;
    expect([nulo[1].chip, nulo[1].chipBg]).toEqual(["Sem leitura", "var(--mudo)"]);
  });

  it("celular: o menu marca o Histórico quando a planta tem alarme ativo", () => {
    const com = { ...nav, plants: [{ slug: "barragem", name: "Barragem", warn: true }, { slug: "piscinao", name: "Piscinão", warn: false }] };
    const avisos = (slug: string) => (buildBarra(slug, "agora", com).menu as Array<{ id: string; aviso: boolean }>).filter((m) => m.aviso).map((m) => m.id);
    expect(avisos("barragem")).toEqual(["historico"]);
    expect(avisos("piscinao")).toEqual([]);
  });

  it("esquema do celular: estado em texto pode quebrar, número fica numa linha", () => {
    const v = buildE(barragem({ rede: { ...barragem().rede, semConsumo: true } }), "esquema", nav);
    expect([v.aKw, v.aKwCls, v.bKw, v.bKwCls]).toEqual(["47,3 kW", "vn", "sem consumo", "vt"]);
  });

  it("resume o estado em uma frase", () => {
    expect(buildE(barragem(), "foto", nav).titulo).toBe("Bombas e rede dos poços ligadas. Bateria em 79%, descarregando.");
    expect(buildE(piscinao(), "foto", nav).titulo).toBe("Bomba do café ligada. Baterias em 82%, descarregando.");
    const parada = barragem({ load: 5, bat: 40, bomba: { ...barragem().bomba, on: false, kw: null }, rede: { ...barragem().rede, on: false } });
    expect(buildE(parada, "foto", nav).titulo).toBe("Cargas desligadas. Bateria em 79%, carregando.");
  });

  it("não afirma nada com leitura velha", () => {
    const velha = barragem({ fresh: false, readAt: new Date(AGORA.getTime() - 3 * HORA), loggerOk: false });
    const v = buildE(velha, "foto", nav) as Record<string, any>;
    expect(v.titulo).toBe("Sem leitura recente da usina.");
    expect(v.selo).toBe("Sem leitura há 3 h");
    expect(v.flows.every((x: { cls: string }) => x.cls === "fe off")).toBe(true);
    // Celular: anéis sem número, caminho da energia parado, marcadores só com o nome, cargas sem estado.
    expect([v.fx.sol.v, v.fx.bat.v, v.fx.carga.v]).toEqual(["–", "–", "–"]);
    expect([v.fx.arcoCls, v.fx.l1Cls, v.fx.l2Cls]).toEqual(["", "", ""]);
    expect(v.pinsCel.every((x: { temVal: boolean; val: string; sobe: boolean; desce: boolean }) => !x.temVal && x.val === "" && !x.sobe && !x.desce)).toBe(true);
    expect(v.fluxosCel.every((x: { cls: string }) => x.cls === "")).toBe(true);
    expect(v.cargas.every((c: { estado: string; chip: string; temDet: boolean }) => c.estado === "Sem leitura recente" && c.chip === "Sem leitura" && !c.temDet)).toBe(true);
    expect(v.solOn || v.batDesc || v.batCarga || v.aOn || v.bOn).toBe(false);
  });

  it("aceita a leitura da nuvem de até 20 min", () => {
    const nuvem = barragem({ fresh: false, readAt: new Date(AGORA.getTime() - 12 * 60_000), loggerOk: false });
    const v = buildE(nuvem, "foto", nav) as Record<string, any>;
    expect(v.selo).toBe("Leitura da nuvem das 13:58");
    expect(v.titulo).toContain("Bombas");
  });

  it("mostra as horas de irrigação de hoje e os trechos ligados", () => {
    const irr = (buildE(barragem(), "foto", nav) as Record<string, any>).irr;
    expect(irr.tempo).toBe("5 h 10 min");
    expect(irr.legenda).toBe("2 partidas · das 08:00 às 14:10");
    // Dois trechos: 8h às 12h e das 13h até a última faixa com leitura.
    expect(irr.faixas.length).toBe(2);
    expect(irr.faixas[0]).toEqual({ l: "33.33%", w: "16.67%" });
    const semHoras = (buildE(barragem({ pump: null }), "foto", nav) as Record<string, any>).irr;
    expect(semHoras.tempo).toBe("–");
  });

  it("dia sem leitura das horas não vira dia sem irrigação", () => {
    const semHoje = barragem({ pump: { rule: PUMP_LOADS.barragem.rule, at: AGORA.getTime(), loads: [{ label: "Bombas (2 × 30 CV)", hours: null, starts: 0, firstOn: null, lastOff: null, avg30: 6.4 }] } });
    const irr = (buildE(semHoje, "foto", nav) as Record<string, any>).irr;
    expect(irr.tempo).toBe("–");
    expect(irr.legenda).toBe("sem leitura de hoje até agora");
    expect(irr.fatos.find((x: { r: string }) => x.r === "Partidas").v).toBe("–");
    // Com leitura de hoje e nenhuma partida, aí sim: zero.
    const zero = barragem({ pump: { rule: PUMP_LOADS.barragem.rule, at: AGORA.getTime(), loads: [{ label: "Bombas (2 × 30 CV)", hours: 0, starts: 0, firstOn: null, lastOff: null, avg30: 6.4 }] } });
    const irr0 = (buildE(zero, "foto", nav) as Record<string, any>).irr;
    expect([irr0.tempo, irr0.legenda]).toEqual(["0 min", "ainda não ligou hoje"]);
    // No Piscinão, a segunda carga sem leitura também não vira zero.
    const p = piscinao();
    p.pump!.loads[1] = { ...p.pump!.loads[1], hours: null };
    const fatos = (buildE(p, "foto", nav) as Record<string, any>).irr.fatos;
    expect(fatos.find((x: { r: string }) => x.r === "Rede dos poços, hoje").v).toBe("–");
  });

  it("avisa quando a contagem de irrigação está parada no navegador", () => {
    const velha = barragem();
    velha.pump!.at = AGORA.getTime() - 40 * 60_000;
    expect((buildE(velha, "foto", nav) as Record<string, any>).irr.legenda).toBe("sem atualização desde as 13:30 · 2 partidas · das 08:00 às 14:10");
  });

  it("carga sem leitura não aparece como desligada", () => {
    // Sem retorno do contator e sem leitura do consumo: não há como saber.
    const cega = barragem({ load: null, bomba: { ...barragem().bomba, on: null, kw: null, contactor: null, relay: null }, rede: { ...barragem().rede, on: null, contactor: null } });
    const v = buildE(cega, "esquema", nav) as Record<string, any>;
    expect(v.titulo).toBe("Sem leitura do consumo. Bateria em 79%, descarregando.");
    expect(v.cargas[0].estado).toBe("Sem leitura do consumo");
    expect(v.aKw).toBe("sem medição");
    expect(v.aOn).toBe(false); // sem seta animada no que não foi lido
    // Bombas desligadas e rede sem como saber: a frase fala só das bombas.
    const meia = barragem({ load: 5, bomba: { ...barragem().bomba, on: false, kw: null }, rede: { ...barragem().rede, on: null, contactor: null } });
    expect(buildE(meia, "foto", nav).titulo).toBe("Bombas desligadas. Bateria em 79%, descarregando.");
    // Faixa do dia sem leitura do consumo fica apagada, mesmo com sol lido.
    const serieSemCarga = barragem({ series: barragem().series.map((p) => ({ ...p, load: null })) });
    expect((buildE(serieSemCarga, "foto", nav) as Record<string, any>).slots[16].on).toBe("var(--sub)");
  });

  it("bateria desligada aparece no título e no selo", () => {
    const v = buildE(barragem({ batOff: true, soc: 9.2, pv: 0, bat: 0, load: 0 }), "foto", nav) as Record<string, any>;
    expect(v.titulo).toBe("Bateria desligada, com 9% de carga.");
    expect(v.selo).toBe("Bateria desligada · leitura das 14:09");
    expect(v.seloCor).toBe("#FF8A70");
    // Leitura normal: o selo diz só que a leitura é ao vivo.
    expect(buildE(barragem(), "foto", nav).selo).toBe("Ao vivo · leitura das 14:09");
  });

  it("sem a regra do controlador, não mostra o modo do banco do painel", () => {
    const v = buildE(barragem({ ruleMissing: true, next: null }), "foto", nav) as Record<string, any>;
    expect(v.cargas.map((c: { temModo: boolean }) => c.temModo)).toEqual([false, false]);
    expect(v.cargas[0].prox).toBe("Sem leitura recente da regra do controlador da usina.");
    expect(v.ctrlSub).toBe("sem leitura recente da regra");
    // Com a regra lida, o modo aparece.
    expect((buildE(barragem(), "foto", nav) as Record<string, any>).cargas[0].temModo).toBe(true);
  });

  it("leitura por equipamento velha não entra ao lado do total ao vivo", () => {
    const linhas = (d: PlantData) => ((buildE(d, "foto", nav) as Record<string, any>).mostradores[0].linhas as Array<{ r: string }>).map((l) => l.r);
    expect(linhas(barragem())).toEqual(["Inversor 1", "Inversor 2", "Gerado hoje"]);
    expect(linhas(barragem({ cloudOk: false, genKwh: null }))).toEqual([]);
  });

  it("no Piscinão, separa a bomba de 100 CV da rede dos poços", () => {
    const irr = (buildE(piscinao(), "foto", nav) as Record<string, any>).irr;
    expect(irr.carga).toBe("Bomba 100 CV");
    expect(irr.fatos.map((x: { r: string }) => x.r)).toContain("Rede dos poços, hoje");
    expect(irr.fatos.find((x: { r: string }) => x.r === "Rede dos poços, hoje").v).toBe("1 h 30 min");
  });

  it("contator fechado sem consumo não aparece como ligado nem anima fluxo (Piscinão, 24/12 01:30)", () => {
    // Noite: sem sol, poços com o contator K1 fechado e o consumo em 0,3 kW (bombas paradas no quadro).
    const d = piscinao({
      pv: 0, bat: 0.3, load: 0.3,
      bomba: { name: "Bomba do café", many: false, cv: "100 CV", sys: false, on: false, kw: null, relay: null, contactor: null },
      rede: { name: "Rede dos poços", desc: "4 bombas, 50 CV", on: true, kw: null, k: "K1", contactor: "fechado", semConsumo: true },
    });
    const v = buildE(d, "foto", nav);
    expect(v.titulo).toBe("Contator dos poços fechado, mas sem consumo. Baterias em 82%.");
    expect(v.flows.every((x: { cls: string }) => x.cls === "fe off")).toBe(true);
    const rede = v.cargas.find((c: { nome: string }) => c.nome === "Rede dos poços");
    const cafe = v.cargas.find((c: { nome: string }) => c.nome.startsWith("Bomba do café"));
    expect(rede.estado).toBe("Contator fechado, sem consumo dos poços");
    expect(cafe.estado).toBe("Desligada · pelo consumo");
    expect(buildE(d, "esquema", nav).bKw).toBe("sem consumo");
  });

  it("contator dos poços fechado com a bomba do café ligada: não dá os poços como ligados (Piscinão, 24/12 11:45)", () => {
    // 81 kW: bomba do café pelo consumo. Os poços estavam parados desde 23/12 07:00 com o contator fechado.
    const d = piscinao({
      load: 81, ruleMissing: false,
      next: [{ key: "wells", text: "Ligados. Param quando a bateria chegar a 35%.", tone: "ok" }] as PlantData["next"],
      bomba: { name: "Bomba do café", many: false, cv: "100 CV", sys: false, on: true, kw: 81, relay: null, contactor: null },
      rede: { name: "Rede dos poços", desc: "4 bombas, 50 CV", on: true, kw: null, k: "K1", contactor: "fechado", junto: true, sys: true },
    });
    const v = buildE(d, "foto", nav);
    expect(v.titulo).toBe("Bomba do café ligada. Contator dos poços fechado. Baterias em 82%, descarregando.");
    const rede = v.cargas.find((c: { nome: string }) => c.nome === "Rede dos poços");
    expect(rede.estado).toBe("Contator fechado · consumo junto com a bomba do café, sem como confirmar");
    expect(rede.prox).toBe("O controlador mantém ligados. Param quando a bateria chegar a 35%.");
    const e = buildE(d, "esquema", nav);
    expect(e.bKw).toBe("contator fechado");
    expect(e.aKw).toBe("81,0 kW");
  });

  it("Barragem: contator das bombas fechado sem consumo também é avisado", () => {
    const d = barragem({ load: 4, bomba: { ...barragem().bomba, on: true, kw: null, semConsumo: true }, rede: { ...barragem().rede, on: false, contactor: "aberto" } });
    const v = buildE(d, "foto", nav);
    expect(v.titulo).toBe("Contator das bombas fechado, mas sem consumo. Bateria em 79%, descarregando.");
    expect(v.cargas[0].estado).toBe("Contator fechado, sem consumo das bombas");
  });

  it("divide o consumo entre sol e bateria pela potência medida da bateria", () => {
    const linhas = (d: PlantData) => ((buildE(d, "foto", nav) as Record<string, any>).mostradores[2].linhas as Array<{ r: string; v: string }>).map((l) => `${l.r} ${l.v}`);
    // Bateria entregando 3,1 kW de um consumo de 47,3 kW: o resto vem do sol.
    expect(linhas(barragem())).toEqual(["Do sol 44,2 kW", "Da bateria 3,1 kW"]);
    // Carregando: todo o consumo vem do sol.
    expect(linhas(barragem({ bat: 40 }))).toEqual(["Do sol 47,3 kW", "Da bateria 0,0 kW"]);
    // Noite: a bateria entrega tudo (nunca mais que o consumo).
    expect(linhas(barragem({ pv: 0, bat: -6, load: 5.4 }))).toEqual(["Do sol 0,0 kW", "Da bateria 5,4 kW"]);
    // Sem leitura da bateria, a tela não inventa a divisão.
    expect(linhas(barragem({ bat: null }))).toEqual([]);
  });

  it("no esquema, carga sem número próprio mostra só o estado", () => {
    // Barragem com bombas e poços ligados: o consumo medido é o total, então nenhuma das duas ganha kW.
    const duas = buildE(barragem({ bomba: { ...barragem().bomba, kw: null } }), "esquema", nav);
    expect([duas.aKw, duas.bKw]).toEqual(["ligadas", "ligados"]);
    // Só as bombas ligadas: o consumo é delas.
    const so = buildE(barragem({ rede: { ...barragem().rede, on: false } }), "esquema", nav);
    expect([so.aKw, so.bKw]).toEqual(["47,3 kW", "desligados"]);
    // Rede sem retorno do contator e sem medição própria.
    expect(buildE(barragem({ rede: { ...barragem().rede, on: null, contactor: null } }), "esquema", nav).bKw).toBe("sem medição");
  });

  it("o dia tem 48 faixas de meia hora", () => {
    const v = buildE(barragem(), "foto", nav) as Record<string, any>;
    expect(v.slots.length).toBe(48);
    expect(v.slots[16].on).toBe("var(--fcarga)"); // 8h: bombas ligadas
    expect(v.slots[25].on).toBe("var(--track)"); // 12h30: paradas
    expect(v.slots[40].on).toBe("var(--sub)"); // 20h: ainda não aconteceu
  });

  it("comandos ficam só de leitura e sem marca de equipamento", () => {
    for (const dados of [barragem(), piscinao()]) {
      const v = buildE(dados, "foto", nav);
      const texto = JSON.stringify(v, (_k, x) => (typeof x === "function" ? undefined : x));
      expect(texto).not.toMatch(/sonoff|waveshare|tasmota|smartlogger|huawei/i);
      expect(texto).not.toContain("—");
      expect(String(v.cmdNota)).toContain("Só leitura");
    }
  });

  it("a regra de carga ligada é a mesma que conta as horas no servidor", () => {
    const servidor = {
      barragem: { a: PUMP_LOADS.barragem.loads.find((l) => l.key === "bombas")!, b: null },
      piscinao: { a: PUMP_LOADS.piscinao.loads.find((l) => l.key === "bomba100")!, b: PUMP_LOADS.piscinao.loads.find((l) => l.key === "pocos")! },
    };
    for (let kw = 0; kw <= 130; kw += 0.5) {
      expect(LIGADA.barragem.a(kw), `barragem ${kw} kW`).toBe(servidor.barragem.a.isOn(kw));
      expect(LIGADA.piscinao.a(kw), `piscinão bomba ${kw} kW`).toBe(servidor.piscinao.a.isOn(kw));
      expect(LIGADA.piscinao.b!(kw), `piscinão poços ${kw} kW`).toBe(servidor.piscinao.b.isOn(kw));
    }
    expect(LIGADA.barragem.b).toBeNull();
  });

  it("escreve horas em horas e minutos", () => {
    expect(hmin(5.75)).toBe("5 h 45 min");
    expect(hmin(0.5)).toBe("30 min");
    expect(hmin(2)).toBe("2 h");
    expect(hmin(1.999)).toBe("2 h");
    expect(hmin(0)).toBe("0 min");
    expect(hmin(null)).toBe("–");
  });
});
