/**
 * Checagem automática do painel beta — roda por cron a cada 3h.
 *
 * SÓ LEITURA + alerta. Pergunta AO PRÓPRIO SERVIÇO como ele está vendo a planta
 * (endpoints públicos liveWaveshare/liveSmartlogger) em vez de abrir conexão nova
 * no relé — o relé Waveshare é sensível a conexão nova e uma piscada dava falso
 * alarme. O leitor persistente do serviço é o sinal certo. Confere também que as
 * páginas das plantas (/planta/<planta>) respondem.
 *
 * Fala com o SERVIÇO LOCAL (127.0.0.1:3010) por padrão: a URL pública está atrás
 * do Cloudflare Access (desde 04/12/2026), que devolve 302 em TODA requisição não
 * autenticada — isso dava 4 falsos alarmes de uma vez (páginas "302" + leitores
 * "não lendo", porque o tRPC também era barrado). Local não passa pelo Access.
 *
 * Antes de alertar, RECONFERE depois de uma pausa: um blip curto do link da planta
 * (Starlink/WireGuard) some na 2ª leitura e não vira aviso. Só alerta o que persiste.
 *
 * Manda UMA mensagem no WhatsApp (rotulada como diagnóstico) só quando acha
 * anomalia confirmada; fica SILENCIOSO quando tudo está bem. Não toca em controle (§14).
 * Rodar à mão:  set -a; . ./.env; set +a; pnpm tsx server/tools/beta-healthcheck.ts
 */
import { notifyOwner } from "../_core/notification";

const BASE = (process.env.BETA_HEALTH_BASE ?? "http://127.0.0.1:3010").replace(/\/+$/, "");
/** Leitura ao vivo mais velha que isto = leitor travado (ele lê a cada ~10s; 90s ≈ 9 ciclos perdidos). */
const STALE_MS = 90_000;
/** Pausa antes de reconferir: absorve blip curto do link da planta. Só alerta o que persistir. */
const RECHECK_MS = 60_000;

async function pageStatus(path: string, timeoutMs = 12_000): Promise<number> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + path, { signal: ctrl.signal, redirect: "manual" });
    return r.status;
  } catch {
    return 0; // sem resposta
  } finally {
    clearTimeout(t);
  }
}

async function fetchJson<T>(path: string, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; json?: T }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + path, { signal: ctrl.signal, redirect: "manual" });
    if (!r.ok) return { ok: false, status: r.status };
    const body = await r.json().catch(() => undefined);
    return { ok: true, status: r.status, json: body as T };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(t);
  }
}

/** Desempacota o envelope tRPC-batch-superjson e devolve o payload (ou null). */
function trpcData<T>(body: unknown): T | null {
  try {
    const j = (body as Array<{ result?: { data?: { json?: unknown } } }>)?.[0]?.result?.data?.json;
    return (j ?? null) as T | null;
  } catch {
    return null;
  }
}

async function liveFeed(proc: string, slug: string): Promise<{ ok: boolean; ageMs: number } | null> {
  const input = encodeURIComponent(JSON.stringify({ "0": { json: { slug } } }));
  const r = await fetchJson(`/api/trpc/bess.${proc}?batch=1&input=${input}`);
  if (!r.ok) return null; // serviço não respondeu
  return trpcData<{ ok: boolean; ageMs: number }>(r.json);
}

/** Uma passada de verificação. Devolve a lista de problemas encontrados (vazia = tudo bem). */
async function runChecks(): Promise<string[]> {
  const problems: string[] = [];

  // 1) Páginas do beta respondem? 2xx/3xx = serviço vivo (3xx é redirect de login,
  //    não é queda). Só acusa 4xx/5xx ou ausência de resposta.
  for (const slug of ["barragem", "piscinao"]) {
    const st = await pageStatus(`/planta/${slug}`);
    if (st === 0 || st >= 400) problems.push(`Página /planta/${slug} respondeu ${st || "sem resposta"}.`);
  }

  // 2) Relé Waveshare — pela visão do serviço (não abre conexão nova no relé)
  const wave = await liveFeed("liveWaveshare", "barragem");
  if (wave === null) {
    problems.push("Relé Waveshare: o serviço não está supervisionando (sem leitura).");
  } else if (!wave.ok) {
    problems.push("Relé Waveshare: última leitura do serviço com erro.");
  } else if (wave.ageMs > STALE_MS) {
    problems.push(`Relé Waveshare: leitura parada há ${Math.round(wave.ageMs / 60_000)}min (o leitor pode ter travado).`);
  }

  // 3) SmartLogger ao vivo (só a Barragem tem o caminho direto)
  const sl = await liveFeed("liveSmartlogger", "barragem");
  if (sl === null) {
    problems.push("SmartLogger ao vivo (Barragem): o serviço não está lendo.");
  } else if (!sl.ok) {
    problems.push("SmartLogger ao vivo (Barragem): última leitura com erro.");
  } else if (sl.ageMs > STALE_MS) {
    problems.push(`SmartLogger ao vivo (Barragem): leitura parada há ${Math.round(sl.ageMs / 60_000)}min.`);
  }

  return problems;
}

async function main(): Promise<void> {
  let problems = await runChecks();

  // Blip curto? Reconfere depois da pausa e fica só com o que persistir.
  if (problems.length > 0) {
    console.warn(`[beta-healthcheck] 1a passada com ${problems.length} anomalia(s); reconferindo em ${RECHECK_MS / 1000}s`);
    await new Promise((r) => setTimeout(r, RECHECK_MS));
    problems = await runChecks();
  }

  const stamp = new Date().toISOString();
  if (problems.length === 0) {
    console.log(`[beta-healthcheck] OK — ${stamp}`);
    return;
  }

  const content = problems.map((p, i) => `${i + 1}. ${p}`).join("\n") +
    `\n\n(Verificação automática do painel a cada 3h, confirmada em 2 leituras. Se for queda da Starlink da planta, costuma voltar sozinho.)`;
  console.warn(`[beta-healthcheck] ANOMALIA ${stamp}: ${problems.join(" | ")}`);
  const sent = await notifyOwner({ title: "🔧 BESS — diagnóstico do painel (beta)", content });
  console.log(`[beta-healthcheck] alerta enviado=${sent}`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error("[beta-healthcheck] erro:", e instanceof Error ? e.message : e);
  process.exit(1);
});
