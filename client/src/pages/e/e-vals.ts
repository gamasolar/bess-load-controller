/**
 * Valores das telas "Agora" do front E (foto e esquema, no monitor e no celular) e da barra das demais telas.
 *
 * Os modelos .dc.html desta pasta são a linha E do canvas de design com campos {{ }} no lugar dos números
 * da maquete; esta função devolve esses campos a partir das leituras reais (ver usePlantE.ts). Regras:
 * - nada estimado sem aviso: o que não tem leitura aparece como "sem leitura" ou simplesmente não aparece;
 * - carga "ligada" vem do retorno do contator quando ele está cabeado; senão, do consumo medido;
 * - comandos ficam só de leitura (Fase 1): quem liga e desliga hoje é o controlador na usina, por isso
 *   os botões saem desabilitados e nenhuma função de comando é exposta aqui;
 * - convenção do projeto: não citar a marca do equipamento de automação em texto visível.
 *
 * Função pura (sem React, sem rede): testada em e-vals.test.ts.
 */

export type Contator = "fechado" | "aberto" | "sem leitura" | null;

export interface InvData {
  name: string;
  kw: number | null;
  temp: number | null;
  /** Corrente de cada entrada em uso (A), na ordem. */
  mppt: number[];
  /** Índice da entrada sem corrente com as vizinhas gerando, ou -1. */
  dead: number;
  vdc: number | null;
  idc: number | null;
  acA: number | null;
}

/** Horas de hoje de uma carga, de bess.pumpHours (pela potência consumida). hours = null: sem leitura de hoje. */
export interface PumpLoad {
  label: string;
  hours: number | null;
  starts: number;
  firstOn: number | null;
  lastOff: number | null;
  /** Média dos últimos 30 dias, h/dia (só dias completos, sem hoje). */
  avg30: number | null;
}

export interface PlantData {
  slug: "barragem" | "piscinao";
  name: string;
  now: Date;
  /** Leitura direta da usina recente (segundos). */
  fresh: boolean;
  /** Leitura direta respondendo com o conversor da bateria parado: a bateria desligou. */
  batOff: boolean;
  /** Leituras por equipamento (nuvem) recentes o bastante para aparecer ao lado do total. */
  cloudOk: boolean;
  readAt: Date | null;
  soc: number | null;
  socs: number[];
  units: number;
  floor: number;
  religa: number;
  win: string;
  mode: string;
  /** Planta com controlador que informa a regra, mas sem leitura agora: não mostrar faixa nenhuma. */
  ruleMissing: boolean;
  /** Nome da carga da faixa floor/religa quando não é a carga principal (Piscinão: "Poços"). */
  regraCarga?: string;
  /** Próxima ação de cada carga segundo o controlador da usina ("pumps", "wells"). */
  next: Array<{ key: string; text: string }> | null;
  pv: number | null;
  /** + carrega, − descarrega */
  bat: number | null;
  load: number | null;
  busV: number | null;
  busHz: number | null;
  /** Energia que a bateria ainda entrega (kWh), da leitura direta. */
  availKwh: number | null;
  genKwh: number | null;
  peakKw: number | null;
  soh: string | null;
  invs: InvData[];
  /** Faixas desde a meia-noite, cada uma com stepMin minutos. */
  series: Array<{ pv: number | null; load: number | null; soc: number | null }>;
  stepMin: number;
  /** Carga principal: bombas (Barragem) ou bomba do café (Piscinão). sys = acionada pelo controlador. on = null quando não há como saber. */
  bomba: { name: string; many: boolean; cv: string; sys: boolean; on: boolean | null; kw: number | null; relay: string | null; contactor: Contator; semConsumo?: boolean };
  /** Rede dos poços. on = null quando não há como saber (sem retorno e sem medição própria). */
  /** semConsumo: o contator diz fechado, mas o consumo medido não é o de carga rodando (proteção, boia, chave). */
  /** junto: contator fechado com a carga principal ligada pelo consumo; o total não separa as duas, então não
   *  dá para confirmar que os poços rodam (contator fechado não basta: em 23/12 ficaram parados com ele fechado). */
  rede: { name: string; desc: string; on: boolean | null; kw: number | null; k: string; contactor: Contator; semConsumo?: boolean; junto?: boolean; sys?: boolean };
  loggerOk: boolean;
  alarmCount: number;
  alarmText: string;
  log: Array<{ when: string; what: string; note: string }>;
  /** at = quando a contagem chegou ao navegador (ms). */
  pump: { rule: string; loads: PumpLoad[]; at: number } | null;
}

export interface PlantChip { slug: string; name: string; warn: boolean }
export type Vista = "foto" | "esquema";
export type Secao = "agora" | "historico" | "medicoes" | "equipamentos" | "cameras" | "regras" | "config";

export interface Nav {
  escuro: boolean;
  setEscuro: (v: boolean) => void;
  /** Navega dentro do app, sem recarregar a página. */
  go: (path: string) => void;
  plants: PlantChip[];
}

type Vals = Record<string, unknown>;

/**
 * Carga ligada pelo consumo total da planta (kW), quando não há retorno do contator. Mesma regra que o
 * servidor usa para contar as horas (PUMP_LOADS em server/pump-hours.ts); e-vals.test.ts confere as duas.
 * a = carga principal; b = rede dos poços (null = sem como saber pelo consumo).
 */
