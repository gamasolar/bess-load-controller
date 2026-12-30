/**
 * Alarme "relé sem leitura" para o relé que o painel enxerga pelo controlador da usina (Pi) — SÓ LEITURA:
 * abre e fecha registro em bess_alarms e manda a mensagem; não liga nem desliga nada e não fala com o relé.
 *
 * Motivo (30/12/2026): desde 24/12 o painel não lê mais o relé do Piscinão direto (com dois clientes ele
 * perdia a rede; ver controller-relay.ts) e passou a ler o que o Pi publica em /rele.json. O alarme
 * RELE_OFFLINE, porém, só existia para a leitura direta (waveshare-live.ts). Em 27/12 o relé do Piscinão
 * sumiu da rede, o Pi passou a responder "não consegui ler o relé", a rede dos poços ficou aberta e ninguém
 * soube por três dias.
 *
 * Regra, por planta de CONTROLLER_RELAY_HOSTS que não tem leitura direta (WAVESHARE_HOSTS):
 *  - o Pi respondeu há pouco e leu o relé no ciclo dele: "ok" → fecha o alarme, se houver, e zera;
 *  - o Pi respondeu, mas não leu o relé (ou o ciclo dele está parado): "sem relé";
 *  - o Pi não responde (ou a última resposta é velha): "sem controlador";
 *  - qualquer um dos dois por 30 min seguidos → abre RELE_OFFLINE (crítico), com o texto do caso atual.
 * Mesmo tipo e mesmo limiar da leitura direta, para a tela e o histórico tratarem igual. Queda do link da
 * planta inteira por mais de 30 min também abre (como na Barragem): sem link, ninguém vê o relé.
 * CONTROLLER_RELAY_ALERT=off desliga. Reinício do servidor recomeça a contagem.
 * DISCIPLINA (CLAUDE.md §14): não toca em decideAction, pickPollInterval nem pollSite.
 */
import { relayAsLive, type ControllerRelayLive } from "./controller-relay";
import { ALARM_TYPE_RELE_OFFLINE, RELE_OFFLINE_THRESHOLD_MS } from "./waveshare-live";

/** Resposta do Pi mais velha que isso não vale como "responde" (ele é lido a cada 15 s). */
export const PI_FRESH_MS = 90_000;
/** Ciclo da guarda mais velho que isso não vale como "leu o relé" (a guarda lê a cada 30 s). */
export const CYCLE_FRESH_MS = 90_000;

export type RelayView = "ok" | "sem_rele" | "sem_controlador";

export function isControllerRelayAlertEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CONTROLLER_RELAY_ALERT ?? "on").trim().toLowerCase() !== "off";
}

/** O que a última leitura do Pi diz sobre o relé, agora. */
export function viewOf(live: ControllerRelayLive | null, now: number): RelayView {
  if (!live || !live.ok || !live.readAt || now - live.readAt.getTime() >= PI_FRESH_MS) return "sem_controlador";
  const r = relayAsLive(live, now);
  if (!r.ok || !live.relay || live.relay.cycleAgeMs >= CYCLE_FRESH_MS) return "sem_rele";
  return "ok";
}

export type RelayStep = { since: number | null; open: boolean; close: boolean };

/** Um passo da regra, função pura. `since` = desde quando o relé está sem leitura. */
export function stepRelay(since: number | null, view: RelayView, now: number, limitMs = RELE_OFFLINE_THRESHOLD_MS): RelayStep {
  if (view === "ok") return { since: null, open: false, close: true };
  const start = since ?? now;
  return { since: start, open: now - start >= limitMs, close: false };
}

const hhmm = (t: number) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(t));

/** Texto visível ao operador: sem marca do equipamento de automação. */
export function relayDescription(siteName: string, view: Exclude<RelayView, "ok">, since: number): string {
  if (view === "sem_rele") {
    return `Em ${siteName}, o controlador da usina não consegue ler o relé desde ${hhmm(since)}. `
      + `Sem o relé, o controlador não comanda as cargas e o painel não vê o contator; se o relé perdeu a alimentação, `
      + `os contatos dele abrem e a carga fica sem energia. Conferir no local a alimentação e o cabo de rede do relé.`;
  }
  return `Em ${siteName}, o controlador da usina não responde desde ${hhmm(since)}: o painel não vê o relé nem o contator. `
    + `Conferir o controlador e a rede da planta.`;
}

export type RelaySweepDeps = {
  listSites: () => Promise<Array<{ id: number; slug: string; name: string }>>;
  /** Plantas lidas pelo controlador (CONTROLLER_RELAY_HOSTS) sem leitura direta do relé. */
  slugs: () => string[];
  /** Última leitura do Pi para a planta (getControllerRelay). */
  live: (slug: string) => ControllerRelayLive | null;
  listOpen: (siteId: number) => Promise<string[]>;
  open: (siteId: number, description: string) => Promise<void>;
  close: (siteId: number) => Promise<void>;
  event: (siteId: number, type: string, description: string) => Promise<void>;
  notify: (siteName: string, description: string) => Promise<void>;
  now?: () => number;
};

/** Varredura com memória do "desde quando" por planta. */
export function createControllerRelaySweep(deps: RelaySweepDeps) {
  const since = new Map<string, number | null>();
  // Plantas já conferidas no banco depois do boot: com tudo "ok" não há por que consultar a cada 30 s.
  const conferidas = new Set<string>();
  return async (): Promise<{ opened: number; closed: number }> => {
    const now = deps.now?.() ?? Date.now();
    const watched = new Set(deps.slugs());
    let opened = 0, closed = 0;
    for (const site of await deps.listSites()) {
      if (!watched.has(site.slug)) continue;
      const view = viewOf(deps.live(site.slug), now);
      const prev = since.get(site.slug) ?? null;
      const s = stepRelay(prev, view, now);
      since.set(site.slug, s.since);
      if (!s.open && !s.close) continue;
      if (s.close && prev === null && conferidas.has(site.slug)) continue;
      conferidas.add(site.slug);
      const isOpen = (await deps.listOpen(site.id)).includes(ALARM_TYPE_RELE_OFFLINE);
      if (s.open && !isOpen) {
        const d = relayDescription(site.name, view as Exclude<RelayView, "ok">, s.since!);
        await deps.open(site.id, d);
        await deps.event(site.id, ALARM_TYPE_RELE_OFFLINE, d);
        await deps.notify(site.name, d);
        opened++;
      } else if (s.close && isOpen) {
        // Fecha também alarme que ficou aberto de antes de um reinício.
        await deps.close(site.id);
        await deps.event(site.id, "RELE_ONLINE", "O controlador da usina voltou a ler o relé.");
        closed++;
      }
    }
    return { opened, closed };
  };
}
