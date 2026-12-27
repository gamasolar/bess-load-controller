import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import {
  conclusao, escolherAmostra, escreverHora, lerArgs, lerHora, linhas, nomeServico, perfilG, periodo, portasConhecidas,
  resumoCartao, resumoSistema, retratoDoCartao, tituloHtml, type Retrato, type SdTarget,
} from "./camera-sd";
import { LEITURA, sofiaHash, type DvripFile } from "./dvrip";
import { arquivos, FakeCamera, type FakeOptions } from "./dvrip-fake";
import type { OnvifService } from "./onvif";

const NS = "http://www.onvif.org/";
const BASICOS: OnvifService[] = [
  { namespace: NS + "ver10/device/wsdl", xaddr: "http://x/onvif/device_service", version: "2.40" },
  { namespace: NS + "ver10/media/wsdl", xaddr: "http://x/onvif/media_service", version: "2.60" },
  { namespace: NS + "ver20/ptz/wsdl", xaddr: "http://x/onvif/ptz_service", version: "2.40" },
];
const PERFIL_G: OnvifService[] = [
  ...BASICOS,
  { namespace: NS + "ver10/recording/wsdl", xaddr: "http://x/onvif/recording", version: "2.50" },
  { namespace: NS + "ver10/search/wsdl", xaddr: "http://x/onvif/search", version: "2.42" },
  { namespace: NS + "ver10/replay/wsdl", xaddr: "http://x/onvif/replay", version: "2.21" },
];

const SENHA = "Segredo#2026";
let cam: FakeCamera | null = null;
let pagina: Server | null = null;

function onvifDeMentira(servicos: OnvifService[] | Error): SdTarget["onvif"] {
  return {
    getDeviceInformation: async () => ({ manufacturer: "ONVIF_ICAMERA", model: "JM800S5_AF", firmware: "V3.4.2.2", serial: "SERIE-SECRETA-0001", hardwareId: "HW-SECRETO" }),
    getDeviceTime: async () => new Date("2026-12-27T19:40:00Z"),
    getServices: async () => { if (servicos instanceof Error) throw servicos; return servicos; },
  };
}

async function montar(opt: FakeOptions | null, servicos: OnvifService[] | Error = BASICOS): Promise<SdTarget> {
  pagina = createServer((_req, res) => { res.setHeader("Server", "uc-httpd 1.0.0"); res.end("<html><head><title>\n NETSurveillance WEB </title></head></html>"); });
  await new Promise<void>((r) => pagina!.listen(0, "127.0.0.1", r));
  const a = pagina.address();
  const httpPort = typeof a === "object" && a ? a.port : 0;
  let dvripPort: number;
  if (opt) {
    cam = new FakeCamera({ password: SENHA, ...opt });
    await cam.start();
    dvripPort = cam.port;
  } else {
    // uma porta que acabou de ser liberada: ninguém escuta nela
    const livre = new FakeCamera();
    await livre.start();
    dvripPort = livre.port;
    await livre.stop();
  }
  return { host: "127.0.0.1", httpBase: `http://127.0.0.1:${httpPort}`, rtspPort: httpPort, username: "admin", password: SENHA, onvif: onvifDeMentira(servicos), dvripPort };
}

afterEach(async () => {
  await cam?.stop();
  if (pagina) await new Promise<void>((r) => pagina!.close(() => r()));
  cam = null; pagina = null;
});

const RAPIDO = { folgaMs: 0, timeoutMs: 1500, agora: () => new Date("2026-12-27T19:40:00Z") };

function semSegredo(r: Retrato): void {
  const tudo = JSON.stringify(r) + "\n" + linhas(r).join("\n");
  expect(tudo).not.toContain(SENHA);
  expect(tudo).not.toContain(sofiaHash(SENHA));
  expect(tudo).not.toContain("SERIE-SECRETA");
  expect(tudo).not.toContain("HW-SECRETO");
}