export const LIGADA: Record<string, { a: (kw: number) => boolean; b: ((kw: number) => boolean) | null }> = {
  barragem: { a: (kw) => kw >= 30, b: null },
  piscinao: { a: (kw) => kw >= 45, b: (kw) => kw >= 10 && kw < 45 },
};
const OK = "#5BD18B", AVISO = "#F4A433", CRITICO = "#FF8A70", MUDO = "#B7B4B5";

const f = (n: number | null | undefined, d = 1): string =>
  n == null || !Number.isFinite(n) ? "–" : n.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = (t: Date | number | null | undefined): string =>
  t == null ? "–" : new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const pct = (v: number): string => `${Math.round(Math.max(0, Math.min(100, v)) * 100) / 100}%`;

/** 5,75 h vira "5 h 45 min". */
export function hmin(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours)) return "–";
  let h = Math.floor(hours), m = Math.round((hours - h) * 60);
  if (m === 60) { h += 1; m = 0; }
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function link(nav: Nav, href: string): { href: string; go: (ev: Event) => void } {
  return { href, go: (ev: Event) => { ev.preventDefault(); nav.go(href); } };
}

/** Seções do menu, na ordem em que aparecem (barra de cima no monitor, menu de baixo no celular). */
export type SecaoMenu = Exclude<Secao, "config">;

/** Leitura que aparece no topo de celular da tela Agora: hora da leitura e cor do selo. */
export interface TopoVivo { hora: string; cor: string }

/**
 * Barra de cima: logo, plantas, seções e tema. Usada em todas as telas da planta e em Configurações.
 * No celular as seções saem da barra e vão para o menu de baixo (Rodape em e-tela.tsx), que usa a mesma
 * lista `menu`; `vivo` só existe na tela Agora.
 */
export function buildBarra(slug: string, secao: Secao, nav: Nav, vivo?: TopoVivo): Vals {
  const base = `/planta/${slug}`;
  const home = link(nav, base);
  // Trocar de planta mantém a seção aberta.
  const sub = secao === "agora" || secao === "config" ? "" : `/${secao}`;
  const plantas = nav.plants.map((p) => {
    const l = link(nav, `/planta/${p.slug}${sub}`);
    const on = p.slug === slug;
    return { nome: p.name, href: l.href, go: l.go, cur: on ? "page" : "false", on: on ? "on" : "", dot: p.warn ? AVISO : OK };
  });
  const itens: Array<[SecaoMenu, string, string]> = [
    ["agora", "Agora", base], ["historico", "Histórico", `${base}/historico`], ["medicoes", "Medições", `${base}/medicoes`],
    ["equipamentos", "Equipamentos", `${base}/equipamentos`], ["cameras", "Câmeras", `${base}/cameras`], ["regras", "Regras", `${base}/regras`],
  ];
  const menu = itens.map(([id, nome, href]) => {
    const l = link(nav, href);
    // `curto` é o nome que cabe no menu de baixo do celular (seis itens na largura da tela).
    // `aviso`: a planta tem alarme ativo; os alarmes ficam no Histórico, e o menu de baixo marca esse item.
    const aviso = id === "historico" && !!nav.plants.find((x) => x.slug === slug)?.warn;
    return { id, nome, curto: id === "equipamentos" ? "Equip." : nome, aviso, href: l.href, go: l.go, cur: id === secao ? "page" : "false", on: id === secao ? "on" : "" };
  });
  return {
    tema: nav.escuro ? "dk" : "", claro: !nav.escuro, escuro: nav.escuro,
    homeHref: home.href, goHome: home.go, plantas, menu,
    temHora: !!vivo, hora: vivo?.hora ?? "", seloCor: vivo?.cor ?? "transparent",
    pClaro: String(!nav.escuro), pEscuro: String(nav.escuro), onClaro: nav.escuro ? "" : "on", onEscuro: nav.escuro ? "on" : "",
    temaClaro: () => nav.setEscuro(false), temaEscuro: () => nav.setEscuro(true),
  };
}

// ── Foto de cada planta: marcadores e linhas de energia, em posições fixas sobre a imagem ──
type Papel = "sol" | "bat" | "carga" | "neutro" | "verde";
const COR: Record<Papel, string> = { sol: "#F4A433", bat: "#3CCFB4", carga: "#7DB0FF", neutro: "#CFCCCD", verde: "#5BD18B" };
/** k: a leitura que o marcador mostra no celular (sol, bateria, carga principal, poços). Sem k, só o nome. */
interface Pin { pos: string; papel: Papel; nome: string; vivo: boolean; k?: "pv" | "bat" | "a" | "b" }
/** de: o que precisa ter potência para a linha andar (a = carga principal, b = rede dos poços). */
interface Fluxo { d: string; papel: Papel; de: "sol" | "bat" | "a" | "b" }
interface Arte { foto: string; mini: string; alt: string; fotoPos: string; pins: Pin[]; pinsCel: Pin[]; fluxos: Fluxo[] }

