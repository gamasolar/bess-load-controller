/**
 * Retrato do cartão da câmera — SOMENTE LEITURA.
 *
 * Responde a uma pergunta: por qual caminho esta câmera entrega as gravações do
 * cartão? Olha, nesta ordem e uma coisa por vez (a câmera descarta conexões muito
 * próximas, ver `OnvifClient`):
 *   1. o que ela anuncia pelo padrão ONVIF (o Perfil G são os serviços de gravação);
 *   2. quais portas conhecidas estão abertas;
 *   3. que página ela serve (ajuda a identificar a família do firmware);
 *   4. o protocolo nativo (`dvrip.ts`): entra uma vez, lê relógio e cartão, lista as
 *      gravações do período e, se pedido, lê o começo de uma para medir o link.
 *
 * Não move a câmera, não grava, não apaga e não muda configuração.
 * O retrato não traz senha, número de série nem endereço físico: pode ser colado
 * num chamado.
 */

import { connect } from "node:net";
import { describeHead, DvripClient, DVRIP_PORT, type DvripFile, type DvripSample, type DvripTarget } from "./dvrip";
import type { DeviceInfo, OnvifService } from "./onvif";

export interface SdTarget {
  /** Endereço da câmera na rede da usina. */
  host: string;
  /** http://endereço:porta, o mesmo do ONVIF. */
  httpBase: string;
  rtspPort: number;
  username: string;
  password: string;
  onvif: {
    getDeviceInformation(): Promise<DeviceInfo>;
    getDeviceTime(): Promise<Date | null>;
    getServices(): Promise<OnvifService[]>;
  };
  dvripPort?: number;
}

export interface SdOptions {
  /** Quantas horas para trás listar. */
  horas: number;
  /** Ler o começo de uma gravação para medir o link. */
  amostra: boolean;
  amostraBytes: number;
  amostraMs: number;
  /** Pausa entre uma conexão e a seguinte. */
  folgaMs: number;
  timeoutMs: number;
  agora: () => Date;
}

export const PADRAO: SdOptions = {
  horas: 24, amostra: false, amostraBytes: 2 * 1024 * 1024, amostraMs: 10_000, folgaMs: 200, timeoutMs: 8000, agora: () => new Date(),
};

export interface Porta { porta: number; uso: string; aberta: boolean }

export interface Gravacoes {
  de: string;
  ate: string;
  /** De que relógio saiu o período. */
  base: "camera" | "servidor";
  total: number;
  paginas: number;
  /** Havia mais gravações do que as páginas lidas. */
  cortada: boolean;
  primeira: DvripFile | null;
  ultima: DvripFile | null;
  exemplos: DvripFile[];
}

export interface Amostra extends DvripSample { arquivo: string; formato: string; kbps: number | null }

export interface Nativo {
  entrou: boolean;
  erro: string | null;
  tipo: string | null;
  canais: number | null;
  /** Hora local da câmera. */
  relogio: string | null;
  sistema: Record<string, string> | null;
  cartao: { totalMb: number | null; livreMb: number | null }[] | null;
  gravacoes: Gravacoes | null;
  amostra: Amostra | null;
  /** Etapas que falharam sem derrubar as outras. */
  avisos: string[];
  /** Mensagens enviadas à câmera, na ordem. */
  enviadas: number[];
}

export interface Retrato {
  onvif: {
    aparelho: { fabricante: string; modelo: string; firmware: string } | null;
    relogioUtc: string | null;
    servicos: { nome: string; versao: string | null }[];
    perfilG: { gravacao: boolean; busca: boolean; reproducao: boolean };
    erros: string[];
  };
  portas: Porta[];
  pagina: { status: number; servidor: string | null; autenticacao: string | null; titulo: string | null } | { erro: string };
  /** null: a porta do protocolo nativo está fechada, nada foi tentado. */
  nativo: Nativo | null;
  conclusao: string[];
}