describe("sonda do cartão: peças", () => {
  it("lê os argumentos", () => {
    expect(lerArgs([])).toEqual({ id: 1, horas: 24, amostra: false });
    expect(lerArgs(["2", "--horas", "48", "--amostra"])).toEqual({ id: 2, horas: 48, amostra: true });
    expect(() => lerArgs(["--horas", "0"])).toThrow(/entre 1 e 168/);
    expect(() => lerArgs(["--horas"])).toThrow(/entre 1 e 168/);
    expect(() => lerArgs(["--apagar"])).toThrow(/argumento desconhecido/);
  });

  it("hora da câmera vai e volta sem mexer em fuso", () => {
    const ms = lerHora("2026-12-27 16:40:05");
    expect(ms == null).toBe(false);
    expect(escreverHora(ms!)).toBe("2026-12-27 16:40:05");
    expect(lerHora("ontem")).toBeNull();
  });

  it("período sai do relógio da câmera e atravessa a meia-noite", () => {
    expect(periodo("2026-12-27 01:30:00", 24, new Date(0))).toEqual({ de: "2026-12-26 01:30:00", ate: "2026-12-27 01:31:00", base: "camera" });
    expect(periodo("2027-01-01 00:10:00", 2, new Date(0))).toEqual({ de: "2026-12-31 22:10:00", ate: "2027-01-01 00:11:00", base: "camera" });
  });

  it("sem o relógio da câmera, usa o do servidor com folga para qualquer fuso", () => {
    expect(periodo(null, 24, new Date("2026-12-27T19:40:00Z"))).toEqual({ de: "2026-12-26 05:40:00", ate: "2026-12-28 09:40:00", base: "servidor" });
    expect(periodo("lixo", 24, new Date("2026-12-27T19:40:00Z")).base).toBe("servidor");
  });

  it("a leitura de teste escolhe a gravação mais recente já fechada", () => {
    const f = (begin: string, end: string): DvripFile => ({ begin, end, name: begin, length: null });
    const lista = [f("2026-12-27 16:30:00", "2026-12-27 16:40:00"), f("2026-12-27 16:10:00", "2026-12-27 16:20:00"), f("2026-12-27 16:20:00", "2026-12-27 16:30:00")];
    expect(escolherAmostra(lista, "2026-12-27 16:40:10")?.begin).toBe("2026-12-27 16:20:00");
    expect(escolherAmostra(lista, "2026-12-27 18:00:00")?.begin).toBe("2026-12-27 16:30:00");
    expect(escolherAmostra(lista, null)?.begin).toBe("2026-12-27 16:20:00");
    expect(escolherAmostra([lista[0]], null)?.begin).toBe("2026-12-27 16:30:00");
    expect(escolherAmostra([], null)).toBeNull();
  });

  it("reconhece os serviços de gravação do padrão", () => {
    expect(nomeServico(NS + "ver10/search/wsdl")).toBe("busca de gravações");
    expect(nomeServico("http://fabricante/coisa")).toBe("http://fabricante/coisa");
    expect(perfilG(BASICOS)).toEqual({ gravacao: false, busca: false, reproducao: false });
    expect(perfilG(PERFIL_G)).toEqual({ gravacao: true, busca: true, reproducao: true });
  });

  it("não confere a mesma porta duas vezes", () => {
    const p = portasConhecidas(80, 554, 34567).map((x) => x.porta);
    expect(p).toEqual([80, 554, 34567, 8899, 8000, 37777, 9000]);
    expect(portasConhecidas(8899, 554, 34567).map((x) => x.porta)).toEqual([8899, 554, 34567, 80, 8000, 37777, 9000]);
  });

  it("resume o cartão e deixa o número de série de fora do sistema", () => {
    expect(resumoCartao([{ Partition: [{ TotalSpace: "0x0001D800", RemainSpace: "0x00000400" }, { TotalSpace: "0x00000000", RemainSpace: "0x00000000" }] }])).toEqual([{ totalMb: 120832, livreMb: 1024 }]);
    expect(resumoCartao([])).toEqual([]);
    expect(resumoCartao(null)).toBeNull();
    expect(resumoSistema({ HardWare: "XM530", SerialNo: "abc", SoftWareVersion: "V5" })).toEqual({ SoftWareVersion: "V5", HardWare: "XM530" });
    expect(resumoSistema("x")).toBeNull();
  });

  it("tira o título da página", () => {
    expect(tituloHtml("<html><TITLE>\n NETSurveillance  WEB </TITLE>")).toBe("NETSurveillance WEB");
    expect(tituloHtml("<html></html>")).toBeNull();
  });
});