const COLUNA = "flex-direction: column; align-items: flex-end; gap: 6px";
const ARTE: Record<string, Arte> = {
  barragem: {
    foto: "/e/barragem.webp", mini: "/e/barragem-mini.webp", fotoPos: "100% 50%",
    alt: "Vista aérea da usina da Barragem: placas solares, bateria e casa de bombas",
    pins: [
      { pos: "right: 60.9%; top: 20%; flex-direction: row-reverse", papel: "sol", nome: "Placas", vivo: true },
      { pos: "left: 67.7%; top: 27.6%", papel: "bat", nome: "Bateria", vivo: true },
      { pos: `right: 31%; top: 35.1%; ${COLUNA}`, papel: "sol", nome: "Inversores", vivo: true },
      { pos: `right: 4.4%; top: 34.3%; ${COLUNA}`, papel: "carga", nome: "Bombas", vivo: true },
      { pos: "right: 0.9%; top: 14.8%; flex-direction: row-reverse", papel: "neutro", nome: "Reservatório", vivo: false },
      { pos: "left: 41%; top: 86%", papel: "carga", nome: "Poços", vivo: true },
    ],
    pinsCel: [
      { pos: "left: 19.6%; top: 5.5%", papel: "sol", nome: "Placas", vivo: true, k: "pv" },
      { pos: "right: 39%; top: 24%; flex-direction: row-reverse", papel: "bat", nome: "Bateria", vivo: true, k: "bat" },
      { pos: "right: 4.5%; top: 29%; flex-direction: row-reverse", papel: "carga", nome: "Bombas", vivo: true, k: "a" },
      { pos: "left: 20%; top: 80.5%", papel: "carga", nome: "Poços", vivo: true, k: "b" },
    ],
    fluxos: [
      { d: "M 400 170 Q 560 150 672 205", papel: "sol", de: "sol" },
      { d: "M 688 178 Q 700 190 684 202", papel: "bat", de: "bat" },
      { d: "M 690 210 Q 830 245 940 203", papel: "carga", de: "a" },
      { d: "M 670 218 Q 560 420 428 492", papel: "carga", de: "b" },
    ],
  },
  piscinao: {
    foto: "/e/piscinao.webp", mini: "/e/piscinao-mini.webp", fotoPos: "50% 50%",
    alt: "Vista aérea do Piscinão: dois reservatórios, usina solar, baterias e a lavoura de café ao redor",
    pins: [
      { pos: "right: 9.2%; top: 13.5%; flex-direction: row-reverse", papel: "verde", nome: "Lavoura de café", vivo: false },
      { pos: "left: 67.7%; top: 41.3%", papel: "neutro", nome: "Piscinões", vivo: false },
      { pos: "right: 65.7%; top: 42.4%; flex-direction: row-reverse", papel: "carga", nome: "Bomba do café", vivo: true },
      { pos: "left: 40.2%; top: 55.2%", papel: "bat", nome: "Baterias", vivo: true },
      { pos: "right: 63.2%; top: 69.7%; flex-direction: row-reverse", papel: "sol", nome: "Inversores", vivo: true },
    ],
    pinsCel: [
      { pos: "right: 26%; top: 40.5%; flex-direction: row-reverse", papel: "neutro", nome: "Piscinões", vivo: false },
      { pos: "right: 70.5%; top: 39%; flex-direction: row-reverse", papel: "carga", nome: "Bomba", vivo: true, k: "a" },
      { pos: "left: 37%; top: 52.5%", papel: "bat", nome: "Baterias", vivo: true, k: "bat" },
      { pos: "left: 32%; top: 68%", papel: "sol", nome: "Inversores", vivo: true, k: "pv" },
    ],
    fluxos: [
      { d: "M 480 366 Q 420 410 362 410", papel: "sol", de: "sol" },
      { d: "M 410 330 Q 380 372 364 402", papel: "bat", de: "bat" },
      { d: "M 350 402 Q 290 340 332 268", papel: "carga", de: "a" },
    ],
  },
};

const linha = (r: string, v: string, amostra = "") => ({ r, v, temCor: amostra !== "", amostra });
const semAnel = { num: "–", uni: "sem leitura", cor: "var(--ink3)", anel: "var(--track)" };

/** Trechos seguidos em que a carga principal esteve ligada hoje, em % do dia, pela série de consumo. */
function trechos(d: PlantData): Array<{ l: string; w: string }> {
  const on = LIGADA[d.slug]?.a, n = d.series.length, out: Array<{ l: string; w: string }> = [];
  if (!on || n === 0) return out;
  let ini = -1;
  for (let i = 0; i <= n; i++) {
    const lig = i < n && d.series[i].load != null && on(d.series[i].load as number);
    if (lig && ini < 0) ini = i;
    if (!lig && ini >= 0) { out.push({ l: pct((ini / n) * 100), w: pct(((i - ini) / n) * 100) }); ini = -1; }
  }
  return out;
}