const NS_BASE = "http://www.onvif.org/";
const SERVICOS: Record<string, string> = {
  "ver10/device/wsdl": "dispositivo",
  "ver10/media/wsdl": "vídeo",
  "ver20/media/wsdl": "vídeo (versão 2)",
  "ver20/ptz/wsdl": "movimento",
  "ver20/imaging/wsdl": "imagem",
  "ver10/events/wsdl": "eventos",
  "ver10/deviceIO/wsdl": "entradas e saídas",
  "ver20/analytics/wsdl": "análise de imagem",
  "ver10/recording/wsdl": "gravação",
  "ver10/search/wsdl": "busca de gravações",
  "ver10/replay/wsdl": "reprodução de gravações",
};

export function nomeServico(namespace: string): string {
  const curto = namespace.startsWith(NS_BASE) ? namespace.slice(NS_BASE.length) : namespace;
  return SERVICOS[curto] ?? curto;
}

export function perfilG(servicos: { namespace: string }[]): Retrato["onvif"]["perfilG"] {
  const tem = (fim: string) => servicos.some((s) => s.namespace === NS_BASE + fim);
  return { gravacao: tem("ver10/recording/wsdl"), busca: tem("ver10/search/wsdl"), reproducao: tem("ver10/replay/wsdl") };
}

/** Portas a conferir: as da câmera cadastrada e as que denunciam a família do firmware. */
export function portasConhecidas(httpPort: number, rtspPort: number, dvripPort: number): { porta: number; uso: string }[] {
  const lista = [
    { porta: httpPort, uso: "página e ONVIF" },
    { porta: rtspPort, uso: "vídeo ao vivo" },
    { porta: dvripPort, uso: "protocolo nativo (o do aplicativo do fabricante)" },
    { porta: 8899, uso: "ONVIF em porta alternativa" },
    { porta: 80, uso: "página" },
    { porta: 8000, uso: "protocolo de outra família de câmeras" },
    { porta: 37777, uso: "protocolo de outra família de câmeras" },
    { porta: 9000, uso: "protocolo de outra família de câmeras" },
  ];
  const vistas = new Set<number>();
  return lista.filter((p) => (vistas.has(p.porta) ? false : (vistas.add(p.porta), true)));
}

/** Abre e fecha uma conexão, sem enviar nada. */
export function portaAberta(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const fim = (ok: boolean) => { clearTimeout(t); s.destroy(); resolve(ok); };
    const t = setTimeout(() => fim(false), timeoutMs);
    s.once("connect", () => fim(true));
    s.once("error", () => fim(false));
  });
}

/** "AAAA-MM-DD HH:MM:SS" em milissegundos, como se fosse UTC. Serve só para somar e subtrair horas. */
export function lerHora(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s.trim());
  if (!m) return null;
  const [a, me, d, h, mi, se] = m.slice(1).map(Number);
  const ms = Date.UTC(a, me - 1, d, h, mi, se);
  return Number.isFinite(ms) ? ms : null;
}

