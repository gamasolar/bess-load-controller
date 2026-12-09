/**
 * Valores da "Cena única" (canvas "BESS Gama Solar: novo front na palma da mão", página Cena única).
 *
 * É a mesma lógica do renderVals() do canvas, com os números de exemplo trocados pelos reais. Regras:
 * - nada estimado sem aviso: o que não é medido aparece como "sem medição" (corrente da bomba, da
 *   bateria e da rede aérea; temperatura da bateria; energia na bomba);
 * - a bomba está "ligada" pelo consumo medido (o relé da Barragem ainda não está no contator);
 * - comandos ficam só de leitura (Fase 1): quem comanda hoje é o controlador na planta.
 */

export type Sel = "sol" | "inv" | "bat" | "bomba" | "rede" | "ctrl" | "agua" | "cam";
export type Layer = "pot" | "ele" | "est" | "ala";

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

export interface PlantData {
  slug: "barragem" | "piscinao";
  name: string;
  fresh: boolean;
  readAt: Date | null;
  soc: number | null;
  socs: number[];
  units: number;
  floor: number;
  religa: number;
  win: string;
  mode: string;
  /** Regra lida do controlador da usina (Pi). Quando presente, substitui a frase do bess_config. */
  ruleText?: string | null;
  /** Planta com controlador que informa a regra, mas sem leitura agora: não mostrar faixa nenhuma. */
  ruleMissing?: boolean;
  /** Próxima ação das bombas segundo o controlador (substitui o "faltam X pontos para desligar"). */
  pumpsNext?: string | null;
  pv: number | null;
  /** + carrega, − descarrega */
  bat: number | null;
  load: number | null;
  busV: number | null;
  busHz: number | null;
  genKwh: number | null;
  peakKw: number | null;
  soh: string | null;
  chargedKwh: number | null;
  dischargedKwh: number | null;
  invs: InvData[];
  series: Array<{ pv: number | null; load: number | null }>;
  /** Bombas (Barragem) ou bomba do café (Piscinão). */
  bomba: { name: string; many: boolean; n: number; cv: string; sys: boolean; on: boolean; kw: number | null; relay: string | null; todaySec: number | null; /** Retorno do contator K1 (DI1), quando cabeado. */ contactor?: "fechado" | "aberto" | "sem leitura" | null };
  rede: { name: string; desc: string; measured: boolean; on: boolean | null; kw: number | null; k: string; note: string; /** Retorno do contator da rede (entrada do relé), quando cabeado. */ contactor?: "fechado" | "aberto" | "sem leitura" | null };
  loggerOk: boolean;
  warnAt: Sel | null;
  warnTag: string;
  alarmCount: number;
  log: Array<{ when: string; what: string; note: string }>;
  camSrc: string;
  camHref: string;
}

export interface PlantChip { slug: string; name: string; soc: number | null; warn: boolean }

export interface UiState { sel: Sel; layer: Layer }

const f = (n: number | null | undefined, d = 1) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const kw = (n: number | null | undefined) => (n == null ? "—" : f(n) + " kW");
const SEM = "sem medição";

/** Mesmas posições de luz do canvas, uma por equipamento (centro do botão invisível de cada um). */
const SPOT: Record<string, Partial<Record<Sel, string>>> = {
  barragem: { sol: "120px 83px", inv: "267px 114px", ctrl: "185px 204px", bat: "55px 218px", bomba: "174px 312px", rede: "283px 308px" },
  piscinao: { sol: "120px 83px", inv: "267px 114px", ctrl: "185px 204px", bat: "65px 219px", bomba: "174px 312px", rede: "283px 308px" },
};