function irrigacao(d: PlantData): Vals {
  const main = d.pump?.loads[0];
  if (!d.pump || !main) {
    return { carga: "", tempo: "–", peso: 400, cor: "var(--ink3)", legenda: "sem leitura das horas de hoje", faixas: [], fatos: [], temNota: false, nota: "" };
  }
  // Dia sem leitura não é dia sem irrigação: sem as horas de hoje, a tela mostra que não sabe.
  const semHoje = main.hours == null;
  const n = main.starts;
  const partidas = semHoje ? "sem leitura de hoje até agora" : n === 0 || main.firstOn == null ? "ainda não ligou hoje"
    : `${n === 1 ? "1 partida" : `${n} partidas`} · das ${hm(main.firstOn)} às ${hm(main.lastOff ?? d.now)}`;
  // Contagem guardada no navegador há mais de 15 min (sem conexão): avisa desde quando.
  const parada = d.now.getTime() - d.pump.at > 15 * 60_000;
  const legenda = parada ? `sem atualização desde as ${hm(d.pump.at)} · ${partidas}` : partidas;
  const fatos = [
    { r: "Partidas", v: semHoje ? "–" : String(n) },
    { r: "Média de 30 dias", v: main.avg30 == null ? "–" : `${f(main.avg30)} h` },
    { r: "Medido por", v: "consumo" },
    ...d.pump.loads.slice(1).map((o) => ({ r: `${o.label}, hoje`, v: o.hours == null ? "–" : hmin(o.hours) })),
  ];
  return {
    carga: main.label, tempo: semHoje ? "–" : hmin(main.hours), peso: semHoje ? 400 : 600,
    cor: semHoje ? "var(--ink3)" : n === 0 ? "var(--ink2)" : "var(--carga)", legenda, faixas: trechos(d), fatos,
    temNota: d.pump.rule !== "", nota: `Pelo consumo medido: ${d.pump.rule}.`,
  };
}

/** "a bomba do café", "as bombas". */
const artigo = (A: PlantData["bomba"]) => `${A.many ? "as" : "a"} ${A.name.charAt(0).toLowerCase()}${A.name.slice(1)}`;

function cargas(d: PlantData, recente: boolean): Vals[] {
  const A = d.bomba, R = d.rede;
  const prox = (k: string) => d.next?.find((x) => x.key === k)?.text ?? "";
  const manual = d.mode === "MANUAL";
  const chip = { modo: manual ? "Manual" : "Automático", modoBg: manual ? AVISO : "var(--track)", modoCor: manual ? "#252324" : "var(--ink2)" };
  // Sem leitura da regra do controlador, o modo não é o do banco do painel: a tela esconde o modo e diz que não sabe.
  // Planta com controlador: alguma carga é ligada e desligada por ele (Barragem: bombas e poços; Piscinão: poços).
  const ctl = A.sys || !!R.sys;
  const temModo = ctl && !d.ruleMissing;
  const semRegra = ctl && d.ruleMissing ? "Sem leitura recente da regra do controlador da usina." : "";
  const fonte = (c: Contator, relay: string | null) => (c ? ` · contator ${c}` : relay ? ` · relé ${relay}` : " · pelo consumo");
  const aTxt = A.on === true && A.semConsumo ? `Contator fechado, sem consumo ${A.many ? "das bombas" : "da bomba"}`
    : A.on === true ? (A.many ? "Ligadas" : "Ligada") + fonte(A.contactor, A.sys ? A.relay : null)
    : A.on === false ? (A.many ? "Desligadas" : "Desligada") + fonte(A.contactor, A.sys ? A.relay : null)
    : "Sem leitura do consumo";
  const aProx = !A.sys ? "Operada em campo, sem comando pelo painel." : semRegra || prox("pumps");
  // Lista do celular: etiqueta com o estado lido, a origem da leitura embaixo e a cor da etiqueta no ícone.
  const tom = (on: boolean | null, sem: boolean, incerto = false) => {
    const t = !recente || on !== true || incerto ? ["var(--mudo)", "var(--ink2)"] : sem ? ["var(--avbg)", "var(--aviso)"] : ["var(--okbg)", "var(--ok)"];
    return { chipBg: t[0], chipCor: t[1], icBg: t[0], icCor: t[1] };
  };
  const origem = (c: Contator, relay: string | null) => (c ? `Contator ${c}` : relay ? `Relé ${relay}` : "Pelo consumo medido");
  const lista = (chipTxt: string, det: string) => ({ chip: recente ? chipTxt : "Sem leitura", det: recente ? det : "", temDet: recente && det !== "" });
  const aLista = A.on === true && A.semConsumo ? lista("Sem consumo", `Contator fechado, sem consumo ${A.many ? "das bombas" : "da bomba"}`)
    : A.on === true ? lista(A.many ? "Ligadas" : "Ligada", origem(A.contactor, A.sys ? A.relay : null))
    : A.on === false ? lista(A.many ? "Desligadas" : "Desligada", origem(A.contactor, A.sys ? A.relay : null))
    : lista("Sem leitura", "Sem leitura do consumo");
  const a = {
    nome: `${A.name} ${A.cv}`.trim(),
    estado: recente ? aTxt : "Sem leitura recente",
    cor: recente && A.on === true ? (A.semConsumo ? AVISO : "var(--ok)") : "var(--ink2)",
    temModo: temModo && A.sys, ...chip, botoes: A.sys, temProx: aProx !== "", prox: aProx,
    ...aLista, ...tom(A.on, !!A.semConsumo), ehBomba: true, ehPoco: false,
  };
  const rTxt = R.on === true && R.semConsumo ? "Contator fechado, sem consumo dos poços"
    : R.on === true && R.junto ? `Contator fechado · consumo junto com ${artigo(A)}, sem como confirmar`
    : R.on === true ? "Ligada" + fonte(R.contactor, null) : R.on === false ? "Desligada" + fonte(R.contactor, null) : "Sem medição própria e sem retorno do contator";
  // "Ligados" na frase do controlador é o comando dele; quando o consumo não confirma, a frase diz isso.
  const doCtl = (t: string) => t.replace(/^Ligad([oa])s\./, "O controlador mantém ligad$1s.");
  const rProx0 = !R.sys ? "Operada em campo, sem comando pelo painel." : semRegra || prox("wells");
  const rProx = R.on === true && (R.semConsumo || R.junto) ? doCtl(rProx0) : rProx0;
  const rLista = R.on === true && R.semConsumo ? lista("Sem consumo", "Contator fechado, sem consumo dos poços")
    : R.on === true && R.junto ? lista("Contator fechado", `Consumo junto com ${artigo(A)}, sem como confirmar`)
    : R.on === true ? lista("Ligada", origem(R.contactor, null))
    : R.on === false ? lista("Desligada", origem(R.contactor, null))
    : lista("Sem leitura", "Sem medição própria e sem retorno do contator");
  const r = {
    nome: R.name,
    estado: recente ? rTxt : "Sem leitura recente",
    cor: recente && R.on === true && !R.junto ? (R.semConsumo ? AVISO : "var(--ok)") : "var(--ink2)",
    temModo: temModo && !!R.sys, ...chip, botoes: !!R.sys, temProx: rProx !== "", prox: rProx,
    ...rLista, ...tom(R.on, !!R.semConsumo, !!R.junto), ehBomba: false, ehPoco: true,
  };
  return A.sys ? [a, r] : [r, a];
}