export function escreverHora(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

const HORA = 3_600_000;

/**
 * Período da consulta, na hora local da câmera. Sem o relógio dela, usa o do servidor com
 * 14 h de folga para cada lado, que cobre qualquer fuso em que a câmera esteja.
 */
export function periodo(relogioCamera: string | null, horas: number, agora: Date): { de: string; ate: string; base: "camera" | "servidor" } {
  const cam = relogioCamera ? lerHora(relogioCamera) : null;
  if (cam != null) return { de: escreverHora(cam - horas * HORA), ate: escreverHora(cam + 60_000), base: "camera" };
  const srv = agora.getTime();
  return { de: escreverHora(srv - (horas + 14) * HORA), ate: escreverHora(srv + 14 * HORA), base: "servidor" };
}

/** A gravação mais recente já fechada; a última da lista pode estar sendo escrita agora. */
export function escolherAmostra(files: DvripFile[], relogioCamera: string | null): DvripFile | null {
  if (!files.length) return null;
  const ordem = [...files].sort((a, b) => a.begin.localeCompare(b.begin));
  const agora = relogioCamera ? lerHora(relogioCamera) : null;
  if (agora != null) {
    for (let i = ordem.length - 1; i >= 0; i--) {
      const fim = lerHora(ordem[i].end);
      if (fim != null && fim < agora - 60_000) return ordem[i];
    }
  }
  return ordem.length > 1 ? ordem[ordem.length - 2] : ordem[0];
}

export function tituloHtml(html: string): string | null {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const t = m ? m[1].replace(/\s+/g, " ").trim() : "";
  return t ? t.slice(0, 80) : null;
}

function numero(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const n = /^0x/i.test(v.trim()) ? parseInt(v, 16) : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Espaço do cartão. Na família XM os valores vêm em hexadecimal, em megabytes. */
export function resumoCartao(info: unknown): { totalMb: number | null; livreMb: number | null }[] | null {
  if (!Array.isArray(info)) return null;
  const out: { totalMb: number | null; livreMb: number | null }[] = [];
  for (const disco of info as Record<string, unknown>[]) {
    const partes = Array.isArray(disco?.Partition) ? (disco.Partition as Record<string, unknown>[]) : [];
    for (const p of partes) {
      const total = numero(p?.TotalSpace);
      if (!total) continue;
      out.push({ totalMb: total, livreMb: numero(p?.RemainSpace) });
    }
  }
  return out;
}

/** Do bloco de sistema só sai o que identifica o firmware. Número de série e afins ficam de fora. */
const SISTEMA_OK = ["SoftWareVersion", "HardWare", "HardWareVersion", "BuildTime", "DeviceModel", "EncryptVersion"];
export function resumoSistema(info: unknown): Record<string, string> | null {
  if (!info || typeof info !== "object" || Array.isArray(info)) return null;
  const out: Record<string, string> = {};
  for (const k of SISTEMA_OK) {
    const v = (info as Record<string, unknown>)[k];
    if (typeof v === "string" || typeof v === "number") out[k] = String(v);
  }
  return Object.keys(out).length ? out : null;
}

export interface SdArgs { id: number; horas: number; amostra: boolean }

/** Argumentos da sonda: `[id] [--horas N] [--amostra]`. */
export function lerArgs(argv: string[]): SdArgs {
  const a: SdArgs = { id: 1, horas: PADRAO.horas, amostra: false };
  const inteiro = (nome: string, v: string | undefined, min: number, max: number): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${nome}: esperava número inteiro entre ${min} e ${max}, veio "${v ?? ""}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--amostra") a.amostra = true;
    else if (k === "--horas") a.horas = inteiro("--horas", argv[++i], 1, 168);
    else if (/^\d+$/.test(k)) a.id = inteiro("id", k, 1, 100000);
    else throw new Error(`argumento desconhecido: ${k}`);
  }
  return a;
}

const pausa = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const texto = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface SdDeps {
  dvrip?: (t: DvripTarget) => Pick<DvripClient, "login" | "time" | "info" | "listFiles" | "sample" | "close" | "sent">;
  fetchImpl?: typeof fetch;
}

