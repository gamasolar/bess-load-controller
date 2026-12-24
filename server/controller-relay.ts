/**
 * Relé e retorno do contator lidos pelo controlador da usina (guarda do Pi) — SÓ LEITURA.
 *
 * O relé do Piscinão perde a rede quando dois clientes falam com ele (teste de 22–23/12/2026: com o
 * painel lendo direto, ~10 falhas por dia; sem ele, 1 em 32 h). Por isso o painel deixa de abrir
 * conexão ao relé dessa planta e passa a mostrar o que a guarda já leu: o serviço do Pi
 * (tools/pi/regra-http.py, GET /rele.json) devolve a última linha do guarda.csv. O Pi lê o relé a
 * cada 30 s; aqui lemos o Pi a cada 15 s. Não comanda nada e não grava no banco.
 *
 *   CONTROLLER_RELAY_HOSTS=piscinao=192.168.89.253:8091   (slug=host:porta, vírgula separa)
 *   CONTROLLER_RELAY_INTERVAL_MS=15000                     (padrão 15 s)
 *
 * Planta com leitura direta do relé (WAVESHARE_HOSTS) continua usando a direta.
 */
import { z } from "zod";

const resposta = z.object({
  hora: z.string(),
  idade_s: z.number(),
  ok: z.boolean(),
  reles: z.array(z.boolean()).nullable(),
  entradas: z.array(z.boolean()).nullable(),
  cargas: z.record(z.string(), z.object({ canal: z.number().int().min(0), estado: z.string().nullable().optional() })),
});

export interface ControllerRelay {
  /** A guarda conseguiu ler o relé no último ciclo. */
  ok: boolean;
  relays: boolean[];
  inputs: boolean[];
  /** Canal (0 = relé 1) de cada carga que a guarda controla nesta planta; null = a planta não tem. */
  pumpsChannel: number | null;
  wellsChannel: number | null;
  /** Idade da linha do guarda.csv no momento em que o Pi respondeu, em ms. */
  cycleAgeMs: number;
}

export function parseControllerRelay(raw: unknown): ControllerRelay {
  const r = resposta.parse(raw);
  return {
    ok: r.ok && !!r.reles && !!r.entradas,
    relays: r.reles ?? [],
    inputs: r.entradas ?? [],
    pumpsChannel: r.cargas.bombas?.canal ?? null,
    wellsChannel: r.cargas.pocos?.canal ?? null,
    cycleAgeMs: Math.max(0, r.idade_s) * 1000,
  };
}

export interface ControllerRelayLive {
  slug: string;
  ok: boolean;
  err: string | null;
  relay: ControllerRelay | null;
  /** Quando o Pi respondeu (só leituras que deram certo). */
  readAt: Date | null;
}

/**
 * Mesmo formato da leitura direta (bess.liveWaveshare), para a tela não precisar saber a origem.
 * ageMs = idade do ciclo da guarda quando o Pi respondeu + tempo desde então.
 * Na guarda, a entrada n é o retorno do contator do relé n (cabeado no Piscinão e na Barragem).
 * Cada carga vai para o seu campo: bombas → pumpRelayClosed/contactorConfirmed (carga principal da tela);
 * poços → rede (o contator da rede dos poços). No Piscinão a guarda só controla os poços: a bomba de
 * 100 CV fica sem relé e sem retorno, e a tela usa o consumo para ela.
 */
export function relayAsLive(live: ControllerRelayLive, now: number) {
  const r = live.relay;
  // Sem nenhuma leitura ainda: idade "infinita" (número, para a tela comparar como a direta).
  const ageMs = r && live.readAt ? r.cycleAgeMs + (now - live.readAt.getTime()) : Number.MAX_SAFE_INTEGER;
  const ok = live.ok && !!r && r.ok;
  const pc = r?.pumpsChannel ?? null, wc = r?.wellsChannel ?? null;
  return {
    source: "controlador" as const,
    ok, err: ok ? null : live.err ?? "o controlador não conseguiu ler o relé",
    readAt: live.readAt && r ? new Date(live.readAt.getTime() - r.cycleAgeMs) : null,
    ageMs,
    pumpRelayClosed: ok && pc != null ? r!.relays[pc] ?? false : false,
    contactorConfirmed: ok && pc != null ? r!.inputs[pc] ?? null : null,
    relays: r?.relays ?? [],
    inputs: r?.inputs ?? [],
    rede: wc == null ? null : { input: wc + 1, closed: ok ? r!.inputs[wc] ?? null : null },
    protocolVersion: null,
  };
}

export function parseRelayHosts(env: string | undefined): Array<{ slug: string; url: string }> {
  return (env ?? "").split(",").map((t) => t.trim()).filter(Boolean).flatMap((t) => {
    const [slug, hostPort] = t.split("=");
    if (!slug || !hostPort) return [];
    return [{ slug: slug.trim(), url: `http://${hostPort.trim()}/rele.json` }];
  });
}

const _live = new Map<string, ControllerRelayLive>();
let _timer: ReturnType<typeof setInterval> | null = null;

export function getControllerRelay(slug: string): ControllerRelayLive | null {
  return _live.get(slug) ?? null;
}

async function readOnce(slug: string, url: string): Promise<void> {
  const prev = _live.get(slug);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const relay = parseControllerRelay(await res.json());
    _live.set(slug, { slug, ok: true, err: null, relay, readAt: new Date() });
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    if (prev?.ok !== false) console.warn(`[ControllerRelay] ${slug}: leitura falhou — ${err.slice(0, 120)}`);
    // Guarda a última leitura boa: a idade dela continua crescendo e a tela passa a "sem leitura".
    _live.set(slug, { slug, ok: false, err, relay: prev?.relay ?? null, readAt: prev?.readAt ?? null });
  }
}

export function startControllerRelayLive(): void {
  const hosts = parseRelayHosts(process.env.CONTROLLER_RELAY_HOSTS);
  if (_timer || hosts.length === 0) return;
  const ms = Math.max(5_000, Number(process.env.CONTROLLER_RELAY_INTERVAL_MS) || 15_000);
  const tick = () => { for (const h of hosts) void readOnce(h.slug, h.url); };
  tick();
  _timer = setInterval(tick, ms);
  for (const h of hosts) console.log(`[ControllerRelay] ${h.slug}: relé e contator pelo controlador em ${h.url} a cada ${ms / 1000}s (só leitura)`);
}
