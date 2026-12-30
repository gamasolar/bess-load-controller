/**
 * API do agente de WhatsApp (gama-agentes docs/14, 23/12/2026): o cliente dono da planta consulta o
 * estado e dá ordens às cargas (bombas, rede dos poços) pelo Helio.
 *
 *   GET  /api/agente/v1/sites?contato=<id na agenda>      → sites do contato, com o estado de cada um
 *   POST /api/agente/v1/ordens                             → grava a ordem para a guarda do Pi
 *        { contato, site, carga: "bombas"|"pocos", acao: "ligar"|"desligar"|"automatico",
 *          prazo?: "amanha"|"nova-ordem" (só desligar), por }
 *
 * Quem decide o liga/desliga é a guarda do Pi (v2.5+): a ordem vai para /home/gama/ordem.json pelo
 * ssh (chave id_bess_pi) e a guarda a segue no ciclo seguinte (30 s). Nunca se escreve no relé daqui:
 * a guarda re-arma o relé a cada ciclo e desfaria a escrita. Ligar vale até o piso de SOC da carga.
 *
 * Configuração (.env):
 *   AGENTE_API_KEY=<segredo>                           cabeçalho `apikey`; sem ela a API responde 503
 *   AGENTE_SITES_POR_CONTATO=<uuid>:piscinao,barragem  (ponto e vírgula separa contatos)
 *   PI_HOSTS=barragem=192.168.88.248,piscinao=192.168.89.253
 *   PI_SSH_KEY=/home/gama/.ssh/id_bess_pi              (padrão)
 */
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import os from "node:os";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { createServer, type Server } from "node:http";
import { z } from "zod";

export type Carga = "bombas" | "pocos";
export const CARGAS: readonly Carga[] = ["bombas", "pocos"];
export type AcaoOrdem = "ligar" | "desligar" | "automatico";

export interface RegraCarga {
  liga: number;
  desliga: number;
  ini: string;
  fim: string;
}

export interface LinhaGuarda {
  hora: string;
  soc: number | null;
  /** estado de cada carga ativa, na ordem da guarda (bombas antes dos poços) */
  estados: Partial<Record<Carga, "ON" | "OFF">>;
  /** a guarda leu o relé neste ciclo? Sem isso, "estados" é só o que ela pediu, não o que o relé fez */
  releRespondeu: boolean;
  motivo: string;
}

export interface OrdemPi {
  acao: "ligar" | "desligar";
  id: string;
  por: string;
  em: string;
  ate: string | null;
}

export interface EstadoOrdemPi {
  id: string;
  acao?: string | null;
  situacao: string;
  motivo?: string;
}

export interface LeituraPi {
  ativa: boolean;
  aceitaOrdens: boolean;
  regra: Partial<Record<Carga, RegraCarga>>;
  manual: boolean;
  linha: LinhaGuarda | null;
  ordens: Partial<Record<Carga, OrdemPi>>;
  estadoOrdens: Partial<Record<string, EstadoOrdemPi>>;
  /** quando a guarda gravou o estado das ordens (ISO); null = nunca gravou */
  estadoEm: string | null;
}

export interface CanalPi {
  ler(slug: string, opcoes?: { timeoutMs?: number }): Promise<LeituraPi>;
  gravarOrdens(slug: string, ordens: Partial<Record<Carga, OrdemPi>>): Promise<void>;
}

// ── leitura do que o Pi devolve (funções puras) ─────────────────────────────

/** `systemctl show guarda -p Environment --value` → mapa (valores sem espaço, como na guarda). */
export function parseEnvSystemd(texto: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const par of texto.trim().split(/\s+/)) {
    const i = par.indexOf("=");
    if (i > 0) env[par.slice(0, i)] = par.slice(i + 1);
  }
  return env;
}