export async function retratoDoCartao(t: SdTarget, opcoes: Partial<SdOptions> = {}, deps: SdDeps = {}): Promise<Retrato> {
  const opt = { ...PADRAO, ...opcoes };
  const dvripPort = t.dvripPort ?? DVRIP_PORT;

  // 1. ONVIF
  const onvif: Retrato["onvif"] = { aparelho: null, relogioUtc: null, servicos: [], perfilG: perfilG([]), erros: [] };
  try {
    const d = await t.onvif.getDeviceInformation();
    onvif.aparelho = { fabricante: d.manufacturer, modelo: d.model, firmware: d.firmware };
  } catch (e) { onvif.erros.push(`identificação: ${texto(e)}`); }
  try {
    onvif.relogioUtc = (await t.onvif.getDeviceTime())?.toISOString() ?? null;
  } catch (e) { onvif.erros.push(`relógio: ${texto(e)}`); }
  try {
    const s = await t.onvif.getServices();
    onvif.servicos = s.map((x) => ({ nome: nomeServico(x.namespace), versao: x.version }));
    onvif.perfilG = perfilG(s);
  } catch (e) { onvif.erros.push(`serviços: ${texto(e)}`); }

  // 2. portas
  let httpPort = 80;
  try { const u = new URL(t.httpBase); httpPort = Number(u.port) || 80; } catch { /* fica 80 */ }
  const portas: Porta[] = [];
  for (const p of portasConhecidas(httpPort, t.rtspPort, dvripPort)) {
    await pausa(opt.folgaMs);
    portas.push({ ...p, aberta: await portaAberta(t.host, p.porta, 3000) });
  }

  // 3. página
  await pausa(opt.folgaMs);
  let pagina: Retrato["pagina"];
  try {
    const res = await (deps.fetchImpl ?? fetch)(t.httpBase.replace(/\/+$/, "") + "/", { redirect: "manual", signal: AbortSignal.timeout(opt.timeoutMs) });
    const corpo = (await res.text()).slice(0, 4000);
    pagina = { status: res.status, servidor: res.headers.get("server"), autenticacao: res.headers.get("www-authenticate"), titulo: tituloHtml(corpo) };
  } catch (e) { pagina = { erro: texto(e) }; }

  // 4. protocolo nativo
  let nativo: Nativo | null = null;
  if (portas.some((p) => p.porta === dvripPort && p.aberta)) {
    await pausa(opt.folgaMs);
    const n: Nativo = { entrou: false, erro: null, tipo: null, canais: null, relogio: null, sistema: null, cartao: null, gravacoes: null, amostra: null, avisos: [], enviadas: [] };
    nativo = n;
    const alvo: DvripTarget = { host: t.host, port: dvripPort, username: t.username, password: t.password, timeoutMs: opt.timeoutMs };
    const cam = deps.dvrip ? deps.dvrip(alvo) : new DvripClient(alvo);
    const etapa = async <T>(nome: string, fn: () => Promise<T>): Promise<T | null> => {
      try { return await fn(); } catch (e) { n.avisos.push(`${nome}: ${texto(e)}`); return null; }
    };
    try {
      const login = await cam.login();
      n.entrou = true;
      n.tipo = login.deviceType;
      n.canais = login.channels;
      n.relogio = await etapa("relógio", () => cam.time());
      n.sistema = resumoSistema(await etapa("sistema", () => cam.info("SystemInfo")));
      n.cartao = resumoCartao(await etapa("cartão", () => cam.info("StorageInfo")));
      const per = periodo(n.relogio, opt.horas, opt.agora());
      const lista = await etapa("lista de gravações", () => cam.listFiles({ begin: per.de, end: per.ate }));
      if (lista) {
        const ordem = [...lista.files].sort((a, b) => a.begin.localeCompare(b.begin));
        n.gravacoes = {
          ...per, total: ordem.length, paginas: lista.pages, cortada: lista.truncated,
          primeira: ordem[0] ?? null, ultima: ordem[ordem.length - 1] ?? null, exemplos: ordem.slice(-6),
        };
        const escolhida = opt.amostra ? escolherAmostra(ordem, n.relogio) : null;
        if (escolhida) {
          const a = await etapa("leitura de teste", () => cam.sample(escolhida, { maxBytes: opt.amostraBytes, maxMs: opt.amostraMs }));
          if (a) n.amostra = { ...a, arquivo: escolhida.name, formato: a.head ? describeHead(a.head) : "sem vídeo", kbps: a.ms > 0 && a.bytes > 0 ? Math.round((a.bytes * 8) / a.ms) : null };
        }
      }
    } catch (e) {
      n.erro = texto(e);
    } finally {
      n.enviadas = [...cam.sent];
      cam.close();
    }
  }

  const semConclusao = { onvif, portas, pagina, nativo };
  return { ...semConclusao, conclusao: conclusao(semConclusao) };
}

