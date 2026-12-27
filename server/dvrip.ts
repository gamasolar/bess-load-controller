/**
 * Cliente do protocolo nativo das câmeras da família XM (o que o aplicativo do
 * fabricante usa), porta TCP 34567 — SOMENTE LEITURA.
 *
 * Serve para uma coisa: saber o que há no cartão da câmera. Entra, lê o relógio e
 * o armazenamento, lista as gravações de um período e, para medir o link e ver o
 * formato, lê o começo de um arquivo. Não muda configuração, não move a câmera,
 * não apaga nem formata nada: as mensagens que fazem isso não estão em `LEITURA`,
 * e `write` recusa qualquer mensagem fora dessa lista.
 *
 * Formato, conferido no código aberto python-dvr (OpenIPC), arquivo dvrip.py:
 *   cabeçalho de 20 bytes, little-endian
 *     0     0xFF
 *     1     versão (0)
 *     2-3   reservado
 *     4-7   sessão (u32)
 *     8-11  sequência (u32)
 *     12    total de pacotes     13  pacote atual
 *     14-15 mensagem (u16)
 *     16-19 tamanho dos dados (u32)
 *   dados: JSON terminado em "\n\0" ou, na leitura de um arquivo, bytes do vídeo.
 * A senha não vai em claro: vai um resumo próprio de 8 letras (`sofiaHash`).
 *
 * ATENÇÃO: até 27/12/2026 nada daqui tinha rodado contra uma câmera de verdade.
 * Os testes usam uma câmera simulada (`dvrip.test.ts`). O primeiro uso em campo é
 * a sonda `server/tools/camera-sd-probe.ts`.
 */

import { createHash } from "node:crypto";
import { createConnection, type Socket } from "node:net";

export const DVRIP_PORT = 34567;
const HEAD = 20;
/** Maior pacote aceito. Um quadro de vídeo 4K fica bem abaixo disso. */
const MAX_PACKET = 8 * 1024 * 1024;
/** A câmera devolve no máximo 64 arquivos por consulta. */
export const PAGE = 64;

export const MSG = {
  LOGIN: 1000,
  KEEP_ALIVE: 1006,
  /** SystemInfo, StorageInfo. */
  INFO: 1020,
  /** OPPlayBack: DownloadStart, DownloadStop. */
  PLAY_CTRL: 1420,
  /** OPPlayBack: Claim. */
  PLAY_CLAIM: 1424,
  /** OPFileQuery. */
  FILE_QUERY: 1440,
  /** OPTimeQuery. */
  TIME_QUERY: 1452,
} as const;

/** As únicas mensagens que este cliente envia. Nenhuma grava na câmera. */
export const LEITURA: ReadonlySet<number> = new Set<number>(Object.values(MSG));

const OK = 100;
/** Respostas da consulta de arquivos que significam "não há arquivo", não erro. */
const SEM_ARQUIVO = new Set([109, 119]);
/** Respostas da consulta de arquivos que trazem lista. */
const COM_ARQUIVO = new Set([OK, 110, 111]);

const RET: Record<number, string> = {
  101: "erro desconhecido",
  102: "versão não suportada",
  103: "pedido não permitido",
  104: "usuário já conectado",
  105: "usuário não conectado",
  106: "usuário ou senha incorretos",
  107: "usuário sem permissão",
  108: "tempo esgotado na câmera",
  109: "nenhum arquivo no período",
  117: "mensagem em formato errado",
  119: "nenhum arquivo encontrado",
  202: "usuário não conectado",
  203: "senha incorreta",
  204: "usuário inválido",
  205: "endereço bloqueado pela câmera",
  206: "usuário bloqueado pela câmera",
  207: "bloqueado pela câmera",
  502: "comando inválido",
  605: "recurso não suportado",
};

export function retText(ret: number): string {
  return RET[ret] ?? `código ${ret}`;
}

export class DvripError extends Error {
  constructor(message: string, public readonly ret?: number) { super(message); this.name = "DvripError"; }
}

/** Resumo da senha que a câmera espera: MD5, somado de dois em dois bytes, em 8 letras. */
export function sofiaHash(password: string): string {
  const md5 = createHash("md5").update(Buffer.from(password, "utf8")).digest();
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let out = "";
  for (let i = 0; i < 16; i += 2) out += chars[(md5[i] + md5[i + 1]) % 62];
  return out;
}

