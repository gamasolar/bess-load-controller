import { afterEach, describe, expect, it } from "vitest";
import {
  describeHead, DvripClient, DvripError, encodePacket, encodeRaw, LEITURA, MSG, PAGE, parseReply, sofiaHash, splitPackets,
} from "./dvrip";
import { arquivos, FakeCamera, MSG_VIDEO, QUADRO, SESSAO, type FakeOptions } from "./dvrip-fake";

let cam: FakeCamera | null = null;
let cli: DvripClient | null = null;

async function subir(opt: FakeOptions = {}, senha = "", timeoutMs = 2000): Promise<{ cam: FakeCamera; cli: DvripClient }> {
  cam = new FakeCamera(opt);
  await cam.start();
  cli = new DvripClient({ host: "127.0.0.1", port: cam.port, username: "admin", password: senha, timeoutMs });
  return { cam, cli };
}

afterEach(async () => {
  cli?.close();
  await cam?.stop();
  cli = null; cam = null;
});

async function erroDe(p: Promise<unknown>): Promise<DvripError> {
  try { await p; } catch (e) { return e as DvripError; }
  throw new Error("esperava erro e não veio");
}

describe("protocolo nativo: formato", () => {
  it("resumo da senha vazia é o valor conhecido da família", () => {
    expect(sofiaHash("")).toBe("tlJwpbo6");
  });

  it("resumo de qualquer senha tem 8 letras ou números e não é a senha", () => {
    const h = sofiaHash("Segredo#2026");
    expect(h).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(h === sofiaHash("Segredo#2027")).toBe(false);
  });

  it("monta o cabeçalho de 20 bytes e termina o JSON em \\n\\0", () => {
    const p = encodePacket(0x11223344, 7, 1440, { a: 1 });
    expect(p[0]).toBe(0xff);
    expect(p[1]).toBe(0);
    expect(p.readUInt32LE(4)).toBe(0x11223344);
    expect(p.readUInt32LE(8)).toBe(7);
    expect(p.readUInt16LE(14)).toBe(1440);
    expect(p.readUInt32LE(16)).toBe(p.length - 20);
    expect(p.subarray(20).toString("latin1")).toBe('{"a":1}\n\0');
  });

  it("separa pacotes colados e guarda o pedaço incompleto", () => {
    const a = encodePacket(1, 0, 1001, { Ret: 100 });
    const b = encodePacket(1, 1, 1441, { Ret: 119 });
    const tudo = Buffer.concat([a, b]);
    const r1 = splitPackets(tudo.subarray(0, a.length + 9));
    expect(r1.packets.length).toBe(1);
    expect(r1.packets[0].msg).toBe(1001);
    expect(r1.rest.length).toBe(9);
    const r2 = splitPackets(Buffer.concat([r1.rest, tudo.subarray(a.length + 9)]));
    expect(r2.packets.length).toBe(1);
    expect(r2.packets[0].msg).toBe(1441);
    expect(r2.rest.length).toBe(0);
  });

  it("recusa o que não é do protocolo e pacote absurdo", () => {
    expect(() => splitPackets(Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n"))).toThrow(/fora do protocolo/);
    const grande = encodeRaw(1, 0, 1426, Buffer.alloc(0));
    grande.writeUInt32LE(64 * 1024 * 1024, 16);
    expect(() => splitPackets(grande)).toThrow(/grande demais/);
  });

  it("lê resposta em JSON e não confunde com vídeo", () => {
    expect(parseReply(Buffer.from('{"Ret":100}\n\0'))).toEqual({ Ret: 100 });
    expect(parseReply(Buffer.from('{"Nome":"a\u0001b","Ret":100}\n\0'))).toEqual({ Nome: "ab", Ret: 100 });
    expect(parseReply(QUADRO)).toBeNull();
    expect(parseReply(Buffer.alloc(0))).toBeNull();
    expect(parseReply(Buffer.from("[1,2]\n\0"))).toBeNull();
  });

  it("descreve o começo do vídeo", () => {
    expect(describeHead(QUADRO.toString("hex"))).toBe("quadro inteiro, H.264, 20 quadros/s, 1920x1080");
    expect(describeHead("000001fc03190f08")).toBe("quadro inteiro, H.265, 25 quadros/s, 120x64");
    expect(describeHead("000001fd00100000")).toBe("quadro parcial de vídeo");
    expect(describeHead("ffd8ffe000104a46")).toBe("formato não reconhecido");
    expect(describeHead("")).toBe("formato não reconhecido");
  });
});

describe("protocolo nativo: só leitura", () => {
  it("a lista de mensagens é exatamente a de leitura", () => {
    expect([...LEITURA].sort((a, b) => a - b)).toEqual([1000, 1006, 1020, 1420, 1424, 1440, 1452]);
  });

  it("não contém nenhuma mensagem que grava, move ou reinicia", () => {
    // configurar (1040), mover (1400), acertar relógio e reiniciar (1450), usuários (1476 a 1488),
    // enviar arquivo e atualizar firmware (0x5F2, 0x5F5), teclado (1550)
    for (const m of [1040, 1400, 1450, 1476, 1478, 1480, 1484, 1486, 1488, 0x5f2, 0x5f5, 1550]) expect(LEITURA.has(m)).toBe(false);
  });

  it("recusa enviar mensagem fora da lista", async () => {
    const { cli, cam } = await subir();
    await cli.login();
    const cru = cli as unknown as { write(msg: number, body: Record<string, unknown>): void };
    expect(() => cru.write(1450, { Name: "OPMachine", OPMachine: { Action: "Reboot" } })).toThrow(/não é de leitura/);
    expect(cam.received.some((r) => r.msg === 1450)).toBe(false);
  });
});

describe("protocolo nativo: contra a câmera de mentira", () => {
  it("entra, e a senha não viaja em claro", async () => {
    const { cli, cam } = await subir({ password: "Segredo#2026" }, "Segredo#2026");
    const r = await cli.login();
    expect(r).toEqual({ deviceType: "IPC", aliveS: 20, channels: 1 });
    expect(cam.logins).toBe(1);
    expect(JSON.stringify(cam.received[0].body)).not.toContain("Segredo");
    expect(cam.received[0].body?.PassWord).toBe(sofiaHash("Segredo#2026"));
  });

  it("senha recusada vira erro claro e não há segunda tentativa", async () => {
    const { cli, cam } = await subir({ password: "certa" }, "errada");
    const e = await erroDe(cli.login());
    expect(e.name).toBe("DvripError");
    expect(e.ret).toBe(203);
    expect(e.message).toBe("a câmera recusou a entrada: senha incorreta");
    expect(cam.logins).toBe(1);
    expect(cam.connections).toBe(1);
  });

  it("depois de entrar, usa a sessão que a câmera deu", async () => {
    const { cli, cam } = await subir();
    await cli.login();
    expect(await cli.time()).toBe("2026-12-27 16:40:00");
    const pedido = cam.received[cam.received.length - 1];
    expect(pedido.msg).toBe(MSG.TIME_QUERY);
    expect(pedido.session).toBe(SESSAO);
    expect(pedido.body?.SessionID).toBe("0x0000002A");
  });

  it("lê o cartão e o sistema como a câmera devolve", async () => {
    const { cli } = await subir();
    await cli.login();
    const cartao = (await cli.info("StorageInfo")) as { Partition: { TotalSpace: string }[] }[];
    expect(cartao[0].Partition[0].TotalSpace).toBe("0x0001D800");
    const sistema = (await cli.info("SystemInfo")) as Record<string, string>;
    expect(sistema.HardWare).toBe("XM530");
  });

  it("lista as gravações em páginas de 64, sem repetir", async () => {
    const { cli, cam } = await subir({ files: arquivos(70) });
    await cli.login();
    const r = await cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" });
    expect(r.files.length).toBe(70);
    expect(r.pages).toBe(2);
    expect(r.truncated).toBe(false);
    expect(new Set(r.files.map((f) => f.name)).size).toBe(70);
    expect(r.files[0]).toEqual({ begin: "2026-12-27 00:00:00", end: "2026-12-27 00:10:00", name: arquivos(1)[0].FileName, length: "0x0000A000" });
    const consultas = cam.received.filter((x) => x.msg === MSG.FILE_QUERY).map((x) => (x.body?.OPFileQuery as Record<string, unknown>).BeginTime);
    expect(consultas).toEqual(["2026-12-27 00:00:00", arquivos(70)[PAGE - 1].BeginTime]);
  });

  it("com exatamente 64 gravações não fica pedindo para sempre", async () => {
    const { cli } = await subir({ files: arquivos(PAGE) });
    await cli.login();
    const r = await cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" });
    expect(r.files.length).toBe(PAGE);
    expect(r.pages).toBe(2);
    expect(r.truncated).toBe(false);
  });

  it("para no limite de páginas e avisa que cortou", async () => {
    const { cli } = await subir({ files: [...arquivos(144, "2026-12-26"), ...arquivos(144, "2026-12-27")] });
    await cli.login();
    const r = await cli.listFiles({ begin: "2026-12-26 00:00:00", end: "2026-12-27 23:59:59", maxPages: 2 });
    expect(r.pages).toBe(2);
    expect(r.truncated).toBe(true);
    expect(r.files.length).toBe(PAGE * 2 - 1);
  });

  it("sem gravação no período devolve lista vazia, não erro", async () => {
    const { cli } = await subir({ files: arquivos(10) });
    await cli.login();
    const r = await cli.listFiles({ begin: "2026-12-20 00:00:00", end: "2026-12-20 23:59:59" });
    expect(r).toEqual({ files: [], pages: 1, truncated: false });
  });

  it("lista recusada pela câmera vira erro com o motivo", async () => {
    const { cli } = await subir({ modo: "recusa" });
    await cli.login();
    const e = await erroDe(cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" }));
    expect(e.ret).toBe(107);
    expect(e.message).toBe("a câmera recusou a lista de gravações: usuário sem permissão");
  });

  it("resposta atrasada de um pedido não é lida como resposta do pedido seguinte", async () => {
    const { cli } = await subir({ modo: "relogioLento", files: arquivos(3) }, "", 150);
    await cli.login();
    const e = await erroDe(cli.time());
    expect(e.message).toBe("a câmera não respondeu a tempo");
    // a hora chega 250 ms depois de o pedido ter desistido; o pedido seguinte a encontra na fila
    await new Promise((r) => setTimeout(r, 500));
    const sistema = (await cli.info("SystemInfo")) as Record<string, string>;
    expect(sistema.HardWare).toBe("XM530");
    expect(cli.stale).toBe(1);
    const r = await cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" });
    expect(r.files.length).toBe(3);
  });

  it("\"deu certo\" sem lista vira erro, não \"nenhuma gravação\"", async () => {
    const { cli } = await subir({ modo: "listaOca" });
    await cli.login();
    const e = await erroDe(cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" }));
    expect(e.message).toBe("a câmera respondeu à lista de gravações sem a lista");
  });

  it("entende respostas que chegam em pedaços", async () => {
    const { cli } = await subir({ modo: "picado", files: arquivos(3) });
    await cli.login();
    expect(await cli.time()).toBe("2026-12-27 16:40:00");
    const r = await cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" });
    expect(r.files.length).toBe(3);
  });

  it("leitura de teste para no limite de bytes e avisa a câmera para parar", async () => {
    const { cli, cam } = await subir({ files: arquivos(2), videoBytes: 4 * 1024 * 1024 });
    await cli.login();
    const f = arquivos(2)[0];
    const a = await cli.sample({ name: f.FileName, begin: f.BeginTime, end: f.EndTime }, { maxBytes: 64 * 1024, maxMs: 5000 });
    expect(a.bytes).toBe(64 * 1024);
    expect(a.ended).toBe(false);
    expect(a.note).toBeNull();
    expect(a.head.startsWith(QUADRO.toString("hex"))).toBe(true);
    expect(a.msgIds).toEqual({ [MSG_VIDEO]: 16 });
    await new Promise((r) => setTimeout(r, 50));
    const acoes = cam.received.filter((x) => x.msg === MSG.PLAY_CLAIM || x.msg === MSG.PLAY_CTRL).map((x) => (x.body?.OPPlayBack as Record<string, unknown>).Action);
    expect(acoes).toEqual(["Claim", "DownloadStart", "DownloadStop"]);
    const param = (cam.received.find((x) => x.msg === MSG.PLAY_CLAIM)?.body?.OPPlayBack as Record<string, unknown>).Parameter as Record<string, unknown>;
    expect(param.FileName).toBe(f.FileName);
  });

  it("leitura de teste de arquivo pequeno termina quando a câmera avisa o fim", async () => {
    const { cli } = await subir({ files: arquivos(1), videoBytes: 10_000 });
    await cli.login();
    const f = arquivos(1)[0];
    const a = await cli.sample({ name: f.FileName, begin: f.BeginTime, end: f.EndTime }, { maxBytes: 1024 * 1024, maxMs: 5000 });
    expect(a.bytes).toBe(10_000);
    expect(a.ended).toBe(true);
    expect(a.packets).toBe(4);
  });

  it("leitura de teste de arquivo vazio termina sem vídeo", async () => {
    const { cli } = await subir({ videoBytes: 0 });
    await cli.login();
    const a = await cli.sample({ name: "x.h264", begin: "2026-12-27 00:00:00", end: "2026-12-27 00:10:00" }, { maxBytes: 1024, maxMs: 300 });
    expect(a.bytes).toBe(0);
    expect(a.ended).toBe(true);
    expect(a.head).toBe("");
    expect(a.note).toBeNull();
  });

  it("leitura de teste respeita o limite de tempo quando a câmera não manda nada", async () => {
    const { cli, cam } = await subir({ modo: "semVideo" });
    await cli.login();
    const t0 = Date.now();
    const a = await cli.sample({ name: "x.h264", begin: "2026-12-27 00:00:00", end: "2026-12-27 00:10:00" }, { maxBytes: 1024, maxMs: 300 });
    expect(Date.now() - t0 < 1500).toBe(true);
    expect(a.bytes).toBe(0);
    expect(a.ended).toBe(false);
    expect(a.note).toBe("a câmera abriu a gravação e não mandou vídeo");
    await new Promise((r) => setTimeout(r, 50));
    expect(cam.received[cam.received.length - 1].msg).toBe(MSG.PLAY_CTRL);
  });

  it("câmera muda: erro no tempo combinado, sem ficar pendurado", async () => {
    const { cli } = await subir({ modo: "mudo" }, "", 300);
    const t0 = Date.now();
    const e = await erroDe(cli.login());
    expect(e.message).toBe("a câmera não respondeu a tempo");
    expect(Date.now() - t0 < 1500).toBe(true);
  });

  it("resposta que não é do protocolo: erro que diz isso", async () => {
    const { cli } = await subir({ modo: "lixo" });
    const e = await erroDe(cli.login());
    expect(e.message).toMatch(/fora do protocolo esperado/);
  });

  it("porta fechada: erro de conexão", async () => {
    const livre = new FakeCamera();
    await livre.start();
    const porta = livre.port;
    await livre.stop();
    cli = new DvripClient({ host: "127.0.0.1", port: porta, username: "admin", password: "", timeoutMs: 1000 });
    const e = await erroDe(cli.login());
    expect(e.message).toMatch(/não aceitou a conexão/);
  });

  it("numa sessão completa só saem mensagens de leitura", async () => {
    const { cli, cam } = await subir({ files: arquivos(70), videoBytes: 20_000 });
    await cli.login();
    await cli.time();
    await cli.info("SystemInfo");
    await cli.info("StorageInfo");
    const r = await cli.listFiles({ begin: "2026-12-27 00:00:00", end: "2026-12-27 23:59:59" });
    await cli.sample(r.files[0], { maxBytes: 8192, maxMs: 2000 });
    await new Promise((r2) => setTimeout(r2, 50));
    expect(cli.sent.length > 6).toBe(true);
    for (const m of cli.sent) expect(LEITURA.has(m)).toBe(true);
    for (const x of cam.received) expect(LEITURA.has(x.msg)).toBe(true);
    expect(cam.received.length).toBe(cli.sent.length);
  });

  it("mantém a sessão viva quando as leituras demoram", async () => {
    const { cli, cam } = await subir();
    await cli.login();
    // faz de conta que o último sinal foi há 15 s (a câmera pede um a cada 20 s)
    (cli as unknown as { lastAlive: number }).lastAlive = Date.now() - 15_000;
    await cli.time();
    expect(cam.received.map((x) => x.msg)).toEqual([MSG.LOGIN, MSG.KEEP_ALIVE, MSG.TIME_QUERY]);
  });
});