/** O que o retrato quer dizer, em frases. */
export function conclusao(r: Omit<Retrato, "conclusao">): string[] {
  const out: string[] = [];
  const g = r.onvif.perfilG;
  let caminho = false;

  if (g.busca && g.reproducao) {
    caminho = true;
    out.push("Padrão ONVIF: a câmera anuncia busca e reprodução de gravações. É o caminho preferido, porque o vídeo gravado sai por RTSP, que o servidor de vídeo do painel já lê.");
  } else if (g.gravacao || g.busca || g.reproducao) {
    const tem = [g.gravacao && "gravação", g.busca && "busca", g.reproducao && "reprodução"].filter(Boolean).join(" e ");
    out.push(`Padrão ONVIF: a câmera anuncia só ${tem}. Sem busca e reprodução juntas esse caminho não serve sozinho.`);
  } else if (r.onvif.servicos.length) {
    out.push("Padrão ONVIF: a câmera não anuncia serviço de gravação. Por esse caminho não há como ler o cartão.");
  } else {
    out.push("Padrão ONVIF: não foi possível ler os serviços da câmera.");
  }

  const n = r.nativo;
  if (!n) {
    out.push("Protocolo nativo: a porta está fechada. Esse caminho não existe nesta câmera.");
  } else if (!n.entrou) {
    out.push(`Protocolo nativo: a porta está aberta, mas a entrada falhou (${n.erro ?? "sem motivo informado"}). Não repetir antes de conferir usuário e senha: a câmera bloqueia depois de tentativas seguidas.`);
  } else if (!n.gravacoes) {
    out.push(`Protocolo nativo: a entrada funcionou, mas a lista de gravações falhou (${n.avisos.join("; ") || n.erro || "sem motivo informado"}).`);
  } else if (n.gravacoes.total === 0) {
    out.push(`Protocolo nativo: a entrada funcionou, mas não há gravação entre ${n.gravacoes.de} e ${n.gravacoes.ate}. Ou o cartão está vazio, ou a gravação não está ligada na câmera.`);
  } else {
    caminho = true;
    const q = n.gravacoes;
    out.push(`Protocolo nativo: a câmera lista ${q.total}${q.cortada ? " ou mais" : ""} gravações entre ${q.primeira?.begin} e ${q.ultima?.end}. Dá para montar a linha do tempo por ele.`);
  }
  if (n?.amostra) {
    const a = n.amostra;
    out.push(a.bytes > 0
      ? `Leitura de teste: ${Math.round(a.bytes / 1024)} kB em ${(a.ms / 1000).toFixed(1)} s, cerca de ${a.kbps} kbit/s pelo link da usina. Formato: ${a.formato}.`
      : `Leitura de teste: a câmera não mandou vídeo (${a.note ?? "sem motivo informado"}).`);
  }

  if (!caminho) {
    const abertas = r.portas.filter((p) => p.aberta).map((p) => p.porta).join(", ") || "nenhuma";
    const ap = r.onvif.aparelho;
    const pag = "erro" in r.pagina ? "sem resposta" : [r.pagina.servidor, r.pagina.titulo].filter(Boolean).join(", ") || `resposta ${r.pagina.status}`;
    out.push(`Nenhum caminho conhecido entregou as gravações. Para identificar a família da câmera: ${ap ? `${ap.fabricante} ${ap.modelo}, firmware ${ap.firmware}` : "sem identificação"}; página: ${pag}; portas abertas: ${abertas}.`);
  }
  return out;
}

