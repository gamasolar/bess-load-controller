/**
 * Regra em uso no controlador da usina (guarda do Pi) — SÓ LEITURA.
 *
 * Desde 17/10 quem liga e desliga as cargas da Barragem é o Pi, com limites gravados nele.
 * O bess_config (desliga/religa/janela) ficou sem efeito ali, mas era o que a tela mostrava.
 * Este módulo lê a regra de verdade, num serviço do Pi que só informa (tools/pi/regra-http.py),
 * e guarda a última leitura em memória para a tela. Não comanda nada e não grava no banco.
 *
 *   CONTROLLER_RULE_HOSTS=barragem=192.168.88.248:8091   (slug=host:porta, vírgula separa)
 *   CONTROLLER_RULE_INTERVAL_MS=60000                      (padrão 60 s)
 */
import { z } from "zod";

const carga = z.object({
  liga: z.number(), desliga: z.number(), ini: z.string(), fim: z.string(), min_entre_min: z.number(),
});
const resposta = z.object({
  guarda: z.object({ ativa: z.boolean(), sha16: z.string(), desde: z.number().nullable(), regra_pendente: z.boolean() }),
  // null: a guarda desta planta não controla bombas (Piscinão: só a rede dos poços). Serviço antigo sempre manda.
  bombas: carga.nullable(),
  pocos: carga.extend({ max_partidas: z.number(), desliga_manual: z.number() }).nullable(),
  agora: z.object({
    hora: z.string().optional(), soc: z.number().nullable().optional(),
    bombas: z.string().nullable().optional(), pocos: z.string().nullable().optional(),
    manual: z.boolean().optional(), idade_s: z.number().optional(), erro: z.string().optional(),
  }),
  // guarda.estado.json; ausente em versões antigas do serviço do Pi.
  memoria: z.object({
    bombas_ultima_s: z.number().nullable().optional(), pocos_ultima_s: z.number().nullable().optional(),
    pocos_partidas_hoje: z.number().optional(), erro: z.string().optional(),
  }).optional(),
});

export interface ControllerRule {
  running: boolean;
  /** Limites alterados no Pi depois que a guarda subiu: só valem quando ela reiniciar. */
  pending: boolean;
  version: string;
  mode: "auto" | "manual" | null;
  /** null = a guarda desta planta não controla bombas (Piscinão). */
  pumps: { on: number; off: number; from: string; to: string; minGapMin: number } | null;
  wells: { on: number; off: number; from: string; to: string; minGapMin: number; maxStarts: number; offManual: number } | null;
  state: {
    pumps: "ON" | "OFF" | null; wells: "ON" | "OFF" | null;
    /** SOC que a guarda usou no último ciclo (leitura direta do logger). */
    soc: number | null; cycleAgeS: number | null;
    /** Hora (ms) da última manobra de cada carga; null = sem registro. */
    pumpsLastChangeAt: number | null; wellsLastChangeAt: number | null;
    /** Partidas dos poços hoje; null = memória da guarda não lida. */
    wellsStartsToday: number | null;
  };
}

export interface ControllerRuleLive {
  slug: string;
  ok: boolean;
  err: string | null;
  /** Última leitura que deu certo (fica disponível mesmo se a seguinte falhar). */
  rule: ControllerRule | null;
  readAt: Date | null;
  triedAt: Date;
}

const onOff = (v: string | null | undefined) => (v === "ON" || v === "OFF" ? v : null);

export function parseControllerRule(raw: unknown): ControllerRule {
  const r = resposta.parse(raw);
  const mem = r.memoria && !r.memoria.erro ? r.memoria : null;
  return {
    running: r.guarda.ativa,
    pending: r.guarda.regra_pendente,
    version: r.guarda.sha16,
    mode: r.agora.erro || r.agora.manual == null ? null : r.agora.manual ? "manual" : "auto",
    pumps: r.bombas && { on: r.bombas.liga, off: r.bombas.desliga, from: r.bombas.ini, to: r.bombas.fim, minGapMin: r.bombas.min_entre_min },
    wells: r.pocos && {
      on: r.pocos.liga, off: r.pocos.desliga, from: r.pocos.ini, to: r.pocos.fim, minGapMin: r.pocos.min_entre_min,
      maxStarts: r.pocos.max_partidas, offManual: r.pocos.desliga_manual,
    },
    state: {
      pumps: onOff(r.agora.bombas), wells: onOff(r.agora.pocos),
      soc: r.agora.soc ?? null, cycleAgeS: r.agora.idade_s ?? null,
      pumpsLastChangeAt: mem?.bombas_ultima_s ? mem.bombas_ultima_s * 1000 : null,
      wellsLastChangeAt: mem?.pocos_ultima_s ? mem.pocos_ultima_s * 1000 : null,
      wellsStartsToday: mem ? mem.pocos_partidas_hoje ?? 0 : null,
    },
  };
}