/** Os mesmos padrões da guarda (tools/pi/guarda.py): o que não vem no ambiente é o padrão aprovado. */
export function regraDoPi(env: Record<string, string>): Partial<Record<Carga, RegraCarga>> {
  const regra: Partial<Record<Carga, RegraCarga>> = {};
  if ((env.BOMBAS_ATIVO ?? "1") === "1")
    regra.bombas = {
      liga: Number(env.SOC_ARMA ?? 85),
      desliga: Number(env.SOC_PARA ?? 60),
      ini: env.HORA_INI ?? "09:00",
      fim: env.HORA_FIM ?? "16:30",
    };
  if ((env.POCOS_ATIVO ?? "1") === "1")
    regra.pocos = {
      liga: Number(env.POCOS_LIGA ?? 60),
      desliga: Number(env.POCOS_PARA ?? 50),
      ini: env.POCOS_INI ?? "07:00",
      fim: env.POCOS_FIM ?? "18:30",
    };
  return regra;
}

/** Última linha do guarda.csv: hora,soc,estado,acao,rele,di1,motivo (o motivo usa ";" no lugar de ","). */
export function parseLinhaGuarda(linha: string, cargas: Carga[]): LinhaGuarda | null {
  const p = linha.trim().split(",");
  if (p.length < 7 || !/^\d{4}-\d{2}-\d{2} /.test(p[0])) return null;
  const soc = p[1] === "" ? null : Number(p[1]);
  const estados: Partial<Record<Carga, "ON" | "OFF">> = {};
  p[2].split("/").forEach((e, i) => {
    const c = cargas[i];
    if (c && (e === "ON" || e === "OFF")) estados[c] = e;
  });
  const releRespondeu = p[4] !== "" && p[4] !== "?";
  return { hora: p[0], soc: Number.isFinite(soc) ? soc : null, estados, releRespondeu, motivo: p.slice(6).join(",") };
}

/** Estado de uma carga como o agente deve contar: o pedido da guarda só vale se ela leu o relé no ciclo. */
export function estadoDaCarga(linha: LinhaGuarda | null | undefined, c: Carga): "ON" | "OFF" | "NAO_CONFIRMADO" | null {
  if (!linha) return null;
  return linha.releRespondeu ? linha.estados[c] ?? null : "NAO_CONFIRMADO";
}

function jsonOuNada(texto: string): unknown {
  try {
    return texto.trim() ? JSON.parse(texto) : null;
  } catch {
    return null;
  }
}

const SEPARADOR = "@@fim-da-parte@@";
export const COMANDO_LEITURA = [
  "systemctl show guarda -p Environment --value",
  "systemctl is-active guarda",
  "tail -n 1 /var/lib/bess/guarda.csv 2>/dev/null",
  "cat /home/gama/ordem.json 2>/dev/null",
  "cat /var/lib/bess/ordem.estado.json 2>/dev/null",
  "grep -c ORDEM_ARQ /opt/bess/guarda.py 2>/dev/null",
  // sem MODO_ARQ no drop-in a guarda usa o padrão dela; a v2.5 também publica `manual` no estado das ordens
  "M=$(systemctl show guarda -p Environment --value | tr ' ' '\\n' | sed -n 's/^MODO_ARQ=//p'); test -e \"${M:-/home/gama/bombas-manual}\" && echo manual",
].join(`; echo ${SEPARADOR}; `) + "; true"; // `test`/`grep` sem achar saem com 1: não é falha

export function parseLeituraPi(saida: string): LeituraPi {
  const [envT = "", ativa = "", linhaT = "", ordensT = "", estadoT = "", aceita = "", manualT = ""] =
    saida.split(SEPARADOR).map((s) => s.trim());
  const env = parseEnvSystemd(envT);
  const regra = regraDoPi(env);
  const cargas = CARGAS.filter((c) => regra[c]);
  const ordensBrutas = jsonOuNada(ordensT);
  const ordens: Partial<Record<Carga, OrdemPi>> = {};
  if (ordensBrutas && typeof ordensBrutas === "object")
    for (const c of CARGAS) {
      const o = (ordensBrutas as Record<string, unknown>)[c];
      const ok = esquemaOrdemPi.safeParse(o);
      if (ok.success) ordens[c] = ok.data;
    }
  const est = jsonOuNada(estadoT) as { cargas?: Record<string, EstadoOrdemPi>; manual?: unknown; em?: unknown } | null;
  return {
    ativa: ativa === "active",
    aceitaOrdens: Number(aceita) > 0,
    regra,
    // a guarda v2.5 diz o modo que ela mesma está usando (chave no quadro ou arquivo); senão, o arquivo
    manual: typeof est?.manual === "boolean" ? est.manual : manualT === "manual",
    linha: parseLinhaGuarda(linhaT, cargas),
    ordens,
    estadoOrdens: est?.cargas && typeof est.cargas === "object" ? est.cargas : {},
    estadoEm: typeof est?.em === "string" ? est.em : null,
  };
}

