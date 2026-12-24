/**
 * Próxima ação do controlador da usina (guarda do Pi), carga por carga, em português.
 *
 * Repete a regra de decidir() de /opt/bess/guarda.py (v2.1) na mesma ordem: janela de horário,
 * SOC, intervalo mínimo entre manobras e limite de partidas. Não decide nada: só explica o que a
 * guarda vai fazer com os limites que ela mesma informou. O SOC usado é o do último ciclo dela.
 *
 * Horário previsto ("~17:10") é ESTIMATIVA: energia até o limite ÷ potência atual da bateria.
 * Sai marcado como "no ritmo atual" e só aparece quando a bateria anda no sentido certo.
 */

export interface NextRule {
  running: boolean;
  mode: "auto" | "manual" | null;
  /** null = a guarda desta planta não controla bombas (Piscinão: só a rede dos poços). */
  pumps: { on: number; off: number; from: string; to: string; minGapMin: number } | null;
  wells: { on: number; off: number; from: string; to: string; minGapMin: number; maxStarts: number; offManual: number } | null;
  state: {
    pumps: "ON" | "OFF" | null; wells: "ON" | "OFF" | null; soc: number | null;
    pumpsLastChangeAt: number | null; wellsLastChangeAt: number | null; wellsStartsToday: number | null;
  };
}

export interface NextAction {
  key: "pumps" | "wells";
  label: string;
  state: "ON" | "OFF" | null;
  text: string;
  tone: "ok" | "idle" | "warn";
  /** Ligada pelo botão do quadro, fora do controlador. */
  panel?: boolean;
}

export interface NextInput {
  now: Date;
  /** Potência da bateria em kW, positivo = carregando. null = sem leitura (sem horário previsto). */
  batteryKw: number | null;
  /** kWh por ponto de SOC da planta. */
  kwhPerPct: number;
  /** Carga ligada pelo botão do quadro: contator fechado com o relé do controlador aberto. */
  panel?: { pumps?: boolean; wells?: boolean };
}

/** Energia CA por 1% de SOC numa LUNA2000-215 (docs/engenharia/ENERGIA-CA-ENTREGUE-LUNA2000-215.md). */
export const KWH_PER_PCT_UNIT = 1.75;
const ESS_UNITS: Record<string, number> = { barragem: 1, piscinao: 2 };
export const kwhPerPctFor = (slug: string) => (ESS_UNITS[slug] ?? 1) * KWH_PER_PCT_UNIT;

const TZ = "America/Sao_Paulo";
/** Abaixo disso a bateria está praticamente parada e o horário previsto não significa nada. */
const MIN_RATE_KW = 1;
const MAX_ETA_H = 14;

const fmtClock = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const clock = (ms: number) => fmtClock.format(new Date(ms));
const pct = (v: number) => `${Math.round(v)}%`;
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
function nowMin(d: Date): number {
  const [h, m] = fmtClock.format(d).split(":").map(Number);
  return h * 60 + m;
}
/** ms do instante de hoje (no fuso da usina) em que o relógio marca hhmm. */
const todayAt = (now: Date, hhmm: string) => now.getTime() + (toMin(hhmm) - nowMin(now)) * 60_000;

/** Quando a bateria chega a `target`, no ritmo atual. null = não chega (sentido contrário ou parada). */
function etaTo(soc: number, target: number, inp: NextInput): number | null {
  const kw = inp.batteryKw;
  if (kw == null || Math.abs(kw) < MIN_RATE_KW) return null;
  const delta = target - soc;
  if (delta === 0 || Math.sign(delta) !== Math.sign(kw)) return null;
  const h = (Math.abs(delta) * inp.kwhPerPct) / Math.abs(kw);
  return h > MAX_ETA_H ? null : inp.now.getTime() + h * 3_600_000;
}

interface Limits { on: number; off: number; from: string; to: string; minGapMin: number; maxStarts: number }