describe("sonda do cartão: contra a câmera de mentira", () => {
  it("lista as gravações, mede a leitura de teste e conclui que há caminho", async () => {
    const alvo = await montar({ files: arquivos(100), videoBytes: 1024 * 1024 });
    const r = await retratoDoCartao(alvo, { ...RAPIDO, amostra: true, amostraBytes: 32 * 1024 });
    expect(r.onvif.aparelho).toEqual({ fabricante: "ONVIF_ICAMERA", modelo: "JM800S5_AF", firmware: "V3.4.2.2" });
    expect(r.onvif.relogioUtc).toBe("2026-12-27T19:40:00.000Z");
    expect(r.onvif.servicos.map((s) => s.nome)).toEqual(["dispositivo", "vídeo", "movimento"]);
    expect(r.portas.find((p) => p.porta === alvo.dvripPort)?.aberta).toBe(true);
    expect("erro" in r.pagina ? null : r.pagina).toEqual({ status: 200, servidor: "uc-httpd 1.0.0", autenticacao: null, titulo: "NETSurveillance WEB" });
    const n = r.nativo!;
    expect(n.entrou).toBe(true);
    expect(n.relogio).toBe("2026-12-27 16:40:00");
    expect(n.sistema).toEqual({ SoftWareVersion: "V5.00.R02", HardWare: "XM530", BuildTime: "2025-03-01 10:00:00" });
    expect(n.cartao).toEqual([{ totalMb: 120832, livreMb: 1024 }]);
    expect(n.gravacoes?.total).toBe(100);
    expect(n.gravacoes?.base).toBe("camera");
    expect(n.gravacoes?.de).toBe("2026-12-26 16:40:00");
    expect(n.gravacoes?.exemplos.length).toBe(6);
    expect(n.amostra?.bytes).toBe(32 * 1024);
    expect(n.amostra?.formato).toBe("quadro inteiro, H.264, 20 quadros/s, 1920x1080");
    // a última gravação da lista termina às 16:40 em ponto: pode estar aberta, então a escolhida é a anterior
    expect(n.amostra?.arquivo).toBe(arquivos(100)[98].FileName);
    expect(n.avisos).toEqual([]);
    for (const m of n.enviadas) expect(LEITURA.has(m)).toBe(true);
    expect(r.conclusao.length).toBe(3);
    expect(r.conclusao[0]).toMatch(/não anuncia serviço de gravação/);
    expect(r.conclusao[1]).toMatch(/lista 100 gravações entre 2026-12-27 00:00:00 e 2026-12-27 16:40:00\. Dá para montar a linha do tempo/);
    expect(r.conclusao[2]).toMatch(/^Leitura de teste: 32 kB em /);
    expect(cam!.logins).toBe(1);
    semSegredo(r);
  });

  it("sem pedir a leitura de teste, não abre nenhuma gravação", async () => {
    const alvo = await montar({ files: arquivos(5) });
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.nativo?.amostra).toBeNull();
    expect(r.nativo?.enviadas).toEqual([1000, 1452, 1020, 1020, 1440]);
    expect(cam!.received.some((x) => x.msg === 1424 || x.msg === 1420)).toBe(false);
  });

  it("senha recusada: uma tentativa só, e a conclusão manda não repetir", async () => {
    const alvo = await montar({ files: arquivos(5), password: "outra" });
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.nativo?.entrou).toBe(false);
    expect(r.nativo?.erro).toBe("a câmera recusou a entrada: senha incorreta");
    expect(cam!.logins).toBe(1);
    expect(cam!.connections).toBe(2); // a conferência da porta e a entrada
    expect(r.conclusao[1]).toMatch(/a entrada falhou \(a câmera recusou a entrada: senha incorreta\)\. Não repetir/);
    expect(r.conclusao[2]).toMatch(/^Nenhum caminho conhecido entregou as gravações/);
    semSegredo(r);
  });

  it("porta do protocolo nativo fechada: nada é tentado e o retrato ajuda a identificar a câmera", async () => {
    const alvo = await montar(null);
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.nativo).toBeNull();
    expect(r.conclusao[1]).toBe("Protocolo nativo: a porta está fechada. Esse caminho não existe nesta câmera.");
    expect(r.conclusao[2]).toMatch(/ONVIF_ICAMERA JM800S5_AF, firmware V3\.4\.2\.2; página: uc-httpd 1\.0\.0, NETSurveillance WEB; portas abertas: /);
    expect(linhas(r).join("\n")).toContain("porta fechada, nada tentado");
  });

  it("câmera que anuncia gravações pelo padrão: esse é o caminho preferido", async () => {
    const alvo = await montar(null, PERFIL_G);
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.onvif.perfilG).toEqual({ gravacao: true, busca: true, reproducao: true });
    expect(r.conclusao[0]).toMatch(/anuncia busca e reprodução de gravações\. É o caminho preferido/);
    expect(r.conclusao.length).toBe(2);
  });

  it("ONVIF sem resposta não derruba o resto", async () => {
    const alvo = await montar({ files: arquivos(3) }, new Error("câmera não respondeu (timeout)"));
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.onvif.erros).toEqual(["serviços: câmera não respondeu (timeout)"]);
    expect(r.conclusao[0]).toBe("Padrão ONVIF: não foi possível ler os serviços da câmera.");
    expect(r.nativo?.gravacoes?.total).toBe(3);
  });

  it("câmera que não informa o relógio: usa o do servidor e ainda lista", async () => {
    const alvo = await montar({ files: arquivos(12), modo: "semRelogio" });
    const r = await retratoDoCartao(alvo, { ...RAPIDO, timeoutMs: 300 });
    expect(r.nativo?.relogio).toBeNull();
    expect(r.nativo?.avisos).toEqual(["relógio: a câmera não respondeu a tempo"]);
    expect(r.nativo?.gravacoes?.base).toBe("servidor");
    expect(r.nativo?.gravacoes?.total).toBe(12);
  });

  it("cartão sem gravação no período: diz isso, sem inventar caminho", async () => {
    const alvo = await montar({ files: arquivos(12, "2026-12-01") });
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.nativo?.gravacoes?.total).toBe(0);
    expect(r.conclusao[1]).toMatch(/não há gravação entre 2026-12-26 16:40:00 e 2026-12-27 16:41:00/);
    expect(r.conclusao[2]).toMatch(/^Nenhum caminho conhecido/);
  });

  it("lista recusada: a conclusão traz o motivo e não diz que o cartão está vazio", async () => {
    const alvo = await montar({ modo: "recusa" });
    const r = await retratoDoCartao(alvo, RAPIDO);
    expect(r.nativo?.gravacoes).toBeNull();
    expect(r.conclusao[1]).toBe("Protocolo nativo: a entrada funcionou, mas a lista de gravações falhou (lista de gravações: a câmera recusou a lista de gravações: usuário sem permissão).");
  });

  it("conclusão avisa quando a leitura de teste não trouxe vídeo", () => {
    const base = { onvif: { aparelho: null, relogioUtc: null, servicos: [], perfilG: perfilG([]), erros: [] }, portas: [], pagina: { erro: "x" } };
    const f: DvripFile = { begin: "2026-12-27 10:00:00", end: "2026-12-27 10:10:00", name: "a", length: null };
    const c = conclusao({
      ...base,
      nativo: {
        entrou: true, erro: null, tipo: null, canais: null, relogio: null, sistema: null, cartao: null, avisos: [], enviadas: [],
        gravacoes: { de: "a", ate: "b", base: "camera", total: 1, paginas: 1, cortada: true, primeira: f, ultima: f, exemplos: [f] },
        amostra: { bytes: 0, ms: 300, ended: false, packets: 0, msgIds: {}, head: "", replies: [], note: "a câmera abriu a gravação e não mandou vídeo", arquivo: "a", formato: "sem vídeo", kbps: null },
      },
    });
    expect(c[1]).toMatch(/lista 1 ou mais gravações/);
    expect(c[2]).toBe("Leitura de teste: a câmera não mandou vídeo (a câmera abriu a gravação e não mandou vídeo).");
  });
});