const esquemaOrdemPi = z.object({
  acao: z.enum(["ligar", "desligar"]),
  id: z.string().min(1),
  por: z.string().default(""),
  em: z.string().default(""),
  ate: z.string().nullable().default(null),
});

// ── decisão (funções puras) ─────────────────────────────────────────────────

export const ROTULO_CARGA: Record<Carga, string> = { bombas: "bombas", pocos: "rede dos poços" };

/** Amanhã às 06:00 no horário de Brasília (sem horário de verão desde 2019), com o fuso escrito:
 *  "Z" só é aceito pelo fromisoformat do Python a partir da 3.11. */
export function amanhaAs6(agora: Date): string {
  const brt = new Date(agora.getTime() - 3 * 3600_000);
  const d = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + 1));
  return `${d.toISOString().slice(0, 10)}T06:00:00-03:00`;
}

/** Situações em que a guarda já não segue a ordem: ao regravar, elas saem do arquivo. */
const ORDEM_ENCERRADA = new Set(["concluida", "expirada", "invalida"]);

export class ErroOrdem extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 503,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

/** Confere a ordem contra o que o Pi diz agora e devolve o novo conteúdo do ordem.json. */
export function aplicarOrdem(
  leitura: LeituraPi,
  pedido: { carga: Carga; acao: AcaoOrdem; prazo?: "amanha" | "nova-ordem"; por: string },
  agora: Date,
  id: string,
): { ordens: Partial<Record<Carga, OrdemPi>>; ordem: OrdemPi | null; resumo: string } {
  if (!leitura.ativa) throw new ErroOrdem(503, "a guarda desta planta não está rodando; nada foi enviado");
  if (!leitura.aceitaOrdens)
    throw new ErroOrdem(409, "a guarda desta planta ainda não aceita ordens remotas (precisa da versão 2.5)");
  const regra = leitura.regra[pedido.carga];
  if (!regra) throw new ErroOrdem(400, `esta planta não tem ${ROTULO_CARGA[pedido.carga]} com comando remoto`);
  // ordens que a guarda já encerrou não ficam no arquivo: não podem voltar a valer se a memória dela se perder
  const ordens: Partial<Record<Carga, OrdemPi>> = {};
  for (const c of CARGAS) {
    const o = leitura.ordens[c];
    const est = leitura.estadoOrdens[c];
    if (o && !(est && est.id === o.id && ORDEM_ENCERRADA.has(est.situacao))) ordens[c] = o;
  }
  if (pedido.acao === "automatico") {
    delete ordens[pedido.carga];
    return { ordens, ordem: null, resumo: `${ROTULO_CARGA[pedido.carga]} de volta ao automático` };
  }
  if (pedido.acao === "ligar") {
    if (pedido.carga === "bombas" && leitura.manual)
      throw new ErroOrdem(
        409,
        "as bombas estão fora do automático no local (modo manual, ex. poço ou reservatório baixo): não ligam por ordem; a equipe precisa voltar o modo",
      );
    // desligar segue valendo (o relé abre sozinho sem a guarda); ligar sem relé não teria efeito
    if (leitura.linha && !leitura.linha.releRespondeu)
      throw new ErroOrdem(
        409,
        "a guarda desta planta não está conseguindo falar com o relé agora: a ordem de ligar não teria efeito; a equipe precisa ver a rede do relé no local",
      );
    const soc = leitura.linha?.soc ?? null;
    if (soc === null) throw new ErroOrdem(409, "sem leitura de SOC da bateria agora; não dá para ligar com segurança");
    if (soc <= regra.desliga)
      throw new ErroOrdem(
        409,
        `bateria em ${soc.toFixed(0)} %, no piso de ${regra.desliga.toFixed(0)} % ou abaixo: ligar agora desligaria na hora`,
      );
  }
  const ate =
    pedido.acao === "desligar" && (pedido.prazo ?? "amanha") === "amanha" ? amanhaAs6(agora) : null;
  const ordem: OrdemPi = { acao: pedido.acao, id, por: pedido.por, em: agora.toISOString(), ate };
  ordens[pedido.carga] = ordem;
  const resumo =
    pedido.acao === "ligar"
      ? `ligar ${ROTULO_CARGA[pedido.carga]} até o piso de ${regra.desliga.toFixed(0)} %`
      : `desligar ${ROTULO_CARGA[pedido.carga]} ${ate ? "até amanhã às 06:00" : "até nova ordem (fora do automático)"}`;
  return { ordens, ordem, resumo };
}

