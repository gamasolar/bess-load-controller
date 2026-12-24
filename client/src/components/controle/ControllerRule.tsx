/**
 * Regra em uso no controlador da usina (Pi). Só mostra: os limites estão gravados no controlador
 * e mudar por aqui é uma etapa futura. Usada no lugar dos limites do banco onde o Pi comanda.
 */
import { releFresco } from "@/lib/rele";
import { useEffect, useState, type CSSProperties } from "react";
import { trpc } from "@/lib/trpc";
import { useVivo } from "@/lib/vivo";
import { controllerNext, kwhPerPctFor, type NextAction } from "@/lib/controller-next";

export type RuleQuery = NonNullable<ReturnType<typeof useControllerRule>["data"]>;
export type Rule = NonNullable<RuleQuery["rule"]>;

/** null = a planta não tem controlador que informe a regra; usar o bess_config como antes. */
export function useControllerRule(slug: string) {
  // useVivo: a idade da regra (ageMs) continua andando se o navegador perder a conexão; sem isso a última
  // resposta guardada pareceria recente para sempre e a regra nunca viraria "sem leitura".
  return { data: useVivo(trpc.bess.controllerRule.useQuery({ slug }, { refetchInterval: 60_000, retry: false })) };
}

const STALE_MS = 5 * 60_000;
const pct = (v: number) => `${Math.round(v)}%`;
const ago = (ms: number | null) => (ms == null ? "" : ms < 90_000 ? "há 1 min" : `há ${Math.round(ms / 60_000)} min`);
const hhmm = (d: Date | string | null) => (d ? new Date(d).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "—");

/** Frase curta para cabeçalhos ("quem comanda"). */
/** "das 07:00 às 19:00", ou "o dia todo" para 00:00–24:00. */
export const janela = (from: string, to: string) => (from === "00:00" && to === "24:00" ? "o dia todo" : `das ${from} às ${to}`);

export function ruleSentence(r: Rule): string {
  const w = r.wells ? ` Poços ligam com ${pct(r.wells.on)} e param em ${pct(r.wells.off)}, ${janela(r.wells.from, r.wells.to)}.` : "";
  if (!r.pumps) {
    if (r.mode === "manual" && r.wells) return `Poços no modo manual: rodam a qualquer hora e param em ${pct(r.wells.offManual)}.`;
    return `Controlador da usina:${w}`;
  }
  if (r.mode === "manual") return `Bombas fora do automático: o controlador não liga as bombas.${r.wells ? ` Poços a qualquer hora, param em ${pct(r.wells.offManual)}.` : ""}`;
  return `Controlador da usina: bombas ligam com ${pct(r.pumps.on)} e param em ${pct(r.pumps.off)}, ${janela(r.pumps.from, r.pumps.to)}.${w}`;
}

export function ruleIsStale(q: RuleQuery): boolean {
  return !q.ok || q.ageMs == null || q.ageMs > STALE_MS;
}