/** Faixas de meia hora do dia: sol (altura relativa ao pico), carga da bateria e carga principal ligada. */
function dia(d: PlantData): { slots: Vals[]; pico: number } {
  const ligada = LIGADA[d.slug]?.a ?? (() => false);
  const per = Math.max(1, Math.round(30 / Math.max(1, d.stepMin)));
  const pico = d.series.reduce((m, p) => Math.max(m, p.pv ?? 0), 0);
  const slots: Vals[] = [];
  for (let i = 0; i < 48; i++) {
    const g = d.series.slice(i * per, (i + 1) * per);
    const media = (k: "pv" | "load" | "soc"): number | null => {
      const v = g.map((p) => p[k]).filter((x): x is number => x != null);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    const pv = media("pv"), soc = media("soc"), load = media("load");
    slots.push({
      pv: pv == null || pico <= 0 ? "0%" : pct(Math.max(1, (pv / pico) * 100)),
      soc: soc == null ? "0%" : pct(soc),
      // Sem leitura do consumo na faixa, ela fica apagada: não é o mesmo que carga desligada.
      on: load == null ? "var(--sub)" : ligada(load) ? "var(--fcarga)" : "var(--track)",
    });
  }
  return { slots, pico };
}

export function buildE(d: PlantData, vista: Vista, nav: Nav): Vals {
  const base = `/planta/${d.slug}`;
  const art = ARTE[d.slug] ?? ARTE.barragem;
  const A = d.bomba, R = d.rede;
  const lFoto = link(nav, base), lEsq = link(nav, `${base}/esquema`), lHist = link(nav, `${base}/historico`);

  // Leitura direta vale por segundos; a nuvem chega a cada ~15 min. Passou de 20 min, a tela não afirma nada.
  const idadeMin = d.readAt ? Math.max(0, (d.now.getTime() - d.readAt.getTime()) / 60_000) : null;
  const recente = d.fresh || (idadeMin != null && idadeMin <= 20);
  const pv = recente ? d.pv : null, bat = recente ? d.bat : null, load = recente ? d.load : null, soc = recente ? d.soc : null;
  const solOn = (pv ?? 0) > 0.5, batDesc = (bat ?? 0) < -0.5, batCarga = (bat ?? 0) > 0.5;
  // Ligada = puxando energia. Contator fechado sem consumo não anima fluxo nem entra como "ligada".
  // Contator dos poços fechado com a carga principal ligada: o consumo não confirma os poços, a tela não os dá como ligados.
  const aOn = recente && A.on === true && !A.semConsumo, bOn = recente && R.on === true && !R.semConsumo && !R.junto;
  const bJunto = recente && R.on === true && !!R.junto;
  const aSem = recente && A.on === true && !!A.semConsumo, bSem = recente && R.on === true && !!R.semConsumo;
  const batOff = d.fresh && d.batOff;
  const ctl = A.sys || !!R.sys;
  const temRegra = ctl && !d.ruleMissing;

  const ligadas: string[] = [];
  if (aOn) ligadas.push(A.name);
  if (bOn) ligadas.push(ligadas.length ? R.name.toLowerCase() : R.name);
  // Só afirma o que foi lido: carga sem leitura não entra como desligada.
  const semTxt = bSem ? "Contator dos poços fechado, mas sem consumo." : aSem ? `Contator ${A.many ? "das bombas" : "da bomba"} fechado, mas sem consumo.`
    : bJunto ? "Contator dos poços fechado." : "";
  const cargaTxt = semTxt ? (ligadas.length > 0 ? `${ligadas.join(" e ")} ${ligadas.length > 1 || (aOn && A.many) ? "ligadas" : "ligada"}. ${semTxt}` : semTxt)
    : ligadas.length > 0 ? `${ligadas.join(" e ")} ${ligadas.length > 1 || (aOn && A.many) ? "ligadas" : "ligada"}.`
    : A.on == null ? "Sem leitura do consumo."
    : R.on === false ? "Cargas desligadas."
    : `${A.name} ${A.many ? "desligadas" : "desligada"}.`;
  const batNome = d.units > 1 ? "Baterias" : "Bateria";
  const batEstado = batOff ? (d.units > 1 ? "desligadas" : "desligada") : bat == null ? "sem leitura" : batCarga ? "carregando" : batDesc ? "descarregando" : "em repouso";
  const batTxt = soc == null ? "" : ` ${batNome} em ${Math.round(soc)}%${batCarga ? ", carregando" : batDesc ? ", descarregando" : ""}.`;
  const titulo = !recente ? "Sem leitura recente da usina."
    : batOff ? `${batNome} ${batEstado}${soc == null ? "" : `, com ${Math.round(soc)}% de carga`}.`
    : cargaTxt + batTxt;

  const diaMes = d.readAt ? d.readAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "";
  const fonte = d.fresh ? "leitura direta" : "leitura da nuvem";
  const idade = idadeMin == null ? "" : idadeMin < 90 ? `${Math.round(idadeMin)} min` : `${Math.round(idadeMin / 60)} h`;
  const selo = batOff ? `${batNome} ${batEstado} · leitura das ${hm(d.readAt)}` : d.fresh ? `Ao vivo · leitura das ${hm(d.readAt)}` : recente ? `Leitura da nuvem das ${hm(d.readAt)}` : d.readAt ? `Sem leitura há ${idade}` : "Sem leitura";

  const anda: Record<Fluxo["de"], boolean> = { sol: solOn, bat: batDesc || batCarga, a: aOn, b: bOn };
  // O consumo medido é o total da planta: sem número próprio da carga, a tela diz só o estado.
  const kw = (v: number | null, on: boolean | null, many: boolean) => (v != null ? `${f(v)} kW` : on === true ? (many ? "ligadas" : "ligada") : on === false ? (many ? "desligadas" : "desligada") : "sem medição");
  const aKw = !recente ? "sem leitura" : A.semConsumo ? "sem consumo" : kw(A.kw, A.on, A.many);
  const bKw = !recente ? "sem leitura" : R.semConsumo ? "sem consumo" : R.junto && R.on === true ? "contator fechado" : R.kw != null ? `${f(R.kw)} kW` : R.on === true ? "ligados" : R.on === false ? "desligados" : "sem medição";
  // Marcador no celular: o nome e, só com leitura recente e estado conhecido, o valor lido.
  const pinVal = (k: Pin["k"]): string =>
    !recente || !k ? ""
    : k === "pv" ? (pv == null ? "" : `${f(pv, 0)} kW`)
    : k === "bat" ? (soc == null ? "" : `${Math.round(soc)}%`)
    : k === "a" ? (A.on == null ? "" : !A.semConsumo && A.kw != null ? `${f(A.kw, 0)} kW` : aKw)
    : R.on == null ? "" : !R.semConsumo && !R.junto && R.kw != null ? `${f(R.kw, 0)} kW` : bKw;
  const pin = (p: Pin) => {
    const val = pinVal(p.k);
    return { pos: p.pos, cor: COR[p.papel], nome: p.nome, cls: p.vivo && recente ? "dt" : "", val, temVal: val !== "", tagCls: val !== "" ? "tag" : "tag so", aria: `${p.nome}${val ? `: ${val}` : ""}. Abrir o esquema elétrico` };
  };

  // Mostradores: só linhas com valor lido.
  const pico = Math.max(d.peakKw ?? 0, pv ?? 0);
  const inversores = {
    titulo: "Inversores",
    lado: d.invs.length ? `${d.invs.length} ${d.invs.length === 1 ? "unidade" : "unidades"}` : "",
    aria: pv == null ? "Inversores, sem leitura" : `Inversores gerando ${f(pv)} quilowatts`,
    ...(pv == null ? semAnel : { num: f(pv), uni: "kW", cor: "var(--sol)", anel: pico > 0 ? `conic-gradient(var(--fsol) ${pct((pv / pico) * 100)}, var(--track) 0)` : "var(--track)" }),
    linhas: [
      ...(recente && d.cloudOk ? d.invs.filter((i) => i.kw != null).map((i) => linha(i.name, `${f(i.kw)} kW`)) : []),
      ...(d.genKwh != null ? [linha("Gerado hoje", `${f(d.genKwh, 0)} kWh`)] : []),
    ],
    temRodape: true,
    rodape: pv == null ? "Sem leitura recente dos inversores." : pico > 0 ? `Anel em relação ao pico de hoje, ${f(pico)} kW.` : "Sem geração hoje até agora.",
  };
  const regraJanela = d.win === "00:00 às 24:00" ? "o dia todo" : `das ${d.win}`;
  const regraTxt = !ctl ? "Nesta planta não há regra automática: as cargas são ligadas em campo."
    : d.ruleMissing ? "Sem leitura recente da regra do controlador da usina."
    : `${d.regraCarga ?? A.name} ligam em ${d.religa}% e param em ${d.floor}%, ${regraJanela}.`;
  const bateria = {
    titulo: batNome, lado: bat == null ? "" : batEstado,
    aria: soc == null ? `${batNome}, sem leitura` : `${batNome} com ${Math.round(soc)} por cento de carga`,
    ...(soc == null ? semAnel : { num: String(Math.round(soc)), uni: "% de carga", cor: "var(--bat)", anel: `conic-gradient(var(--fbat) ${pct(soc)}, var(--track) 0)` }),
    linhas: [
      ...(bat != null ? [linha("Potência", `${f(Math.abs(bat))} kW`)] : []),
      ...(recente && d.cloudOk && d.units > 1 ? d.socs.map((s, i) => linha(`Bateria ${i + 1}`, `${Math.round(s)}%`)) : []),
      ...(recente && d.availKwh != null ? [linha("Disponível", `${f(d.availKwh, 0)} kWh`)] : []),
      ...(d.soh ? [linha("Saúde", d.soh)] : []),
    ],
    temRodape: true, rodape: regraTxt,
  };
  // Microrrede isolada: o que a bateria entrega é parte do consumo; o resto vem do sol.
  const daBat = load != null && bat != null ? Math.min(load, Math.max(0, -bat)) : null;
  const doSol = load != null && daBat != null ? load - daBat : null;
  const consumo = {
    titulo: "Consumo", lado: "total da planta",
    aria: load == null ? "Consumo, sem leitura" : `Consumo de ${f(load)} quilowatts`,
    ...(load == null ? semAnel : { num: f(load), uni: "kW", cor: "var(--carga)", anel: load > 0 && doSol != null ? `conic-gradient(var(--fsol) ${pct((doSol / load) * 100)}, var(--fbat) 0)` : "var(--track)" }),
    linhas: load == null || doSol == null || daBat == null ? [] : [linha("Do sol", `${f(doSol)} kW`, "var(--fsol)"), linha("Da bateria", `${f(daBat)} kW`, "var(--fbat)")],
    temRodape: load == null, rodape: "Sem leitura recente do consumo.",
  };

  const { slots, pico: picoDia } = dia(d);
  const kaNome = A.sys ? "K1" : "Chave";
  const placasSub = pv == null ? "sem leitura" : solOn ? "gerando" : "sem geração";
  // Energia agora (celular): três anéis e o caminho da energia. O caminho só anda com potência lida:
  // sol para a bateria (carregando), bateria para o consumo (descarregando) e, por cima, sol para o consumo.
  const fx = {
    aria: `Energia agora. Sol: ${pv == null ? "sem leitura" : `${f(pv)} quilowatts`}. ${batNome}: ${soc == null ? "sem leitura" : `${Math.round(soc)} por cento`}${bat == null ? "" : `, ${batEstado}`}. Consumo: ${load == null ? "sem leitura" : `${f(load)} quilowatts`}.`,
    arcoCls: solOn && (doSol ?? 0) > 0.5 ? "on" : "",
    l1Cls: solOn && batCarga && !batOff ? "on" : "",
    l2Cls: batDesc && !batOff ? "on" : "",
    sol: { v: pv == null ? "–" : f(pv, 0), u: pv == null ? "" : "kW", cor: pv == null ? "var(--ink3)" : "var(--sol)", anel: inversores.anel, sub: placasSub },
    bat: {
      nome: batNome, v: soc == null ? "–" : String(Math.round(soc)), u: soc == null ? "" : "%",
      cor: soc == null || batOff ? "var(--ink3)" : "var(--bat)",
      anel: soc == null ? "var(--track)" : `conic-gradient(${batOff ? "var(--ink3)" : "var(--fbat)"} ${pct(soc)}, var(--track) 0)`,
      sub: batEstado, sub2: bat != null && (batCarga || batDesc) && !batOff ? `${f(Math.abs(bat))} kW` : "",
    },
    carga: { v: load == null ? "–" : f(load, 0), u: load == null ? "" : "kW", cor: load == null ? "var(--ink3)" : "var(--carga)", anel: consumo.anel, sub: load == null ? "sem leitura" : "total" },
  };
  const manual = d.mode === "MANUAL";

  return {
    ...buildBarra(d.slug, "agora", nav),
    kicker: d.readAt ? `${d.name} · ${fonte} · ${diaMes} às ${hm(d.readAt)}` : `${d.name} · sem leitura`,
    kickerCel: d.readAt ? `${diaMes} às ${hm(d.readAt)} · ${fonte}` : "sem leitura",
    titulo, hora: hm(d.readAt), selo, seloCor: batOff ? CRITICO : d.fresh ? OK : AVISO,
    fotoHref: lFoto.href, goFoto: lFoto.go, fotoCur: vista === "foto" ? "page" : "false", fotoOn: vista === "foto" ? "on" : "",
    esqHref: lEsq.href, goEsq: lEsq.go, esqCur: vista === "esquema" ? "page" : "false", esqOn: vista === "esquema" ? "on" : "",
    histHref: lHist.href, goHist: lHist.go,
    temAlarme: d.alarmCount > 0, alarmeRot: d.alarmCount === 1 ? "1 alarme ativo:" : `${d.alarmCount} alarmes ativos:`, alarmeTxt: d.alarmText,
    foto: art.foto, fotoMini: art.mini, fotoAlt: art.alt, fotoPos: art.fotoPos,
    flows: art.fluxos.map((x) => ({ d: x.d, cor: COR[x.papel], cls: anda[x.de] ? "fe" : "fe off" })),
    pins: art.pins.map(pin), pinsCel: art.pinsCel.map(pin),
    irr: irrigacao(d),
    cargas: cargas(d, recente),
    cmdNota: ctl
      ? `Só leitura. Quem liga e desliga ${A.sys ? "hoje" : "a rede dos poços"} é o controlador da usina; o comando pelo painel entra na próxima fase.${A.sys ? "" : ` ${A.name} é operada em campo.`}`
      : "Só leitura. Nesta planta as cargas são ligadas em campo.",
    mostradores: [inversores, bateria, consumo], soBateria: [bateria],
    fx,
    temModoGeral: temRegra, modo: manual ? "Manual" : "Automático", modoBg: manual ? AVISO : "var(--track)", modoCor: manual ? "#252324" : "var(--ink2)",
    slots,
    diaLado: `média a cada 30 min · ${d.fresh ? "leitura direta" : "nuvem"}`,
    diaSolRot: picoDia > 0 ? `Sol, até ${f(picoDia, 0)} kW` : "Sol",
    diaCargaRot: A.name,
    diaNota: `O que aconteceu hoje, até a última leitura. ${A.name}: faixa marcada pelo consumo medido.`,
    eventos: d.log.map((l) => ({ h: l.when, t: l.note ? `${l.what} (${l.note})` : l.what })), semEventos: d.log.length === 0,

    // Esquema unifilar
    esqAria: `Esquema elétrico unifilar: ${d.name}`, esqTitulo: `Unifilar: ${d.name}`,
    solOn, batDesc, batCarga, aOn, bOn,
    placasSub,
    invKw: pv == null ? "–" : `${f(pv, pv >= 100 ? 0 : 1)} kW`,
    invN: d.invs.length ? `${d.invs.length} ${d.invs.length === 1 ? "unidade" : "unidades"}` : "inversores",
    busV: d.busV == null || !recente ? "– V" : `${f(d.busV, 0)} V`,
    busHz: d.busHz == null || !recente ? "– Hz" : `${f(d.busHz, 1)} Hz`,
    batNome: d.units > 1 ? `Baterias (${d.units} BESS)` : "Bateria (BESS)", batCurto: batNome, batEstado,
    batSoc: soc == null ? "–" : `${Math.round(soc)}%`,
    batKw: bat == null ? "" : `${f(Math.abs(bat))} kW`,
    batLinha: bat == null ? "sem leitura" : `${f(Math.abs(bat))} kW, ${batCarga ? "carga" : batDesc ? "descarga" : "repouso"}`,
    batSub: [recente && d.availKwh != null ? `${f(d.availKwh, 0)} kWh disponíveis` : "", d.soh ? `saúde ${d.soh}` : ""].filter((x) => x !== "").join(" · ") || "capacidade sem leitura",
    batLarg: pct(soc ?? 0),
    batMarcas: temRegra ? [{ l: pct(d.floor) }, { l: pct(d.religa) }] : [],
    regraTxt,
    kaNome, kaEstado: !A.sys ? "em campo" : A.contactor ?? A.relay ?? "sem retorno", kaCor: A.sys && (A.contactor ?? A.relay) === "fechado" ? OK : MUDO,
    kbNome: R.k, kbEstado: R.contactor ?? "sem retorno", kbCor: R.contactor === "fechado" ? OK : MUDO,
    // No esquema do celular, número fica grande numa linha; estado em texto fica menor e pode quebrar.
    aNome: A.name, aKw, aKwCls: /\d/.test(aKw) ? "vn" : "vt", aSub: A.cv,
    bNome: "Poços", bKw, bKwCls: /\d/.test(bKw) ? "vn" : "vt", bSub: R.desc,
    loggerSub: d.loggerOk ? `lê inversores e bateria · última leitura ${hm(d.readAt)}` : "sem leitura direta agora · valores da nuvem",
    releSub: A.sys && A.relay != null ? `aciona ${kaNome} · relé ${A.relay}${A.contactor ? ` · contator ${A.contactor}` : ""}`
      : !A.sys && R.sys ? `aciona ${R.k} (rede dos poços) · contator ${R.contactor ?? "sem retorno"}`
      : "sem relé supervisionado nesta planta",
    ctrlSub: !ctl ? "nesta planta as cargas são ligadas em campo" : d.ruleMissing ? "sem leitura recente da regra" : `modo ${d.mode === "MANUAL" ? "manual" : "automático"} · decide na usina, sem depender da internet`,
  };
}