export function buildCena(d: PlantData, plants: PlantChip[], ui: UiState, set: (p: Partial<UiState>) => void, go: (slug: string) => void, full: boolean) {
  const s = d.slug, B = d.bomba, R = d.rede, lay = ui.layer, sel = ui.sel;
  const line = "var(--line)", brand = "var(--brand)";
  const pOn = B.on, field = !B.sys, rOn = R.on === true;
  const pv = d.pv, pk = pOn ? B.kw : 0, rk = rOn ? R.kw : 0, load = d.load, bat = d.bat;
  const chg = (bat ?? 0) > 0.3, dis = (bat ?? 0) < -0.3, flow = bat == null ? "sem leitura" : chg ? "carregando " + f(bat) + " kW" : dis ? "descarregando " + f(-bat) + " kW" : "em repouso";
  // Autonomia até o corte, com a capacidade medida em campo: 1,75 kWh por ponto de SOC por unidade.
  const reach = (load ?? 0) > 2 && d.soc != null ? (Math.max(0, d.soc - d.floor) * 1.75 * Math.max(1, d.units)) / (load as number) : null;
  const hm = reach === null ? "> 24 h" : reach > 24 ? "> 24 h" : Math.floor(reach) + " h " + String(Math.round((reach % 1) * 60)).padStart(2, "0");
  const keys = plants.map((p) => p.slug), idx = Math.max(0, keys.indexOf(s));
  const swap = (by: number) => () => go(keys[(idx + by + keys.length) % keys.length]);
  const pick = (id: Sel) => () => set({ sel: id });
  const okc = "var(--bat)", offc = "rgba(171,163,177,.7)", warnc = "var(--warn)", load1 = "var(--load)", load2 = "var(--load2)";
  const role: Record<Sel, string> = { sol: "var(--sun)", inv: "var(--sun)", bat: okc, bomba: load1, rede: load2, agua: "var(--water)", ctrl: "var(--mut)", cam: "var(--mut)" };
  const stateCol: Record<Sel, string> = { sol: (pv ?? 0) > 1 ? okc : offc, inv: okc, bat: okc, bomba: pOn ? okc : offc, rede: R.on == null ? offc : rOn ? okc : offc, agua: pOn ? okc : offc, ctrl: d.loggerOk ? okc : warnc, cam: okc };
  const colOf = (g: Sel) => (lay === "ala" ? (d.warnAt === g ? warnc : "rgba(171,163,177,.35)") : lay === "est" ? stateCol[g] : role[g]);
  const batName = d.units > 1 ? "Baterias" : "Bateria", pStop = !B.sys ? "em campo" : B.many ? "paradas" : "parada", pRun = B.many ? "ligadas" : "ligada";
  const rState = R.on == null ? SEM : rOn ? "ligada" : "desligada";
  const sign = (bat ?? 0) >= 0 ? "+" : "−";
  const busV = d.busV == null ? "— V" : f(d.busV) + " V", busHz = d.busHz == null ? "— Hz" : f(d.busHz, 2) + " Hz";
  const inv1 = d.invs[0], inv2 = d.invs[1];
  const invKw = d.invs.length ? d.invs.map((v) => f(v.kw)).join(" + ") : "—";
  const vdcs = d.invs.map((v) => v.vdc).filter((v): v is number => v != null);
  const vdc = vdcs.length ? Math.round(vdcs.reduce((a, b) => a + b, 0) / vdcs.length) : null;
  const idcs = d.invs.map((v) => v.idc).filter((v): v is number => v != null);
  const idc = idcs.length ? idcs.reduce((a, b) => a + b, 0) : null;
  const acs = d.invs.map((v) => v.acA).filter((v): v is number => v != null);
  const acA = acs.length ? acs.reduce((a, b) => a + b, 0) : null;
  const TXT: Record<Exclude<Layer, "ala">, Record<string, [string, string, string]>> = {
    pot: { sol: ["Solar", kw(pv), ""], inv: ["Inversores, kW", invKw, ""], bat: [batName, d.soc == null ? "—" : Math.round(d.soc) + "%", bat == null ? "" : sign + f(Math.abs(bat)) + " kW"], ctrl: ["QGBT", d.loggerOk ? "automação online" : "sem leitura direta", ""], bomba: [B.name, pOn ? kw(pk) : pStop, ""], rede: [R.name, R.measured ? (rOn ? kw(rk) : "desligada") : R.on != null ? rState : SEM, ""] },
    ele: { sol: ["Solar, lado CC", vdc == null ? "— V" : vdc + " V", idc == null ? "" : f(idc, 0) + " A"], inv: ["Inversores, lado CA", d.busV == null ? "— V" : f(d.busV, 0) + " V", acA == null ? "" : f(acA, 0) + " A"], bat: [batName, bat == null ? "—" : sign + f(Math.abs(bat)) + " kW", ""], ctrl: ["QGBT", busV, busHz], bomba: [B.name, SEM, ""], rede: [R.name, SEM, ""] },
    est: { sol: ["Solar", (pv ?? 0) > 1 ? "gerando" : "sem sol", ""], inv: ["Inversores", d.invs.filter((v) => (v.kw ?? 0) > 0).length + " de " + d.invs.length + " gerando", ""], bat: [batName, chg ? "carregando" : dis ? "descarregando" : "em repouso", ""], ctrl: ["QGBT", d.loggerOk ? "automação online" : "sem leitura direta", ""], bomba: [B.name, pOn ? pRun : pStop, B.sys ? "pelo consumo" : "fora do sistema"], rede: [R.name, rState, ""] },
  };
  const names: Record<string, string> = { sol: "Solar", inv: "Inversores", bat: batName, ctrl: "QGBT", bomba: B.name, rede: R.name };
  const txt = (g: string): [string, string, string] => (lay === "ala" ? [names[g], d.warnAt === g ? d.warnTag : "normal", ""] : TXT[lay][g]);
  const tagShow: Sel[] = full ? ["sol", "inv", "bat", "bomba", "rede"] : ["sol", "bat", "bomba", "rede"];
  const hot = (g: Sel, o?: Record<string, unknown>) => {
    const say = txt(g), isSel = sel === g, warn = d.warnAt === g && (lay === "ala" || lay === "est");
    return { sel: isSel, pad: isSel || warn ? 1 : 0, ink: warn && !isSel ? warnc : brand, ring: warn ? "inline" : "none", aria: say[0] + ": " + say[1] + (say[2] ? ", " + say[2] : ""), pick: pick(g), ...(o ?? {}) };
  };
  const eq = { sol: hot("sol"), inv: hot("inv"), qgbt: hot("ctrl"), logger: hot("ctrl", { aria: "Logger: " + (d.loggerOk ? "comunicando" : "sem leitura direta") }), bat: hot("bat"), bomba: hot("bomba"), rede: hot("rede") };
  const veil = lay === "ala" ? 0.3 : 1, spd = (k: number | null) => (2.5 - Math.min(1.5, (k ?? 0) / 42)).toFixed(2) + "s";
  const mkLn = (on: boolean, k: number | null, rev = false) => ({ o: (on ? 1 : 0.24) * veil, on: on ? veil : 0, dur: spd(k), dir: rev ? "reverse" : "normal" });
  const sunny = (pv ?? 0) > 1;
  const ln = { sol: mkLn(sunny, pv), inv: mkLn(sunny, pv), bat: mkLn(chg || dis, bat == null ? 0 : Math.abs(bat), dis), bomba: mkLn(pOn, pk), rede: mkLn(rOn, rk), dados: { o: (d.loggerOk ? 0.8 : 0.25) * veil } };
  // Relé fechado e contator aberto: o comando saiu e o contator não fechou.
  const k1Div = B.relay === "fechado" && B.contactor === "aberto";
  // Piscinão: a CH1 aciona o próprio contator da rede.
  const rDiv = !B.sys && B.relay === "fechado" && R.contactor === "aberto";
  const relayInk = (st: string | null, on: boolean) => (st == null ? offc : st === "sem leitura" ? warnc : on ? okc : offc);
  const kRede = { text: R.k, ink: rDiv ? warnc : R.on == null ? offc : rOn ? okc : offc, pick: pick("rede") };
  const kA = B.sys ? { text: "K1", ink: k1Div ? warnc : relayInk(B.relay, B.relay === "fechado"), pick: pick("bomba") } : kRede, kB = kRede;
  const cnt = { text: B.n + "×", ink: pOn ? load1 : "var(--mut)" };
  const spot = d.warnAt ? SPOT[s][d.warnAt] : undefined;
  const veilBg = lay === "ala" && spot ? "radial-gradient(ellipse 96px 88px at " + spot + ", transparent 48%, rgba(12,10,15,.66) 100%)" : "none";
  const tagList = (full ? tagShow : lay === "ala" ? (d.warnAt && tagShow.includes(d.warnAt) ? [d.warnAt] : []) : tagShow).map((g) => {
    const say = txt(g), isSel = sel === g, warn = lay === "ala" && d.warnAt === g, quiet = lay === "ala" && !warn;
    return { show: true, g, name: say[0], val: say[1], sub: say[2], col: colOf(g), ink: warn ? warnc : "var(--ink)", ring: isSel ? brand : warn ? warnc : "rgba(255,255,255,.16)", glow: isSel ? "0 0 0 3px rgba(255,158,24,.22)" : "none", o: quiet && !isSel ? 0.6 : 1, pick: pick(g) };
  });
  const tg: Record<string, Record<string, unknown>> = {};
  (["sol", "inv", "ctrl", "bat", "bomba", "rede"] as const).forEach((g) => { tg[g] = { show: false }; });
  tagList.forEach((x) => { tg[x.g] = x; });
  const kpi = (id: Sel, label: string, val: string, sub: string, col: string, subInk?: string | null) => ({ label, val, sub, col, subInk: subInk || "var(--mut)", line: sel === id ? brand : line, aria: label + ": " + val + ", " + sub, pick: pick(id) });

  // Gráfico do dia: faixas desde a meia-noite (48 de 30 min ou 288 de 5 min), escala que cabe o maior valor do dia (mínimo 80 kW, como no canvas).
  const pts = d.series;
  const top = Math.max(80, ...pts.flatMap((p) => [p.pv ?? 0, p.load ?? 0]));
  const X = (i: number) => ((i / Math.max(1, pts.length - 1)) * 358).toFixed(1), Y = (v: number) => (82 - (Math.min(top, v) / top) * 80).toFixed(1);
  const path = (k: "pv" | "load") => { let out = "", started = false; pts.forEach((p, i) => { const v = p[k]; if (v == null) { started = false; return; } out += (started ? "L" : "M") + X(i) + " " + Y(v); started = true; }); return out; };
  const pvIdx = pts.map((p, i) => (p.pv != null ? i : -1)).filter((i) => i >= 0);
  const area = pvIdx.length ? path("pv").replace(/M/g, "L").replace(/^L/, "M" + X(pvIdx[0]) + " 82L") + "L" + X(pvIdx[pvIdx.length - 1]) + " 82Z" : "";

  const nOn = (pOn ? 1 : 0) + (rOn ? 1 : 0);
  const strBars = (v: InvData | undefined): [string, string] => {
    if (!v || !v.mppt.length) return ["", ""];
    const n = v.mppt.length, step = 60 / Math.max(1, n - 1), mx = Math.max(1, ...v.mppt);
    let a = "", b = "";
    v.mppt.forEach((amp, i) => {
      const x = (4 + i * step).toFixed(1);
      if (i === v.dead) b += "M" + x + " 28V25";
      else a += "M" + x + " 28V" + (28 - Math.max(3, (amp / mx) * 22)).toFixed(1);
    });
    return [a, b];
  };
  const chans = B.sys
    ? [
        { name: "K1, bombas", state: B.relay == null ? "sem leitura do relé" : B.relay === "sem leitura" ? "relé sem resposta" : k1Div ? "relé fechado, contator não fechou" : "relé " + B.relay + ", contator " + (B.contactor === "fechado" || B.contactor === "aberto" ? B.contactor : "sem retorno"), ink: k1Div ? warnc : B.contactor === "fechado" ? okc : relayInk(B.relay, B.relay === "fechado") },
        { name: R.k + ", " + R.name.toLowerCase(), state: R.contactor === "fechado" || R.contactor === "aberto" ? "contator " + R.contactor + ", pelo retorno" : R.contactor === "sem leitura" ? "retorno sem leitura" : "sem leitura", ink: R.contactor === "fechado" ? okc : "var(--mut)" },
      ]
    : [
        // No Piscinão o relé (CH1) aciona o contator da rede aérea.
        { name: R.k + ", " + R.name.toLowerCase(), state: rDiv ? "relé fechado, contator não fechou" : R.contactor === "fechado" || R.contactor === "aberto" ? "relé " + (B.relay ?? "—") + ", contator " + R.contactor : B.relay == null ? "sem leitura do relé" : B.relay === "sem leitura" ? "relé sem resposta" : "relé " + B.relay + ", contator sem retorno", ink: rDiv ? warnc : R.contactor === "fechado" ? okc : relayInk(B.relay, B.relay === "fechado") },
        { name: B.name, state: "fora do sistema, só em campo", ink: "var(--mut)" },
      ];
  const live = d.fresh ? "ao vivo" : d.readAt ? "leitura de " + d.readAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "sem leitura";
  const socTxt = d.soc == null ? "—" : String(Math.round(d.soc));
  const diff = d.socs.length > 1 ? Math.round(Math.max(...d.socs) - Math.min(...d.socs)) : 0;
  const duration = (sec: number | null) => (sec == null ? "—" : sec < 60 ? "0 min" : sec >= 3600 ? Math.floor(sec / 3600) + " h " + String(Math.round((sec % 3600) / 60)).padStart(2, "0") : Math.round(sec / 60) + " min");

  return {
    name: d.name, pager: live + ", " + (idx + 1) + " de " + keys.length, liveWord: live, liveDot: d.fresh ? "var(--bat)" : "var(--warn)",
    prev: swap(-1), next: swap(1), goAlarms: () => set(d.warnAt ? { layer: "ala", sel: d.warnAt } : { layer: "ala" }),
    alarmCount: d.alarmCount || "", alarmAria: d.alarmCount ? `Alarmes: ${d.alarmCount} em aberto` : "Alarmes: nenhum em aberto",
    plants: plants.map((p) => ({ label: p.name, soc: p.soc == null ? "—" : Math.round(p.soc) + "%", dot: p.warn ? "var(--warn)" : "var(--bat)", sel: p.slug === s, bg: p.slug === s ? "var(--ink)" : "transparent", ink: p.slug === s ? "var(--bg)" : "var(--ink)", sub: p.slug === s ? "rgba(16,14,19,.7)" : "var(--mut)", pick: () => go(p.slug) })),
    kpis: [
      kpi("sol", "Sol", kw(pv), d.genKwh == null ? "—" : f(d.genKwh, 0) + " kWh hoje", "var(--sun)"),
      kpi("bat", "Bateria", socTxt + "%", bat == null ? "—" : sign + f(Math.abs(bat)) + " kW", okc, chg ? okc : dis ? "var(--brandink)" : null),
      kpi(R.measured ? "rede" : "bomba", "Consumo", kw(load), nOn === 2 ? "2 cargas" : nOn === 1 ? "1 carga" : "só auxiliares", load1),
      kpi("bat", "Autonomia", hm, "sem sol", "var(--mut)"),
    ],
    layers: ([["pot", "Potência"], ["ele", "Elétrica"], ["est", "Estado"], ["ala", "Alarmes"]] as Array<[Layer, string]>).map(([id, label]) => ({ label, sel: lay === id, badge: id === "ala" && d.alarmCount > 0, bg: lay === id ? "var(--ink)" : "transparent", ink: lay === id ? "var(--bg)" : "var(--ink)", pick: () => set(id === "ala" && d.warnAt ? { layer: id, sel: d.warnAt } : { layer: id }) })),
    eq, tg, ln, kA, kB, cnt, full, isBarr: s === "barragem", isPisc: s === "piscinao", veilBg, busV, busHz, busDisp: full || lay === "ele" ? "flex" : "none",
    aguaO: pOn && lay !== "ala" ? 1 : 0, aguaDisp: pOn && lay !== "ala" ? "inline" : "none",
    soc1: d.socs[0] != null ? Math.round(d.socs[0]) + "%" : "", soc2: d.socs[1] != null ? Math.round(d.socs[1]) + "%" : "",
    goCam: pick("cam"), camLine: sel === "cam" ? brand : line, camSrc: d.camSrc, camHref: d.camHref,
    pBomba: sel === "bomba", pRede: sel === "rede", pBat: sel === "bat", pSol: sel === "sol", pInv: sel === "inv", pCtrl: sel === "ctrl", pAgua: sel === "agua", pCam: sel === "cam",
    cLoads: sel === "bomba" || sel === "rede" || sel === "agua" ? brand : line, cBat: sel === "bat" ? brand : line, cSol: sel === "sol" ? brand : line, cInv: sel === "inv" ? brand : line, cCtrl: sel === "ctrl" ? brand : line, cCam: sel === "cam" ? brand : line, pickCam: pick("cam"),
    hiBomba: sel === "bomba" ? "rgba(255,158,24,.08)" : "transparent", hiRede: sel === "rede" ? "rgba(255,158,24,.08)" : "transparent", pickBomba: pick("bomba"),
    pumpInk: pOn ? load1 : "var(--mut)", pumpRun: pOn ? "running" : "paused",
    pumpTitle: B.sys ? (B.many ? "Bombas " : "Bomba ") + (pOn ? pRun : pStop) : B.name,
    pumpSub: B.sys ? B.cv + (pOn ? ", " + kw(pk) : ", relé K1 " + (B.relay ?? "sem leitura")) : B.cv + ", só em campo",
    pumpSubShort: pOn ? B.cv + ", " + kw(pk) : B.cv, redeSubShort: R.name,
    whoWord: field ? "Em campo" : "Sistema", whoInk: field ? warnc : okc,
    whoText: !B.sys ? "Só em campo, pelos operadores. O sistema não comanda." : d.ruleText ? d.ruleText : d.mode === "AUTO" ? "Automático: desliga em " + d.floor + "%, religa em " + d.religa + "%, das " + d.win + "." : "Modo manual: o sistema não liga nem desliga sozinho.",
    pumpRange: B.sys && !d.ruleMissing, pOffX: d.floor + "%", pOnX: d.religa + "%",
    pumpRangeText: d.pumpsNext ? d.pumpsNext : d.soc == null ? "Sem leitura da carga." : "Carga em " + socTxt + "%, faltam " + Math.max(0, Math.round(d.soc - d.floor)) + " pontos para desligar.",
    pumpToday: duration(B.todaySec), today: duration(B.todaySec), pumpAmp: SEM, pumpKName: !B.sys ? "Comando" : B.contactor === "fechado" || B.contactor === "aberto" ? "Relé / contator" : "Relé K1", pumpK: B.sys ? (B.relay ?? "sem leitura") + (B.contactor === "fechado" || B.contactor === "aberto" ? " / " + B.contactor : "") : "em campo", pumpKwh: SEM,
    redeInk: rOn ? load2 : "var(--mut)", redeTitle: R.on == null ? R.name : rOn ? "Rede ligada" : "Rede desligada", redeSub: R.measured ? R.desc + (rOn ? ", " + kw(rk) : "") : R.desc + ", " + SEM,
    redeModeShow: false, isAuto: d.mode === "AUTO", isManual: d.mode !== "AUTO", autoBg: "transparent", autoInk: "var(--mut)", manBg: "transparent", manInk: "var(--mut)", setAuto: () => {}, setManual: () => {},
    ro: true, showCmd: false, showAsk: false, showAutoBox: false, btnOff: true, ask: () => {}, confirm: () => {}, cancel: () => {},
    btnLabel: "", btnBg: "var(--well)", btnInk: "var(--ink)", btnLine: "transparent", askLabel: "", askBg: brand, askInk: "var(--onbrand)", redeAutoText: "",
    redeNote: R.note, redeToday: "—", redeAmp: SEM, redeK: R.k, redeKState: R.contactor ? "contator " + R.contactor : "sem leitura",
    ctrlSub: "Barra em " + busV + ", " + busHz,
    chans: chans.concat([{ name: "Logger", state: d.loggerOk ? "leitura direta a cada 10 s" : "sem leitura direta, usando a nuvem", ink: d.loggerOk ? okc : warnc }]),
    log: d.log.slice(0, full ? 2 : 1),
    soc: socTxt, socW: (d.soc ?? 0) + "%", offX: d.floor + "%", onX: d.religa + "%", batWord: flow, batInk: chg ? okc : "var(--brandink)",
    limits: d.socs.length > 1
      ? "BESS 1 em " + Math.round(d.socs[0]) + "% e BESS 2 em " + Math.round(d.socs[1]) + "%: " + diff + " pontos de diferença."
      : "Forma a rede e comanda os inversores pelo logger. " + (B.sys ? (B.many ? "Bombas desligam" : "Bomba desliga") + " em " + d.floor + "% e religam em " + d.religa + "%." : ""),
    limitsInk: diff >= 10 ? warnc : "var(--mut)",
    autonomy: reach === null ? "sem carga ligada" : reach > 24 ? "> 24 h" : "≈ " + hm, batEle: SEM, soh: d.soh ?? "—",
    cycles: d.chargedKwh == null && d.dischargedKwh == null ? "—" : f(d.chargedKwh, 0) + " e " + f(d.dischargedKwh, 0) + " kWh",
    pv: f(pv), gen: d.genKwh == null ? "—" : f(d.genKwh, 0) + " kWh", peak: kw(d.peakKw), vdc: vdc == null ? "—" : vdc + " V", idc: idc == null ? "—" : f(idc, 0) + " A",
    area, linePv: path("pv"), lineLoad: path("load"),
    invSub: f(d.invs.reduce((a, v) => a + (v.kw ?? 0), 0)) + " kW somados, barra em " + busV,
    invNote: "As barras são as entradas em uso de cada inversor (leitura da nuvem).",
    invs: [inv1, inv2].filter(Boolean).map((v) => {
      const bars = strBars(v);
      const note = v!.dead >= 0 ? "Entrada " + (v!.dead + 1) + " sem corrente. Vale conferir no local." : "";
      return { name: v!.name, kw: f(v!.kw), temp: v!.temp == null ? "—" : f(v!.temp) + " °C", bars: bars[0], dead: bars[1], note: note || (!v!.mppt.length ? "Sem leitura das entradas." : [...v!.mppt].sort((a, b) => a - b)[Math.floor(v!.mppt.length / 2)] < 1 ? "Pouca corrente agora." : "Todas as entradas com corrente."), noteInk: note ? warnc : "var(--mut)", aria: note || v!.mppt.length + " entradas com corrente" };
    }),
    aguaTitle: d.name, aguaSub: pOn ? "Bombeando para a irrigação" : "Sem bombeamento agora", aguaInk: pOn ? "var(--water)" : "var(--mut)",
  };
}