export function parseRuleHosts(env: string | undefined): Array<{ slug: string; url: string }> {
  return (env ?? "").split(",").map((t) => t.trim()).filter(Boolean).flatMap((t) => {
    const [slug, hostPort] = t.split("=");
    if (!slug || !hostPort) return [];
    return [{ slug: slug.trim(), url: `http://${hostPort.trim()}/regra.json` }];
  });
}

const _live = new Map<string, ControllerRuleLive>();
let _timer: ReturnType<typeof setInterval> | null = null;

export function getControllerRule(slug: string): ControllerRuleLive | null {
  return _live.get(slug) ?? null;
}

export function hasControllerRule(slug: string): boolean {
  return parseRuleHosts(process.env.CONTROLLER_RULE_HOSTS).some((h) => h.slug === slug);
}

async function readOnce(slug: string, url: string): Promise<void> {
  const prev = _live.get(slug);
  const triedAt = new Date();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rule = parseControllerRule(await res.json());
    _live.set(slug, { slug, ok: true, err: null, rule, readAt: triedAt, triedAt });
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    if (prev?.ok !== false) console.warn(`[ControllerRule] ${slug}: leitura falhou — ${err.slice(0, 120)}`);
    _live.set(slug, { slug, ok: false, err, rule: prev?.rule ?? null, readAt: prev?.readAt ?? null, triedAt });
  }
}

export function startControllerRuleLive(): void {
  const hosts = parseRuleHosts(process.env.CONTROLLER_RULE_HOSTS);
  if (_timer || hosts.length === 0) return;
  const ms = Math.max(15_000, Number(process.env.CONTROLLER_RULE_INTERVAL_MS) || 60_000);
  const tick = () => { for (const h of hosts) void readOnce(h.slug, h.url); };
  tick();
  _timer = setInterval(tick, ms);
  for (const h of hosts) console.log(`[ControllerRule] ${h.slug}: lendo a regra do controlador em ${h.url} a cada ${ms / 1000}s (só leitura)`);
}

// ── Manobras do controlador (LIGA/DESLIGA do guarda.csv no Pi) — sob demanda, cache de 60 s ──
const manobra = z.object({
  hora: z.string(), carga: z.enum(["bombas", "pocos"]), acao: z.enum(["LIGA", "DESLIGA"]),
  soc: z.number().nullable(), motivo: z.string(), modo: z.enum(["auto", "manual"]).nullable(),
});
const manobrasResp = z.object({ desde: z.string(), eventos: z.array(manobra), truncado: z.boolean() });

export interface ControllerAction {
  /** ms; a hora do CSV é local da usina (America/Sao_Paulo, −03:00, sem horário de verão). */
  at: number;
  load: "pumps" | "wells";
  action: "ON" | "OFF";
  soc: number | null;
  reason: string;
  mode: "auto" | "manual" | null;
}

export function parseControllerActions(raw: unknown): { actions: ControllerAction[]; truncated: boolean } {
  const r = manobrasResp.parse(raw);
  return {
    truncated: r.truncado,
    actions: r.eventos.map((e) => ({
      at: new Date(e.hora.replace(" ", "T") + "-03:00").getTime(),
      load: e.carga === "bombas" ? "pumps" : "wells",
      action: e.acao === "LIGA" ? "ON" : "OFF",
      soc: e.soc, reason: e.motivo, mode: e.modo,
    })),
  };
}

const _actCache = new Map<string, { at: number; value: { actions: ControllerAction[]; truncated: boolean } }>();
const ACT_CACHE_MS = 60_000;

/** null = planta sem controlador. Lança erro se o Pi não responder (a tela avisa). */
export async function getControllerActions(slug: string, days: number): Promise<{ actions: ControllerAction[]; truncated: boolean } | null> {
  const host = parseRuleHosts(process.env.CONTROLLER_RULE_HOSTS).find((h) => h.slug === slug);
  if (!host) return null;
  const d = Math.max(1, Math.min(31, Math.round(days)));
  const key = `${slug}:${d}`;
  const hit = _actCache.get(key);
  if (hit && Date.now() - hit.at < ACT_CACHE_MS) return hit.value;
  const res = await fetch(host.url.replace(/\/regra\.json$/, `/manobras.json?dias=${d}`), { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`controlador respondeu HTTP ${res.status}`);
  const value = parseControllerActions(await res.json());
  _actCache.set(key, { at: Date.now(), value });
  return value;
}