function explain(
  name: { art: string; g: string; noun: string },
  lim: Limits, state: "ON" | "OFF" | null, soc: number | null,
  lastChangeAt: number | null, starts: number | null, inp: NextInput,
): Pick<NextAction, "text" | "tone"> {
  const allDay = lim.from === "00:00" && lim.to === "24:00";
  const m = nowMin(inp.now);
  const inWindow = allDay || (toMin(lim.from) <= m && m < toMin(lim.to));
  if (state == null) return { text: `Sem leitura do estado: ${name.noun}.`, tone: "warn" };
  if (soc == null) return { text: `Sem leitura da bateria no controlador: ele mantém ${name.art} ${name.noun} desligad${name.g}s.`, tone: "warn" };

  if (state === "ON") {
    const socEta = etaTo(soc, lim.off, inp);
    if (allDay) {
      return { text: socEta != null
        ? `Ligad${name.g}s. Param por volta de ${clock(socEta)}, quando a bateria chegar a ${pct(lim.off)} (estimativa no ritmo atual).`
        : `Ligad${name.g}s. Param quando a bateria chegar a ${pct(lim.off)}.`, tone: "ok" };
    }
    const end = todayAt(inp.now, lim.to);
    if (socEta != null && socEta < end) {
      return { text: `Ligad${name.g}s. Param por volta de ${clock(socEta)}, quando a bateria chegar a ${pct(lim.off)} (estimativa no ritmo atual). Se não, às ${lim.to}.`, tone: "ok" };
    }
    if (socEta == null && inp.batteryKw != null && inp.batteryKw >= MIN_RATE_KW) {
      return { text: `Ligad${name.g}s. A bateria está carregando; param às ${lim.to}, fim do horário, ou se ela cair a ${pct(lim.off)}.`, tone: "ok" };
    }
    if (socEta != null) {
      return { text: `Ligad${name.g}s. Param às ${lim.to}, fim do horário; no ritmo atual a bateria não chega a ${pct(lim.off)} antes disso.`, tone: "ok" };
    }
    return { text: `Ligad${name.g}s. Param quando a bateria chegar a ${pct(lim.off)} ou às ${lim.to}, o que vier primeiro.`, tone: "ok" };
  }

  // Desligada: janela, partidas, SOC, intervalo. A guarda testa o intervalo antes das partidas;
  // aqui o limite vem antes para não prometer "liga às X" num dia que já esgotou as partidas.
  if (!inWindow) {
    return m < toMin(lim.from)
      ? { text: `Desligad${name.g}s. O horário abre às ${lim.from}; ligam se a bateria estiver com ${pct(lim.on)} ou mais.`, tone: "idle" }
      : { text: `Desligad${name.g}s até amanhã: o horário terminou às ${lim.to}. Amanhã ligam a partir das ${lim.from}, com a bateria em ${pct(lim.on)} ou mais.`, tone: "idle" };
  }
  if (lim.maxStarts > 0 && starts != null && starts >= lim.maxStarts) {
    return { text: `Desligad${name.g}s até amanhã: já foram ${starts} partidas hoje, o limite do controlador.`, tone: "warn" };
  }
  if (soc < lim.on) {
    const falta = `agora ${pct(soc)}, faltam ${Math.ceil(lim.on - soc)} pontos`;
    const socEta = etaTo(soc, lim.on, inp);
    const end = allDay ? Infinity : todayAt(inp.now, lim.to);
    const when = socEta == null ? ""
      : socEta < end ? ` No ritmo atual, por volta de ${clock(socEta)}.`
      : ` No ritmo atual não chega antes das ${lim.to}.`;
    return { text: `Desligad${name.g}s. Ligam quando a bateria chegar a ${pct(lim.on)} (${falta}).${when}`, tone: "idle" };
  }
  if (lastChangeAt != null) {
    const free = lastChangeAt + lim.minGapMin * 60_000;
    if (inp.now.getTime() < free) {
      return { text: `Desligad${name.g}s. A bateria já permite; ligam às ${clock(free)}, quando completar ${lim.minGapMin} min da última manobra.`, tone: "idle" };
    }
  }
  return { text: `Devem ligar no próximo ciclo do controlador (até 30 s): bateria em ${pct(soc)}, dentro do horário.`, tone: "ok" };
}