export function ControllerRuleCard({ slug, q, soc, kind }: { slug: string; q: RuleQuery; soc: number | null; kind: "cx" | "pc" }) {
  const r = q.rule;
  const note = kind === "cx" ? "cx-note" : "pc-note";
  const warn = kind === "cx" ? { className: note, "data-tone": "warn" } : { className: `${note} pc-warn` };
  const Title = kind === "cx" ? "h2" : "h3";

  const rows: Array<[string, string]> = !r ? [] : [
    ...(r.pumps ? [["Bombas", `ligam com ${pct(r.pumps.on)}, param em ${pct(r.pumps.off)}, ${janela(r.pumps.from, r.pumps.to)}; pelo menos ${r.pumps.minGapMin} min entre manobras`] as [string, string]] : []),
    ...(r.wells ? [["Poços", `ligam com ${pct(r.wells.on)}, param em ${pct(r.wells.off)}, ${janela(r.wells.from, r.wells.to)}; pelo menos ${r.wells.minGapMin} min entre manobras e até ${r.wells.maxStarts} partidas por dia`] as [string, string]] : []),
    r.pumps
      ? ["Bombas fora do automático", r.wells ? `o controlador não liga as bombas; os poços podem rodar a qualquer hora e param em ${pct(r.wells.offManual)}` : "o controlador não liga as bombas"]
      : ["Poços no modo manual", r.wells ? `rodam a qualquer hora e param em ${pct(r.wells.offManual)}` : "sem regra"],
    ["Modo agora", r.mode === "manual" ? (r.pumps ? "bombas fora do automático" : "poços no modo manual") : r.mode === "auto" ? "automático" : "sem leitura"],
  ];
  // Faixa da bateria: a da carga principal da regra (bombas; no Piscinão, os poços).
  const main = r ? (r.pumps ? { ...r.pumps, nome: "bombas" } : r.wells ? { ...r.wells, nome: "poços" } : null) : null;

  return (
    <section className={kind === "cx" ? "cx-card" : "pc-card"} aria-labelledby="regra-ctl">
      <header>
        <div>
          <Title id="regra-ctl" className={kind === "cx" ? "d" : undefined}>Regra em uso no controlador da usina</Title>
          <p className={kind === "cx" ? "cx-sub" : "pc-sub"}>
            Quem liga e desliga as cargas é o controlador na planta. Estes são os limites gravados nele{q.readAt ? `, lidos ${ago(q.ageMs)}` : ""}.
          </p>
        </div>
      </header>
      {!r && <p {...warn}>Sem leitura da regra do controlador ({q.err ?? "sem resposta"}). A tela não mostra outra regra no lugar.</p>}
      {main && kind === "cx" && (
        <div className="cx-bar" role="img" aria-label={`Carga ${soc == null ? "sem leitura" : pct(soc)}, ${main.nome} param em ${pct(main.off)} e ligam em ${pct(main.on)}`}>
          <i style={{ width: `${Math.max(0, Math.min(100, soc ?? 0))}%` }} />
          <span data-k="off" data-label={`${main.nome} param ${pct(main.off)}`} style={{ left: `${main.off}%` }} />
          <span data-k="on" data-label={`${main.nome} ligam ${pct(main.on)}`} style={{ left: `${main.on}%` }} />
        </div>
      )}
      {/* No celular os rótulos presos às marcas não cabem (o da esquerda saía da tela): viram legenda. */}
      {main && kind === "cx" && (
        <p className="cx-bar-leg" aria-hidden="true">
          <span data-k="off">{main.nome} param {pct(main.off)}</span>
          <span data-k="on">{main.nome} ligam {pct(main.on)}</span>
        </p>
      )}
      {r && (
        <dl style={{ margin: 0, display: "grid", gap: 8 }}>
          {rows.map(([k, v]) => (
            <div key={k} className="cx-kv" style={{ display: "grid", gridTemplateColumns: "minmax(0, 12em) minmax(0, 1fr)", gap: 12, fontSize: 14, lineHeight: 1.4 }}>
              <dt style={{ fontWeight: 600 }}>{k}</dt>
              <dd style={{ margin: 0 }}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {r && <ControllerNext slug={slug} style={{ marginTop: 4 }} />}
      {r && r.pending && <p {...warn}>A regra foi alterada no controlador e só passa a valer quando ele reiniciar.</p>}
      <p className={note}>Mudar estes limites pela tela é uma etapa seguinte. Por enquanto, a mudança é feita no controlador.</p>
    </section>
  );
}

/** Leitura direta da bateria serve para o horário previsto só se for recente. */
const SL_FRESH_MS = 2 * 60_000;
/** Carga a partir da qual a bomba está rodando (histórico: 0–15 kW parada, 45–55 kW rodando). */
const PUMP_ON_KW = 30;

/**
 * Regra do controlador + próxima ação de cada carga. `q` null = planta sem controlador que informe
 * a regra (a tela segue como antes). `items` null = sem regra confiável agora (sem leitura ou velha):
 * a tela avisa e não mostra regra nenhuma no lugar.
 */
export function useControllerNext(slug: string): { q: RuleQuery | null | undefined; items: NextAction[] | null } {
  const q = useControllerRule(slug).data;
  const sl = useVivo(trpc.bess.liveSmartlogger.useQuery({ slug }, { refetchInterval: 30_000, retry: false, enabled: q != null }));
  const wave = useVivo(trpc.bess.liveWaveshare.useQuery({ slug }, { refetchInterval: 10_000, retry: false, enabled: q != null }));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  if (!q || !q.rule || ruleIsStale(q)) return { q, items: null };
  // Leitura direta: essPowerKw negativo = carregando. Aqui positivo = carregando.
  const kw = sl && sl.ok && sl.ageMs < SL_FRESH_MS && typeof sl.essPowerKw === "number" ? -sl.essPowerKw : null;
  // Ligada pelo botão do quadro: retorno do contator fechado com o relé do controlador aberto.
  // Sem o retorno cabeado, usa a carga medida (bomba ≳ 45 kW) com o relé aberto.
  const waveFresh = releFresco(wave);
  const relay = (ch: number) => (waveFresh ? wave!.relays?.[ch] ?? null : null);
  const loadKw = sl && sl.ok && sl.ageMs < SL_FRESH_MS && typeof sl.loadKw === "number" ? sl.loadKw : null;
  const pumpsContactor = waveFresh ? wave!.contactorConfirmed ?? (loadKw != null ? loadKw >= PUMP_ON_KW : null) : null;
  // Relé de cada carga: bombas no relé 1; poços no relé da entrada do contator deles (Barragem 2, Piscinão 1).
  const wellsCh = wave?.rede ? wave.rede.input - 1 : null;
  const panel = {
    pumps: !!q.rule.pumps && pumpsContactor === true && relay(0) === false,
    wells: waveFresh && wellsCh != null && wave!.rede?.closed === true && relay(wellsCh) === false,
  };
  return { q, items: controllerNext(q.rule, { now: new Date(now), batteryKw: kw, kwhPerPct: kwhPerPctFor(slug), panel }) };
}

// Cores do tema da tela quando ela define (front E, claro ou escuro); senão, as de sempre.
const TONE: Record<NextAction["tone"], string> = { ok: "var(--tone-ok, #3fb68b)", idle: "var(--tone-idle, #8a94a3)", warn: "var(--tone-warn, #e0a42e)" };

/** "O que o controlador vai fazer": uma linha por carga. Mesmo texto em todas as telas. */
export function ControllerNext({ slug, title = true, className, style }: {
  slug: string; title?: boolean; className?: string; style?: CSSProperties;
}) {
  const { q, items } = useControllerNext(slug);
  if (q == null) return null;
  const hasEta = items?.some((a) => a.text.includes("ritmo atual"));
  return (
    <section className={className} style={{ display: "grid", gap: 6, fontSize: 13, lineHeight: 1.45, ...style }} aria-label="Próxima ação do controlador">
      {title && <strong style={{ fontSize: 13 }}>O que o controlador da usina vai fazer</strong>}
      {!items && (
        <p style={{ margin: 0, color: TONE.warn }}>
          {q.rule ? `Sem leitura recente do controlador (última às ${hhmm(q.readAt)}).` : `Sem leitura do controlador (${q.err ?? "sem resposta"}).`}{" "}
          A tela não mostra outra regra no lugar.
        </p>
      )}
      {items?.map((a) => (
        <p key={a.key + a.label} style={{ margin: 0, display: "grid", gridTemplateColumns: "auto 1fr", gap: 8, alignItems: "baseline" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
            <i aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: TONE[a.tone], display: "inline-block" }} />
            {a.label}
          </span>
          <span>{a.text}</span>
        </p>
      ))}
      {hasEta && <p style={{ margin: 0, opacity: 0.7, fontSize: 12 }}>Horários com "ritmo atual" são estimativas pela potência da bateria agora; nuvem e sol mudam o ritmo.</p>}
    </section>
  );
}

// ── Manobras feitas pelo controlador da usina (registro do Pi) ──

export type CtlActionsQuery = NonNullable<ReturnType<typeof useControllerActions>["data"]>;
export type CtlAction = CtlActionsQuery["actions"][number];

/** Só busca onde há controlador (`enabled`); o Pi lê o registro do fim até o dia pedido. */
export function useControllerActions(slug: string, days: number, enabled: boolean) {
  return trpc.bess.controllerActions.useQuery({ slug, days }, { enabled, refetchInterval: 60_000, retry: false });
}

export function ctlActionText(a: Pick<CtlAction, "load" | "action">): string {
  return `${a.action === "ON" ? "Ligou" : "Desligou"} ${a.load === "pumps" ? "as bombas" : "os poços"}`;
}

/** Até esta data o relé do controlador da Barragem não estava ligado ao contator (instalado em 08/12/2026):
 *  as manobras registradas antes disso não moveram a bomba. */
const RELAY_WIRED_FROM: Record<string, number> = { barragem: Date.parse("2026-12-08T00:00:00-03:00") };
export const ctlBeforeWiring = (slug: string, at: number) => at < (RELAY_WIRED_FROM[slug] ?? 0);
export const CTL_UNWIRED_NOTE = "relé ainda não ligado ao contator: não moveu a carga";

/** Motivo gravado pela guarda, em português de tela. */
export function ctlReason(r: string): string {
  return r
    .replace(/sem leitura válida do logger/g, "sem leitura da bateria")
    .replace(/fora da janela (\d\d:\d\d)-(\d\d:\d\d)/g, "fora do horário $1–$2")
    .replace(/^fora da janela$/g, "fora do horário")
    .replace(/SOC (\d+(?:\.\d+)?)%/g, (_, v) => `bateria em ${Math.round(Number(v))}%`)
    .replace(/ >= /g, " ≥ ").replace(/ <= /g, " ≤ ")
    .replace(/ e janela$/, ", dentro do horário")
    .replace(/; relé: .*/, " (falha ao falar com o relé)");
}

/** Item comum para juntar ações do painel e manobras do controlador numa lista só. */
export interface HistItem { key: string; at: number; who: string; src: string; what: string; soc: number | null; note: string | null }

export function ctlHistItems(slug: string, q: CtlActionsQuery | null | undefined): HistItem[] {
  return (q?.actions ?? []).map((a, i) => ({
    key: `ctl-${a.at}-${a.load}-${i}`, at: a.at, who: "Controlador da usina", src: "CTL",
    what: ctlActionText(a), soc: a.soc,
    note: ctlReason(a.reason) + (a.mode === "manual" ? " · bombas fora do automático" : "") + (ctlBeforeWiring(slug, a.at) ? ` · ${CTL_UNWIRED_NOTE}` : ""),
  }));
}