export interface Packet { session: number; seq: number; msg: number; data: Buffer }

/** Cabeçalho mais dados crus. */
export function encodeRaw(session: number, seq: number, msg: number, data: Buffer): Buffer {
  const head = Buffer.alloc(HEAD);
  head[0] = 0xff;
  head.writeUInt32LE(session >>> 0, 4);
  head.writeUInt32LE(seq >>> 0, 8);
  head.writeUInt16LE(msg, 14);
  head.writeUInt32LE(data.length, 16);
  return Buffer.concat([head, data]);
}

/** Cabeçalho mais o JSON terminado em "\n\0", como a câmera espera. */
export function encodePacket(session: number, seq: number, msg: number, body: Record<string, unknown>): Buffer {
  return encodeRaw(session, seq, msg, Buffer.concat([Buffer.from(JSON.stringify(body), "utf8"), Buffer.from([0x0a, 0x00])]));
}

/** Separa os pacotes inteiros de um trecho recebido e devolve o que sobrou para a próxima leitura. */
export function splitPackets(buf: Buffer): { packets: Packet[]; rest: Buffer } {
  const packets: Packet[] = [];
  let off = 0;
  while (off < buf.length) {
    // O primeiro byte já denuncia quem não fala este protocolo, sem esperar o cabeçalho inteiro.
    if (buf[off] !== 0xff) throw new DvripError(`resposta fora do protocolo esperado (começa com ${buf.subarray(off, off + 4).toString("hex")})`);
    if (buf.length - off < HEAD) break;
    const len = buf.readUInt32LE(off + 16);
    if (len > MAX_PACKET) throw new DvripError(`pacote grande demais (${len} bytes)`);
    if (buf.length - off < HEAD + len) break;
    packets.push({
      session: buf.readUInt32LE(off + 4), seq: buf.readUInt32LE(off + 8), msg: buf.readUInt16LE(off + 14),
      data: buf.subarray(off + HEAD, off + HEAD + len),
    });
    off += HEAD + len;
  }
  return { packets, rest: buf.subarray(off) };
}

