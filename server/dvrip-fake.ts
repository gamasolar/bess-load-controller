/**
 * Câmera de mentira para os testes do protocolo nativo (`dvrip.test.ts`,
 * `camera-sd.test.ts`). Só os testes usam; o aplicativo não importa este arquivo.
 *
 * Responde às mensagens de leitura como a referência descreve e guarda tudo o que
 * recebeu, para o teste conferir o que o cliente mandou.
 */

import { createServer, type Server, type Socket } from "node:net";
import { encodePacket, encodeRaw, MSG, PAGE, parseReply, sofiaHash, splitPackets } from "./dvrip";

export interface FakeFile { BeginTime: string; EndTime: string; FileName: string; FileLength: string }

export interface FakeOptions {
  username?: string;
  password?: string;
  files?: FakeFile[];
  relogio?: string;
  /**
   * normal: responde tudo. mudo: aceita a conexão e não responde. lixo: responde com texto
   * que não é do protocolo. picado: responde em pedaços pequenos. recusa: nega a lista de
   * gravações. semRelogio: não responde ao pedido do relógio. semVideo: abre a gravação e
   * não manda nada. relogioLento: responde ao relógio só depois de 400 ms. listaOca: responde
   * à lista de gravações com "deu certo" e sem lista.
   */
  modo?: "normal" | "mudo" | "lixo" | "picado" | "recusa" | "semRelogio" | "semVideo" | "relogioLento" | "listaOca";
  /** Tamanho da "gravação" que a leitura de teste recebe. */
  videoBytes?: number;
}

/** Primeiros bytes de um quadro inteiro H.264, 20 quadros/s, 1920x1080. */
export const QUADRO = Buffer.from([0x00, 0x00, 0x01, 0xfc, 0x02, 20, 240, 135]);
export const SESSAO = 0x2a;
/** Mensagem dos pacotes de vídeo da câmera de mentira. */
export const MSG_VIDEO = 1426;

export function arquivos(n: number, dia = "2026-12-27"): FakeFile[] {
  const out: FakeFile[] = [];
  for (let i = 0; i < n; i++) {
    const h = String(Math.floor(i / 6)).padStart(2, "0");
    const m = String((i % 6) * 10).padStart(2, "0");
    const fim = i % 6 === 5 ? `${String(Math.floor(i / 6) + 1).padStart(2, "0")}:00:00` : `${h}:${String((i % 6) * 10 + 10).padStart(2, "0")}:00`;
    out.push({ BeginTime: `${dia} ${h}:${m}:00`, EndTime: `${dia} ${fim}`, FileName: `/idea0/${dia}/001/${h}.${m}.00-${fim.replace(/:/g, ".")}[R][@${i.toString(16)}][0].h264`, FileLength: "0x0000A000" });
  }
  return out;
}

export class FakeCamera {
  port = 0;
  logins = 0;
  connections = 0;
  readonly received: { msg: number; session: number; body: Record<string, unknown> | null }[] = [];
  private server: Server | null = null;
  private sockets = new Set<Socket>();

  constructor(private readonly opt: FakeOptions = {}) {}

  async start(): Promise<void> {
    this.server = createServer((s) => this.onSocket(s));
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    const a = this.server.address();
    this.port = typeof a === "object" && a ? a.port : 0;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
  }