const PUMPS = { art: "as", g: "a", noun: "bombas" };
const WELLS = { art: "os", g: "o", noun: "poços" };

/** Carga rodando por fora do controlador: a guarda não a desliga em limite nenhum. */
function byPanel(name: { art: string; g: string; noun: string }, soc: number | null, floor: number, inp: NextInput): Pick<NextAction, "text" | "tone" | "panel"> {
  const eta = soc == null ? null : etaTo(soc, floor, inp);
  return {
    tone: "warn", panel: true,
    text: `Ligad${name.g}s no quadro, fora do controlador: nada ${name.g === "a" ? "as" : "os"} desliga pela bateria.`
      + (eta != null ? ` No ritmo atual a bateria chega a ${pct(floor)} por volta de ${clock(eta)}.` : soc != null ? ` Bateria em ${pct(soc)}.` : ""),
  };
}

export function controllerNext(r: NextRule, inp: NextInput): NextAction[] {
  // Piso de cada carga ligada no quadro: o dela (antes os poços usavam o das bombas).
  const wellsFloor = r.wells ? (r.mode === "manual" ? r.wells.offManual : r.wells.off) : null;
  if (!r.running) {
    const out: NextAction[] = [{ key: r.pumps ? "pumps" : "wells", label: "Controlador", state: null, tone: "warn",
      text: "O programa de controle no Pi está parado: nenhuma carga liga até ele voltar." }];
    if (inp.panel?.pumps && r.pumps) out.push({ key: "pumps", label: "Bombas", state: "ON", ...byPanel(PUMPS, r.state.soc, r.pumps.off, inp) });
    if (inp.panel?.wells && wellsFloor != null) out.push({ key: "wells", label: "Poços", state: "ON", ...byPanel(WELLS, r.state.soc, wellsFloor, inp) });
    return out;
  }
  const soc = r.state.soc;
  const out: NextAction[] = [];

  if (!r.pumps) {
    // Planta sem bombas na guarda: só a rede dos poços (abaixo).
  } else if (inp.panel?.pumps) {
    out.push({ key: "pumps", label: "Bombas", state: "ON", ...byPanel(PUMPS, soc, r.pumps.off, inp) });
  } else if (r.mode === "manual") {
    out.push({ key: "pumps", label: "Bombas", state: r.state.pumps, tone: "warn",
      text: "Fora do automático: o controlador não liga as bombas. Elas só rodam se ligadas no quadro." });
  } else if (r.mode === "auto") {
    out.push({ key: "pumps", label: "Bombas", state: r.state.pumps,
      ...explain(PUMPS, { ...r.pumps, maxStarts: 0 }, r.state.pumps, soc, r.state.pumpsLastChangeAt, null, inp) });
  } else {
    out.push({ key: "pumps", label: "Bombas", state: r.state.pumps, tone: "warn", text: "Modo do controlador sem leitura." });
  }

  if (r.wells) {
    // Bombas fora do automático: a guarda passa os poços para 24 h, parando no limite do manual.
    const w = r.mode === "manual"
      ? { on: r.wells.on, off: r.wells.offManual, from: "00:00", to: "24:00", minGapMin: r.wells.minGapMin, maxStarts: r.wells.maxStarts }
      : { ...r.wells };
    out.push({ key: "wells", label: "Poços", state: inp.panel?.wells ? "ON" : r.state.wells,
      ...(inp.panel?.wells ? byPanel(WELLS, soc, wellsFloor!, inp)
        : r.mode == null
        ? { text: "Modo do controlador sem leitura.", tone: "warn" as const }
        : explain(WELLS, w, r.state.wells, soc, r.state.wellsLastChangeAt, r.state.wellsStartsToday, inp)) });
  }
  return out;
}