/** O retrato em linhas de texto, para a sonda mostrar. */
export function linhas(r: Retrato): string[] {
  const out: string[] = [];
  const o = r.onvif;
  out.push("1. Padrão ONVIF");
  out.push(`   aparelho: ${o.aparelho ? `${o.aparelho.fabricante} ${o.aparelho.modelo}, firmware ${o.aparelho.firmware}` : "não informado"}`);
  out.push(`   relógio (UTC): ${o.relogioUtc ?? "não informado"}`);
  out.push(`   serviços: ${o.servicos.length ? o.servicos.map((s) => (s.versao ? `${s.nome} ${s.versao}` : s.nome)).join(", ") : "nenhum lido"}`);
  out.push(`   gravações pelo padrão: gravação ${o.perfilG.gravacao ? "sim" : "não"}, busca ${o.perfilG.busca ? "sim" : "não"}, reprodução ${o.perfilG.reproducao ? "sim" : "não"}`);
  for (const e of o.erros) out.push(`   falhou ${e}`);

  out.push("2. Portas");
  for (const p of r.portas) out.push(`   ${String(p.porta).padStart(5)}  ${p.aberta ? "aberta " : "fechada"}  ${p.uso}`);

  out.push("3. Página");
  out.push("erro" in r.pagina
    ? `   sem resposta (${r.pagina.erro})`
    : `   resposta ${r.pagina.status}; servidor: ${r.pagina.servidor ?? "não informado"}; título: ${r.pagina.titulo ?? "sem título"}${r.pagina.autenticacao ? `; pede senha: ${r.pagina.autenticacao}` : ""}`);

  out.push("4. Protocolo nativo");
  const n = r.nativo;
  if (!n) out.push("   porta fechada, nada tentado");
  else {
    out.push(`   entrada: ${n.entrou ? "funcionou" : `falhou (${n.erro ?? "sem motivo"})`}`);
    if (n.entrou) {
      out.push(`   tipo: ${n.tipo ?? "não informado"}; canais: ${n.canais ?? "não informado"}; relógio local: ${n.relogio ?? "não informado"}`);
      if (n.sistema) out.push(`   sistema: ${Object.entries(n.sistema).map(([k, v]) => `${k}=${v}`).join(", ")}`);
      out.push(`   cartão: ${n.cartao == null ? "não informado" : n.cartao.length ? n.cartao.map((c) => `${c.totalMb} MB, ${c.livreMb ?? "?"} MB livres`).join(" | ") : "nenhum cartão informado"}`);
      const q = n.gravacoes;
      if (q) {
        out.push(`   período consultado: ${q.de} a ${q.ate} (relógio ${q.base === "camera" ? "da câmera" : "do servidor, com folga"})`);
        out.push(`   gravações: ${q.total}${q.cortada ? " ou mais (lista cortada)" : ""}, em ${q.paginas} consulta(s)`);
        for (const f of q.exemplos) out.push(`     ${f.begin} a ${f.end}  ${f.length ?? "?"}  ${f.name}`);
      }
      const a = n.amostra;
      if (a) {
        out.push(`   leitura de teste: ${a.bytes} bytes em ${a.ms} ms${a.kbps ? `, ${a.kbps} kbit/s` : ""}; ${a.ended ? "arquivo terminou" : "parou no limite"}; formato: ${a.formato}`);
        out.push(`     pacotes: ${a.packets}; por mensagem: ${JSON.stringify(a.msgIds)}; começo: ${a.head || "vazio"}${a.note ? `; aviso: ${a.note}` : ""}`);
        if (a.replies.length) out.push(`     respostas no meio do vídeo: ${JSON.stringify(a.replies)}`);
      }
    }
    for (const av of n.avisos) out.push(`   falhou ${av}`);
    out.push(`   mensagens enviadas: ${n.enviadas.join(", ") || "nenhuma"}`);
  }

  out.push("Conclusão");
  for (const c of r.conclusao) out.push(`   ${c}`);
  return out;
}