  private onSocket(s: Socket): void {
    this.connections++;
    this.sockets.add(s);
    const modo = this.opt.modo ?? "normal";
    let rest: Buffer = Buffer.alloc(0);
    let seq = 0;
    let enviando = false;
    s.on("error", () => { /* o teste fecha no meio de propósito */ });
    s.on("close", () => { enviando = false; this.sockets.delete(s); });

    const out = (buf: Buffer) => {
      if (s.destroyed) return;
      if (modo !== "picado") { s.write(buf); return; }
      // três pedaços: meio do cabeçalho, resto do cabeçalho com o começo dos dados, fim
      const a = buf.subarray(0, 7); const b = buf.subarray(7, 27); const c = buf.subarray(27);
      s.write(a);
      setTimeout(() => { if (!s.destroyed) s.write(b); }, 5);
      setTimeout(() => { if (!s.destroyed) s.write(c); }, 10);
    };
    const reply = (msg: number, body: Record<string, unknown>) => out(encodePacket(SESSAO, seq++, msg + 1, body));

    s.on("data", (chunk: Buffer) => {
      const parsed = splitPackets(rest.length ? Buffer.concat([rest, chunk]) : chunk);
      rest = parsed.rest;
      for (const p of parsed.packets) {
        const body = parseReply(p.data);
        this.received.push({ msg: p.msg, session: p.session, body });
        if (modo === "mudo") continue;
        if (modo === "lixo") { s.write("HTTP/1.1 400 Bad Request\r\n\r\n"); continue; }

        if (p.msg === MSG.LOGIN) {
          this.logins++;
          const ok = body?.UserName === (this.opt.username ?? "admin") && body?.PassWord === sofiaHash(this.opt.password ?? "");
          reply(p.msg, ok
            ? { AliveInterval: 20, ChannelNum: 1, "DeviceType ": "IPC", ExtraChannel: 0, Ret: 100, SessionID: "0x0000002A" }
            : { Ret: 203 });
        } else if (p.msg === MSG.KEEP_ALIVE) {
          reply(p.msg, { Name: "KeepAlive", Ret: 100, SessionID: "0x0000002A" });
        } else if (p.msg === MSG.TIME_QUERY) {
          const hora = { Name: "OPTimeQuery", OPTimeQuery: this.opt.relogio ?? "2026-12-27 16:40:00", Ret: 100, SessionID: "0x0000002A" };
          if (modo === "relogioLento") setTimeout(() => reply(p.msg, hora), 400);
          else if (modo !== "semRelogio") reply(p.msg, hora);
        } else if (p.msg === MSG.INFO) {
          if (body?.Name === "StorageInfo") {
            reply(p.msg, { Name: "StorageInfo", Ret: 100, StorageInfo: [{ PartNumber: 1, PlysicalNo: 0, Partition: [{ DirverType: 0, IsCurrent: true, RemainSpace: "0x00000400", TotalSpace: "0x0001D800" }, { RemainSpace: "0x00000000", TotalSpace: "0x00000000" }] }] });
          } else {
            reply(p.msg, { Name: "SystemInfo", Ret: 100, SystemInfo: { BuildTime: "2025-03-01 10:00:00", HardWare: "XM530", SerialNo: "SERIE-SECRETA-0001", SoftWareVersion: "V5.00.R02" } });
          }
        } else if (p.msg === MSG.FILE_QUERY) {
          if (modo === "recusa") { reply(p.msg, { Name: "OPFileQuery", Ret: 107 }); continue; }
          if (modo === "listaOca") { reply(p.msg, { Name: "OPFileQuery", Ret: 100 }); continue; }
          const q = (body?.OPFileQuery ?? {}) as Record<string, unknown>;
          const de = String(q.BeginTime ?? ""); const ate = String(q.EndTime ?? "");
          const todos = (this.opt.files ?? []).filter((f) => f.BeginTime >= de && f.BeginTime <= ate);
          reply(p.msg, todos.length ? { Name: "OPFileQuery", OPFileQuery: todos.slice(0, PAGE), Ret: 100 } : { Name: "OPFileQuery", Ret: 119 });
        } else if (p.msg === MSG.PLAY_CLAIM) {
          reply(p.msg, { Name: "OPPlayBack", Ret: 100, SessionID: "0x0000002A" });
        } else if (p.msg === MSG.PLAY_CTRL) {
          const acao = String(((body?.OPPlayBack ?? {}) as Record<string, unknown>).Action ?? "");
          if (acao === "DownloadStop") { enviando = false; reply(p.msg, { Name: "OPPlayBack", Ret: 100 }); continue; }
          if (acao !== "DownloadStart" || modo === "semVideo") continue;
          enviando = true;
          let falta = this.opt.videoBytes ?? 64 * 1024;
          let primeiro = true;
          const manda = () => {
            if (!enviando || s.destroyed) return;
            if (falta <= 0) { s.write(encodeRaw(SESSAO, seq++, MSG_VIDEO, Buffer.alloc(0))); enviando = false; return; }
            const n = Math.min(4096, falta);
            const dados = Buffer.alloc(n, 0x55);
            if (primeiro) { QUADRO.copy(dados, 0, 0, Math.min(QUADRO.length, n)); primeiro = false; }
            falta -= n;
            s.write(encodeRaw(SESSAO, seq++, MSG_VIDEO, dados));
            setImmediate(manda);
          };
          manda();
        }
      }
    });
  }
}