/** Lê os dados de um pacote como resposta JSON. Devolve null se forem bytes de vídeo. */
export function parseReply(data: Buffer): Record<string, unknown> | null {
  let end = data.length;
  while (end > 0 && (data[end - 1] === 0x00 || data[end - 1] === 0x0a || data[end - 1] === 0x0d || data[end - 1] === 0x20)) end--;
  if (end === 0 || data[0] !== 0x7b) return null;
  const body = data.subarray(0, end);
  // Algumas câmeras mandam bytes de controle soltos dentro do texto: na segunda tentativa eles saem.
  const limpo = Buffer.from(body.filter((b) => b >= 32 || b === 9 || b === 10 || b === 13));
  for (const txt of [body.toString("utf8"), limpo.toString("latin1")]) {
    try {
      const v: unknown = JSON.parse(txt);
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch { /* tenta a forma seguinte */ }
  }
  return null;
}

export interface DvripTarget {
  host: string;
  port?: number;
  username: string;
  password: string;
  /** Espera máxima por resposta, em ms. */
  timeoutMs?: number;
}

export interface DvripLogin { deviceType: string | null; aliveS: number | null; channels: number | null }

export interface DvripFile {
  /** Hora local da câmera, "AAAA-MM-DD HH:MM:SS". */
  begin: string;
  end: string;
  name: string;
  /** Tamanho como a câmera informa (a unidade não foi conferida em campo). */
  length: string | null;
}

export interface DvripFileList { files: DvripFile[]; pages: number; truncated: boolean }

export interface DvripSample {
  /** Bytes de vídeo recebidos. */
  bytes: number;
  ms: number;
  /** A câmera avisou o fim do arquivo antes do limite. */
  ended: boolean;
  packets: number;
  /** Quantos pacotes de cada mensagem chegaram. */
  msgIds: Record<string, number>;
  /** Primeiros bytes de vídeo, em hexadecimal. */
  head: string;
  /** Respostas em JSON que vieram no meio (até 4). */
  replies: Record<string, unknown>[];
  /** Motivo de ter parado antes, se houve. */
  note: string | null;
}

export class DvripClient {
  private socket: Socket | null = null;
  private session = 0;
  private seq = 0;
  private rest: Buffer = Buffer.alloc(0);
  private queue: Packet[] = [];
  private wake: (() => void) | null = null;
  private failure: DvripError | null = null;
  private aliveS: number | null = null;
  private lastAlive = 0;
  private readonly timeoutMs: number;
  /** Mensagens enviadas nesta conexão, na ordem. A sonda mostra a lista. */
  readonly sent: number[] = [];
  /** Respostas atrasadas de pedidos anteriores, descartadas. */
  stale = 0;

  constructor(private readonly target: DvripTarget) {
    this.timeoutMs = target.timeoutMs ?? 8000;
  }

  private fail(e: DvripError): void {
    if (!this.failure) this.failure = e;
    this.wake?.();
  }

  private connect(): Promise<void> {
    if (this.socket) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const s = createConnection({ host: this.target.host, port: this.target.port ?? DVRIP_PORT });
      let open = false;
      const timer = setTimeout(() => { s.destroy(); reject(new DvripError("a câmera não aceitou a conexão a tempo")); }, this.timeoutMs);
      s.once("connect", () => { open = true; clearTimeout(timer); s.setNoDelay(true); this.socket = s; resolve(); });
      s.on("error", (e) => {
        clearTimeout(timer);
        const err = new DvripError(open ? `a conexão com a câmera caiu (${e.message})` : `a câmera não aceitou a conexão (${e.message})`);
        this.fail(err);
        if (!open) reject(err);
      });
      s.on("close", () => this.fail(new DvripError("a câmera fechou a conexão")));
      s.on("data", (chunk: Buffer) => {
        try {
          const { packets, rest } = splitPackets(this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk);
          this.rest = rest;
          this.queue.push(...packets);
        } catch (e) {
          this.fail(e instanceof DvripError ? e : new DvripError(String(e)));
          s.destroy();
        }
        this.wake?.();
      });
    });
  }

  private write(msg: number, body: Record<string, unknown>): void {
    if (!LEITURA.has(msg)) throw new DvripError(`mensagem ${msg} não é de leitura: este cliente não envia`);
    if (this.failure) throw this.failure;
    if (!this.socket) throw new DvripError("sem conexão com a câmera");
    this.sent.push(msg);
    this.socket.write(encodePacket(this.session, this.seq++, msg, body));
  }

  /** Próximo pacote recebido, ou erro se nada chegar em `waitMs`. */
  private async next(waitMs: number): Promise<Packet> {
    const end = Date.now() + waitMs;
    for (;;) {
      const p = this.queue.shift();
      if (p) return p;
      if (this.failure) throw this.failure;
      const left = end - Date.now();
      if (left <= 0) throw new DvripError("a câmera não respondeu a tempo");
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.wake = () => { clearTimeout(t); r(); };
      });
      this.wake = null;
    }
  }

  /**
   * Envia e espera a resposta. As respostas trazem o nome do pedido (`Name`): uma resposta com
   * outro nome é de um pedido anterior que estourou o tempo e chegou atrasada. Ela é descartada,
   * para nunca ser lida como se fosse a resposta deste pedido (uma lista de gravações "vazia"
   * por engano levaria à conclusão errada).
   */
  private async request(msg: number, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const esperado = typeof body.Name === "string" ? body.Name : null;
    this.write(msg, body);
    const end = Date.now() + this.timeoutMs;
    for (;;) {
      const p = await this.next(Math.max(0, end - Date.now()));
      const r = parseReply(p.data);
      // Pacote que não é resposta (sobra de vídeo, por exemplo): ignora e segue esperando.
      if (!r) continue;
      if (esperado && typeof r.Name === "string" && r.Name !== esperado) { this.stale++; continue; }
      if (!this.session && p.session) this.session = p.session;
      return r;
    }
  }

  private sid(): string {
    return "0x" + this.session.toString(16).toUpperCase().padStart(8, "0");
  }

  /** Mantém a sessão viva quando as leituras demoram. A câmera derruba quem fica calado. */
  private async tick(): Promise<void> {
    if (!this.aliveS || Date.now() - this.lastAlive < this.aliveS * 500) return;
    this.lastAlive = Date.now();
    await this.request(MSG.KEEP_ALIVE, { Name: "KeepAlive", SessionID: this.sid() });
  }

  /**
   * Entra na câmera. Uma tentativa só: senha recusada vira erro e quem chama deve parar,
   * porque a câmera bloqueia o usuário ou o endereço depois de tentativas seguidas.
   */
  async login(): Promise<DvripLogin> {
    await this.connect();
    const r = await this.request(MSG.LOGIN, {
      EncryptType: "MD5", LoginType: "DVRIP-Web",
      PassWord: sofiaHash(this.target.password), UserName: this.target.username,
    });
    const ret = Number(r.Ret);
    if (ret !== OK) throw new DvripError(`a câmera recusou a entrada: ${retText(ret)}`, ret);
    const sid = typeof r.SessionID === "string" ? parseInt(r.SessionID, 16) : NaN;
    if (Number.isFinite(sid)) this.session = sid >>> 0;
    const alive = Number(r.AliveInterval);
    this.aliveS = Number.isFinite(alive) && alive > 0 ? alive : null;
    this.lastAlive = Date.now();
    // A chave vem com um espaço no fim em vários firmwares.
    const tipo = r["DeviceType "] ?? r.DeviceType;
    const canais = Number(r.ChannelNum);
    return {
      deviceType: typeof tipo === "string" && tipo.trim() ? tipo.trim() : null,
      aliveS: this.aliveS,
      channels: Number.isFinite(canais) && canais > 0 ? canais : null,
    };
  }

  /** Relógio da câmera, na hora local dela ("AAAA-MM-DD HH:MM:SS"). */
  async time(): Promise<string | null> {
    await this.tick();
    const r = await this.request(MSG.TIME_QUERY, { Name: "OPTimeQuery", SessionID: this.sid() });
    return typeof r.OPTimeQuery === "string" ? r.OPTimeQuery : null;
  }

  /** Bloco de informação da câmera, como ela devolve. */
  async info(name: "SystemInfo" | "StorageInfo"): Promise<unknown> {
    await this.tick();
    const r = await this.request(MSG.INFO, { Name: name, SessionID: this.sid() });
    const ret = Number(r.Ret);
    if (ret !== OK) throw new DvripError(`a câmera não informou ${name}: ${retText(ret)}`, ret);
    return r[name] ?? null;
  }

  /**
   * Gravações do cartão entre `begin` e `end` (hora local da câmera). A câmera devolve
   * 64 por vez; as páginas seguintes começam na última gravação recebida.
   */
  async listFiles(q: { begin: string; end: string; type?: "h264" | "jpg"; channel?: number; maxPages?: number }): Promise<DvripFileList> {
    const maxPages = q.maxPages ?? 8;
    const seen = new Set<string>();
    const files: DvripFile[] = [];
    let begin = q.begin;
    let pages = 0;
    let truncated = false;
    for (;;) {
      await this.tick();
      const r = await this.request(MSG.FILE_QUERY, {
        Name: "OPFileQuery",
        OPFileQuery: {
          BeginTime: begin, Channel: q.channel ?? 0, DriverTypeMask: "0x0000FFFF", EndTime: q.end,
          Event: "*", StreamType: "0x00000000", Type: q.type ?? "h264",
        },
      });
      pages++;
      const ret = Number(r.Ret);
      if (SEM_ARQUIVO.has(ret)) break;
      if (!COM_ARQUIVO.has(ret)) throw new DvripError(`a câmera recusou a lista de gravações: ${retText(ret)}`, ret);
      // "Deu certo" sem lista não é "nenhuma gravação": é resposta estranha, e vira erro.
      if (!Array.isArray(r.OPFileQuery)) throw new DvripError("a câmera respondeu à lista de gravações sem a lista");
      const page = r.OPFileQuery as Record<string, unknown>[];
      let novos = 0;
      for (const f of page) {
        const name = typeof f.FileName === "string" ? f.FileName : "";
        const b = typeof f.BeginTime === "string" ? f.BeginTime : "";
        const key = `${b}|${name}`;
        if (!name || seen.has(key)) continue;
        seen.add(key);
        novos++;
        files.push({ begin: b, end: typeof f.EndTime === "string" ? f.EndTime : "", name, length: f.FileLength == null ? null : String(f.FileLength) });
      }
      if (page.length < PAGE || novos === 0) break;
      if (pages >= maxPages) { truncated = true; break; }
      begin = files[files.length - 1].begin;
    }
    return { files, pages, truncated };
  }

  /**
   * Lê o começo de uma gravação, até `maxBytes` ou `maxMs`, e descarta. Serve para medir
   * a velocidade pelo link da usina e ver em que formato o vídeo chega. Nada é guardado.
   */
  async sample(file: { name: string; begin: string; end: string }, limit: { maxBytes: number; maxMs: number }): Promise<DvripSample> {
    await this.tick();
    const param = { PlayMode: "ByName", FileName: file.name, StreamType: 0, Value: 0, TransMode: "TCP" };
    const play = (action: string, extra: Record<string, unknown> = {}) => ({
      Name: "OPPlayBack",
      OPPlayBack: { Action: action, Parameter: { ...param, ...extra }, StartTime: file.begin, EndTime: file.end },
    });
    const claim = await this.request(MSG.PLAY_CLAIM, play("Claim"));
    const ret = Number(claim.Ret);
    if (ret !== OK) throw new DvripError(`a câmera recusou abrir a gravação: ${retText(ret)}`, ret);

    const out: DvripSample = { bytes: 0, ms: 0, ended: false, packets: 0, msgIds: {}, head: "", replies: [], note: null };
    const t0 = Date.now();
    this.write(MSG.PLAY_CTRL, play("DownloadStart"));
    try {
      while (out.bytes < limit.maxBytes) {
        const left = limit.maxMs - (Date.now() - t0);
        if (left <= 0) break;
        let p: Packet;
        try {
          p = await this.next(Math.min(left, this.timeoutMs));
        } catch (e) {
          if (Date.now() - t0 >= limit.maxMs) break;
          out.note = e instanceof Error ? e.message : String(e);
          break;
        }
        out.packets++;
        out.msgIds[p.msg] = (out.msgIds[p.msg] ?? 0) + 1;
        if (p.data.length === 0) { out.ended = true; break; }
        const reply = parseReply(p.data);
        if (reply) {
          if (out.replies.length < 4) out.replies.push(reply);
          const r = Number(reply.Ret);
          if (Number.isFinite(r) && r !== OK) { out.note = `a câmera recusou enviar a gravação: ${retText(r)}`; break; }
          continue;
        }
        if (!out.head) out.head = Buffer.from(p.data.subarray(0, 32)).toString("hex");
        out.bytes += p.data.length;
      }
    } finally {
      out.ms = Date.now() - t0;
      if (!out.bytes && !out.ended && !out.note) out.note = "a câmera abriu a gravação e não mandou vídeo";
      // Avisa a câmera para parar. A resposta não é esperada: quem chama fecha a conexão em seguida.
      try { this.write(MSG.PLAY_CTRL, play("DownloadStop", { Channel: 0 })); } catch { /* conexão já caiu */ }
    }
    return out;
  }

  close(): void {
    const s = this.socket;
    this.socket = null;
    if (!this.failure) this.failure = new DvripError("conexão encerrada");
    s?.destroy();
    this.wake?.();
  }
}

/**
 * O que os primeiros bytes de vídeo dizem. Na família XM cada quadro começa com 00 00 01 e um
 * tipo: FC quadro inteiro (com codec, quadros por segundo e tamanho da imagem), FD quadro
 * parcial, FA som, F9 informação, FE foto.
 */
export function describeHead(hex: string): string {
  const b = Buffer.from(hex, "hex");
  if (b.length < 8 || b[0] !== 0 || b[1] !== 0 || b[2] !== 1) return "formato não reconhecido";
  const tipo = b[3];
  if (tipo === 0xfc || tipo === 0xfe) {
    const codec = tipo === 0xfe ? "foto JPEG" : b[4] === 1 ? "MPEG-4" : b[4] === 2 ? "H.264" : b[4] === 3 ? "H.265" : `codec ${b[4]}`;
    return `quadro inteiro, ${codec}, ${b[5]} quadros/s, ${b[6] * 8}x${b[7] * 8}`;
  }
  if (tipo === 0xfd) return "quadro parcial de vídeo";
  if (tipo === 0xfa) return "som";
  if (tipo === 0xf9) return "bloco de informação";
  return "formato não reconhecido";
}
