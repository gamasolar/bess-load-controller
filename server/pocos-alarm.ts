/**
 * Aviso "poços com o contator fechado e sem consumo". SÓ LEITURA: abre e fecha registro em bess_alarms e
 * manda a mensagem; não liga nem desliga nada.
 *
 * Motivo (24/12/2026): em 22/12 07:18 e em 23/12 07:00 o retorno do contator dos poços do Piscinão caiu por
 * ~30 s com o relé do controlador fechado. Os poços pararam e não voltaram sozinhos (o contator voltou a
 * fechar, mas as bombas não partiram de novo). Em 23/12 ficaram parados o dia e a noite inteiros sem
 * nenhum aviso, porque contator fechado parecia "ligado".
 *
 * Regra: contator dos poços fechado e o consumo da planta abaixo da faixa dos poços (e abaixo da carga
 * principal) por 30 min seguidos. Mesma régua das horas de bomba (PUMP_LOADS em pump-hours.ts):
 *  - consumo na faixa dos poços (10–45 kW no Piscinão): poços rodando → fecha e zera;
 *  - consumo de outra carga (≥ 45 kW: bomba de 100 CV): não dá para separar → não muda nada;
 *  - consumo abaixo das duas: conta o tempo; passou de 30 min → abre;
 *  - contator aberto: não é "sem consumo" → fecha e zera;
 *  - sem leitura do contator ou do consumo: não afirma nada (nem abre nem fecha nem zera).
 * Só vale para plantas cuja régua tem a carga "pocos" (hoje, o Piscinão). POCOS_ALERT=off desliga.
 * DISCIPLINA (CLAUDE.md §14): não toca em decideAction, pickPollInterval nem pollSite.
 */
import { PUMP_LOADS } from "./pump-hours";

export const ALARM_POCOS_SEM_CONSUMO = "POCOS_SEM_CONSUMO";
export const POCOS_SEM_CONSUMO_MS = 30 * 60_000;

export function isPocosAlertEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.POCOS_ALERT ?? "on").trim().toLowerCase() !== "off";
}

/** Plantas com a régua dos poços pelo consumo. */
export function pocosSites(): string[] {
  return Object.entries(PUMP_LOADS).filter(([, d]) => d.loads.some((l) => l.key === "pocos")).map(([s]) => s);
}

export type PocosReading = { contactorClosed: boolean | null; loadKw: number | null };
export type PocosStep = { since: number | null; open: boolean; close: boolean };

/** Um passo da regra, função pura. `since` = desde quando o contator está fechado sem consumo. */
export function stepPocos(slug: string, since: number | null, r: PocosReading, now: number, limitMs = POCOS_SEM_CONSUMO_MS): PocosStep {
  const loads = PUMP_LOADS[slug]?.loads ?? [];
  const wells = loads.find((l) => l.key === "pocos");
  if (!wells || r.contactorClosed == null || r.loadKw == null) return { since, open: false, close: false };
  if (r.contactorClosed === false) return { since: null, open: false, close: true };
  if (wells.isOn(r.loadKw)) return { since: null, open: false, close: true };
  if (loads.some((l) => l.key !== "pocos" && l.isOn(r.loadKw!))) return { since, open: false, close: false };
  const start = since ?? now;
  return { since: start, open: now - start >= limitMs, close: false };
}

const hhmm = (t: number) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(t));

export function pocosDescription(since: number, loadKw: number): string {
  const kw = loadKw.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  return `Contator dos poços fechado desde ${hhmm(since)}, mas a planta consome só ${kw} kW: os poços não estão rodando. `
    + `Conferir o quadro dos poços (proteção, boia, chave) e religar no local; depois de uma queda do contator eles não voltam sozinhos.`;
}

export type PocosSweepDeps = {
  listSites: () => Promise<Array<{ id: number; slug: string; name: string }>>;
  /** Leitura ao vivo do contator dos poços e do consumo; null em cada campo = sem leitura recente. */
  reading: (slug: string) => PocosReading;
  listOpen: (siteId: number) => Promise<string[]>;
  open: (siteId: number, description: string) => Promise<void>;
  close: (siteId: number) => Promise<void>;
  event: (siteId: number, description: string) => Promise<void>;
  notify: (siteName: string, description: string) => Promise<void>;
  now?: () => number;
};

/** Varredura com memória do "desde quando" por planta. Reinício do servidor recomeça a contagem. */
export function createPocosSweep(deps: PocosSweepDeps) {
  const since = new Map<string, number | null>();
  const sites = new Set(pocosSites());
  return async (): Promise<{ opened: number; closed: number }> => {
    const now = deps.now?.() ?? Date.now();
    let opened = 0, closed = 0;
    for (const site of await deps.listSites()) {
      if (!sites.has(site.slug)) continue;
      const r = deps.reading(site.slug);
      const s = stepPocos(site.slug, since.get(site.slug) ?? null, r, now);
      since.set(site.slug, s.since);
      if (!s.open && !s.close) continue;
      const isOpen = (await deps.listOpen(site.id)).includes(ALARM_POCOS_SEM_CONSUMO);
      if (s.open && !isOpen) {
        const d = pocosDescription(s.since!, r.loadKw!);
        await deps.open(site.id, d);
        await deps.event(site.id, d);
        await deps.notify(site.name, d);
        opened++;
      } else if (s.close && isOpen) {
        await deps.close(site.id);
        closed++;
      }
    }
    return { opened, closed };
  };
}