// ── autorização ─────────────────────────────────────────────────────────────

export function parseSitesPorContato(raw: string | undefined): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const parte of (raw ?? "").split(";")) {
    const [contato, sites] = parte.split(":").map((x) => x?.trim() ?? "");
    if (!contato || !sites) continue;
    m.set(contato.toLowerCase(), sites.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return m;
}

export function chaveConfere(recebida: string | undefined, esperada: string | undefined): boolean {
  if (!esperada || !recebida) return false;
  const a = Buffer.from(recebida);
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parsePiHosts(raw: string | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const parte of (raw ?? "").split(",")) {
    const [slug, host] = parte.split("=").map((x) => x?.trim() ?? "");
    if (slug && host) m.set(slug, host);
  }
  return m;
}

// ── canal real: ssh ao Pi ───────────────────────────────────────────────────

function ssh(host: string, comando: string, entrada?: string, timeoutMs = 20_000): Promise<string> {
  const chave = process.env.PI_SSH_KEY || path.join(os.homedir(), ".ssh", "id_bess_pi");
  return new Promise((resolve, reject) => {
    const filho = execFile(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=5", "-i", chave, `gama@${host}`, comando],
      { timeout: timeoutMs, maxBuffer: 1 << 20 },
      (erro, stdout, stderr) => {
        if (erro) reject(new Error(`ssh ${host}: ${(stderr || erro.message).trim().slice(0, 160)}`));
        else resolve(stdout);
      },
    );
    if (entrada !== undefined) {
      filho.stdin?.end(entrada);
    }
  });
}

export function canalSsh(hosts: Map<string, string>): CanalPi {
  const host = (slug: string) => {
    const h = hosts.get(slug);
    if (!h) throw new ErroOrdem(503, `sem Pi configurado para ${slug} (PI_HOSTS)`);
    return h;
  };
  return {
    async ler(slug, opcoes) {
      return parseLeituraPi(await ssh(host(slug), COMANDO_LEITURA, undefined, opcoes?.timeoutMs));
    },
    async gravarOrdens(slug, ordens) {
      await ssh(
        host(slug),
        "umask 077; cat > /home/gama/ordem.json.tmp && mv -f /home/gama/ordem.json.tmp /home/gama/ordem.json",
        `${JSON.stringify(ordens)}\n`,
      );
    },
  };
}

// ── serviço ─────────────────────────────────────────────────────────────────

export interface SiteBasico {
  id: number;
  slug: string;
  name: string;
}

export interface DepsAgente {
  pi: CanalPi;
  sites: () => Promise<SiteBasico[]>;
  /** SOC, potências e alarmes que o servidor já lê (leitura direta do SmartLogger, alarmes abertos) */
  extras: (site: SiteBasico) => Promise<Record<string, unknown>>;
  registrar: (site: SiteBasico, ordem: { resumo: string; acao: AcaoOrdem; carga: Carga; id: string | null; por: string; soc: number | null }) => Promise<void>;
  avisar: (titulo: string, texto: string) => Promise<void>;
  agora?: () => Date;
  esperarMs?: number;
  intervaloMs?: number;
  dormir?: (ms: number) => Promise<void>;
}

const filas = new Map<string, Promise<unknown>>();
/** Uma ordem por planta de cada vez: o ordem.json é lido, alterado e regravado. */
function emFila<T>(slug: string, fn: () => Promise<T>): Promise<T> {
  const anterior = filas.get(slug) ?? Promise.resolve();
  const proxima = anterior.catch(() => undefined).then(fn);
  filas.set(slug, proxima);
  return proxima;
}

function sitesDoContato(contato: string): string[] {
  return parseSitesPorContato(process.env.AGENTE_SITES_POR_CONTATO).get(contato.toLowerCase()) ?? [];
}

export function descreverEstado(site: SiteBasico, leitura: LeituraPi | null, erroPi: string | null, extras: Record<string, unknown>) {
  const cargas = leitura
    ? CARGAS.filter((c) => leitura.regra[c]).map((c) => {
        const regra = leitura.regra[c] as RegraCarga;
        const est = leitura.estadoOrdens[c];
        return {
          carga: c,
          nome: ROTULO_CARGA[c],
          // Relé sem resposta: o relé abre sozinho quando o Flash ON vence, então "ON" não é confiável.
          estado: estadoDaCarga(leitura.linha, c),
          pedidoPelaGuarda: leitura.linha?.estados[c] ?? null,
          regra: { ligaEm: regra.liga, desligaEm: regra.desliga, janela: `${regra.ini}–${regra.fim}` },
          ordem: leitura.ordens[c] ?? null,
          situacaoOrdem: est ? { situacao: est.situacao, motivo: est.motivo ?? null } : null,
        };
      })
    : [];
  return {
    site: site.slug,
    nome: site.name,
    guarda: leitura
      ? {
          rodando: leitura.ativa,
          aceitaOrdens: leitura.aceitaOrdens,
          modoManualDasBombas: leitura.manual,
          releRespondeu: leitura.linha?.releRespondeu ?? null,
          ...(leitura.linha && !leitura.linha.releRespondeu
            ? {
                aviso:
                  "A guarda não está conseguindo falar com o relé desta planta. O estado real das cargas não está " +
                  "confirmado (sem a guarda, o relé desliga sozinho em até 5 min) e ordens de ligar não teriam efeito. " +
                  "A equipe da Gama precisa ver a rede do relé no local.",
              }
            : {}),
          socNaGuarda: leitura.linha?.soc ?? null,
          ultimoCiclo: leitura.linha?.hora ?? null,
          motivo: leitura.linha?.motivo ?? null,
        }
      : { erro: erroPi },
    cargas,
    ...extras,
  };
}

export async function listarSites(deps: DepsAgente, contato: string) {
  const permitidos = sitesDoContato(contato);
  if (permitidos.length === 0) throw new ErroOrdem(403, "este contato não tem planta liberada");
  const sites = (await deps.sites()).filter((s) => permitidos.includes(s.slug));
  return Promise.all(
    sites.map(async (s) => {
      let leitura: LeituraPi | null = null;
      let erro: string | null = null;
      try {
        leitura = await deps.pi.ler(s.slug);
      } catch (e) {
        erro = e instanceof Error ? e.message : String(e);
      }
      const extras = await deps.extras(s).catch(() => ({}));
      return descreverEstado(s, leitura, erro, extras);
    }),
  );
}

export const esquemaPedidoOrdem = z.object({
  contato: z.string().min(1).max(80),
  site: z.string().min(1).max(40),
  carga: z.enum(["bombas", "pocos"]),
  acao: z.enum(["ligar", "desligar", "automatico"]),
  prazo: z.enum(["amanha", "nova-ordem"]).optional(),
  por: z.string().trim().min(1).max(80),
});

export async function darOrdem(deps: DepsAgente, pedido: z.infer<typeof esquemaPedidoOrdem>) {
  if (!sitesDoContato(pedido.contato).includes(pedido.site))
    throw new ErroOrdem(403, "esta planta não está liberada para este contato");
  const site = (await deps.sites()).find((s) => s.slug === pedido.site);
  if (!site) throw new ErroOrdem(404, "planta não encontrada");
  const agora = (deps.agora ?? (() => new Date()))();
  const id = `w${agora.getTime().toString(36)}${randomBytes(3).toString("hex")}`;
  const r0 = await emFila(site.slug, async () => {
    const leitura = await deps.pi.ler(site.slug);
    const r = aplicarOrdem(leitura, pedido, agora, id);
    // automático numa carga que já estava sem ordem: nada a gravar
    const nadaAMudar = pedido.acao === "automatico" && !leitura.ordens[pedido.carga] && !leitura.estadoOrdens[pedido.carga];
    if (!nadaAMudar) await deps.pi.gravarOrdens(site.slug, r.ordens);
    return { ...r, soc: leitura.linha?.soc ?? null, nadaAMudar, leitura };
  });
  const { ordem, resumo, soc } = r0;
  if (r0.nadaAMudar)
    return {
      ok: true, confirmada: true, resumo: `${ROTULO_CARGA[pedido.carga]} já estava no automático`, ordem: null,
      estadoAgora: estadoDaCarga(r0.leitura.linha, pedido.carga), situacao: "automatico", motivo: r0.leitura.linha?.motivo ?? null,
    };
  // A ordem já está no Pi e vai valer: falha ao registrar ou avisar não vira erro para quem pediu.
  await deps
    .registrar(site, { resumo, acao: pedido.acao, carga: pedido.carga, id: ordem?.id ?? null, por: pedido.por, soc })
    .catch((e) => console.error("[AgenteAPI] registrar a ordem falhou:", e));
  await deps
    .avisar("BESS · ordem pelo WhatsApp", `${site.name}: ${resumo} — pedido de ${pedido.por} (SOC ${soc ?? "?"} %).`)
    .catch(() => undefined);
  // Confirma pela saída real: a guarda registra a ordem (ou a volta ao automático) no ciclo seguinte.
  const relogio = deps.agora ?? (() => new Date());
  const prazo = relogio().getTime() + (deps.esperarMs ?? 45_000);
  const passo = deps.intervaloMs ?? 5_000;
  const dormir = deps.dormir ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const gravadaEm = agora.getTime();
  let ultima: LeituraPi | null = null;
  for (let tentativas = 0; tentativas < 20; tentativas++) {
    await dormir(passo);
    ultima = await deps.pi.ler(site.slug, { timeoutMs: 8_000 }).catch(() => null);
    if (ultima) {
      const est = ultima.estadoOrdens[pedido.carga];
      // o estado das ordens tem de ser posterior à gravação (2 s de folga entre os relógios)
      const novo = ultima.estadoEm !== null && Date.parse(ultima.estadoEm) >= gravadaEm - 2_000;
      const visto = ordem ? est?.id === ordem.id : novo && !est;
      if (visto) {
        const recusada = !!ordem && est?.situacao === "invalida";
        return {
          ok: !recusada,
          confirmada: !recusada,
          resumo,
          ordem,
          estadoAgora: estadoDaCarga(ultima.linha, pedido.carga),
          situacao: est?.situacao ?? (ordem ? null : "automatico"),
          motivo: recusada
            ? "a guarda do Pi não aceitou a ordem (inválida); nada mudou, avisar a equipe"
            : (est?.motivo ?? ultima.linha?.motivo ?? null),
        };
      }
    }
    if (relogio().getTime() >= prazo) break;
  }
  return {
    ok: true,
    confirmada: false,
    resumo,
    ordem,
    estadoAgora: estadoDaCarga(ultima?.linha, pedido.carga),
    situacao: null,
    motivo: "a ordem foi gravada no Pi, mas a guarda ainda não confirmou; conferir de novo em 1 min",
  };
}

// ── rotas ───────────────────────────────────────────────────────────────────

export function registerAgenteRoutes(app: Express, deps: () => DepsAgente): void {
  const autorizado = (req: Request, res: Response): boolean => {
    if (!process.env.AGENTE_API_KEY) {
      res.status(503).json({ erro: "API do agente desligada (AGENTE_API_KEY ausente)" });
      return false;
    }
    if (!chaveConfere(req.header("apikey") ?? undefined, process.env.AGENTE_API_KEY)) {
      res.status(401).json({ erro: "chave inválida" });
      return false;
    }
    return true;
  };
  const falha = (res: Response, e: unknown) => {
    if (e instanceof ErroOrdem) return res.status(e.status).json({ erro: e.message });
    console.error("[AgenteAPI]", e);
    return res.status(502).json({ erro: e instanceof Error ? e.message.slice(0, 200) : "falha" });
  };

  app.get("/api/agente/v1/sites", async (req, res) => {
    if (!autorizado(req, res)) return;
    const contato = String(req.query.contato ?? "").trim();
    if (!contato) return res.status(400).json({ erro: "informe contato" });
    try {
      res.json({ sites: await listarSites(deps(), contato) });
    } catch (e) {
      falha(res, e);
    }
  });

  app.post("/api/agente/v1/ordens", async (req, res) => {
    if (!autorizado(req, res)) return;
    const p = esquemaPedidoOrdem.safeParse(req.body);
    if (!p.success) return res.status(400).json({ erro: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    if (p.data.prazo && p.data.acao !== "desligar") return res.status(400).json({ erro: "prazo só vale para desligar" });
    try {
      res.json(await darOrdem(deps(), p.data));
    } catch (e) {
      falha(res, e);
    }
  });
}

/**
 * Servidor à parte, só com a API do agente, num endereço que o contêiner do assistente alcança
 * (AGENTE_LISTEN_HOST, ex. 172.20.0.1 = ponte do Docker do Helios). O painel continua só em 127.0.0.1.
 * Só tenta de novo (a cada 30 s) quando o endereço ainda não existe (Docker sobe depois do painel no
 * boot); outros erros de bind só são registrados. Erros depois de no ar só vão ao log.
 */
export function escutarAgente(
  host: string,
  porta: number,
  deps: () => DepsAgente,
  opcoes: { esperaMs?: number; log?: (m: string) => void; aoEscutar?: () => void } = {},
): { fechar: () => void } {
  const log = opcoes.log ?? ((m: string) => console.log(m));
  const app = express();
  app.disable("x-powered-by");
  app.use("/api/agente", express.json({ limit: "16kb" }));
  registerAgenteRoutes(app, deps);
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ erro: "não encontrado" });
  });
  // JSON malformado ou grande demais: resposta em JSON, nunca a página de erro do Express
  app.use((e: { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    const status = e?.status === 413 ? 413 : e?.status && e.status >= 400 && e.status < 500 ? e.status : 500;
    res.status(status).json({ erro: status === 500 ? "erro interno" : "pedido inválido" });
  });
  let fechado = false;
  let timer: NodeJS.Timeout | null = null;
  let servidor: Server | null = null;
  const tentar = () => {
    if (fechado) return;
    const s = createServer(app);
    const aoFalharBind = (e: NodeJS.ErrnoException) => {
      s.close();
      if (fechado) return;
      if (e.code === "EADDRNOTAVAIL") {
        log(`[Agente] ${host} ainda não existe neste host; nova tentativa em 30 s`);
        timer = setTimeout(tentar, opcoes.esperaMs ?? 30_000);
      } else {
        log(`[Agente] não deu para escutar em ${host}:${porta} (${e.code ?? e.message}); API do agente fora desse endereço`);
      }
    };
    s.once("error", aoFalharBind);
    s.listen(porta, host, () => {
      s.off("error", aoFalharBind);
      if (fechado) {
        s.close();
        return;
      }
      s.on("error", (e: NodeJS.ErrnoException) => log(`[Agente] erro no servidor de ${host}: ${e.code ?? e.message}`));
      servidor = s;
      log(`[Agente] API do agente também em http://${host}:${porta}/api/agente/v1`);
      opcoes.aoEscutar?.();
    });
  };
  tentar();
  return {
    fechar: () => {
      fechado = true;
      if (timer) clearTimeout(timer);
      servidor?.close();
    },
  };
}
