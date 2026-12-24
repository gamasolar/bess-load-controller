/**
 * Leituras de uma planta para o front E, montadas no formato que e-vals.ts espera.
 *
 * Só leitura: usa as rotas que já existem. Potência, bateria e consumo vêm da leitura direta da usina
 * (camada 1, a cada 10 s); a nuvem (camada 2) entra quando a direta falta e para o que só ela tem
 * (inversores, entradas, saúde da bateria, energia do dia). Nada do laço de controle é tocado.
 */
import { agruparTentativas, textoTentativa } from "@/lib/acoes";
import { releFresco } from "@/lib/rele";
import { useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { useAgora, useVivo } from "@/lib/vivo";
import { ctlHistItems, useControllerActions, useControllerNext } from "@/components/controle/ControllerRule";
import { LIGADA, type Contator, type InvData, type PlantChip, type PlantData, type PumpLoad } from "./e-vals";

type Point = { rawKey: string; value: number | string | null };
type Device = { kind: string; name: string | null; ageSeconds?: number | null; points: Point[] };
export type Slug = "barragem" | "piscinao";

/** O que o servidor não informa por planta: nome das cargas e a chave de cada uma. */
const SITE = {
  barragem: {
    bomba: { name: "Bombas", sys: true },
    rede: { name: "Rede dos poços", desc: "2 poços", k: "K2", sys: true },
  },
  piscinao: {
    bomba: { name: "Bomba do café", sys: false },
    // Relação do operador (06/12/2026): submersas de 7,5, 12,5 e 15 CV e centrífuga de 15 CV.
    // sys: a rede dos poços é ligada e desligada pela guarda do Pi (relé 1 → K1), desde 09/12/2026.
    rede: { name: "Rede dos poços", desc: "4 bombas, 50 CV", k: "K1", sys: true },
  },
} as const;

const ACT: Record<string, string> = { TURN_ON: "Ligou", TURN_OFF: "Desligou", MODE_CHANGE: "Mudou o modo", CONFIG_CHANGE: "Mudou a configuração", ALERT: "Alerta" };
const SRC: Record<string, string> = { AUTO: "automático", MANUAL: "manual", BLACKOUT: "proteção", SYSTEM: "sistema" };

const nn = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pt = (d: Device, key: string) => nn(d.points.find((p) => p.rawKey === key)?.value);

/** Entradas (MPPT) em uso de um inversor: as que já geraram ≥1% da energia total dele. */
function inverter(d: Device): InvData {
  const total = pt(d, "mppt_total_cap") ?? 0;
  const mppt: number[] = [], volts: number[] = [];
  for (let n = 1; n <= 12; n++) {
    const cap = pt(d, `mppt_${n}_cap`);
    if (cap == null || total <= 0 || cap < total * 0.01) continue;
    const a = Math.max(0, pt(d, `pv${2 * n - 1}_i`) ?? 0) + Math.max(0, pt(d, `pv${2 * n}_i`) ?? 0);
    mppt.push(a);
    const u = pt(d, `pv${2 * n - 1}_u`);
    if (u != null && u > 200) volts.push(u);
  }
  // Sem corrente com as vizinhas gerando de verdade (com a usina limitada todas ficam perto de zero).
  const sorted = [...mppt].sort((a, b) => a - b), median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const dead = median > 1 ? mppt.findIndex((a) => a < 0.1) : -1;
  return {
    name: (d.name ?? "Inversor").replace(/^INV/i, "Inversor "),
    kw: pt(d, "active_power"), temp: pt(d, "temperature"), mppt, dead,
    vdc: volts.length ? volts.reduce((a, b) => a + b, 0) / volts.length : null,
    idc: mppt.length ? mppt.reduce((a, b) => a + b, 0) : null,
    acA: pt(d, "a_i"),
  };
}

/** "BESS (Barragem)" no banco vira "Barragem" na tela. */
export const plantName = (n: string) => n.replace(/^BESS\s*\((.+)\)$/i, "$1");

function when(ts: string | Date, now: Date): string {
  const t = new Date(ts);
  const hhmm = t.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(t)) / 86_400_000);
  return diff === 0 ? "hoje " + hhmm : diff === 1 ? "ontem " + hhmm : t.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + " " + hhmm;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Plantas da barra de cima (as duas do sistema), com o ponto de alarme de cada uma. */
export function usePlants(): PlantChip[] {
  const sites = trpc.bess.sites.useQuery(undefined, { refetchInterval: 60_000 }).data;
  return useMemo(() => (sites ?? [])
    .filter((x) => x.slug === "barragem" || x.slug === "piscinao")
    .sort((a, b) => (a.slug === "barragem" ? -1 : b.slug === "barragem" ? 1 : 0))
    .map((x) => ({ slug: x.slug, name: plantName(x.name), warn: (x.activeAlarms ?? 0) > 0 })), [sites]);
}

/** undefined = carregando; null = planta não encontrada. */
export function usePlantE(slug: Slug): PlantData | null | undefined {
  const status = trpc.bess.getSiteStatus.useQuery({ slug }, { refetchInterval: 30_000 }).data;
  const teleQ = trpc.telemetry.site.useQuery({ slug }, { refetchInterval: 60_000, retry: false });
  const tele = teleQ.data, teleAt = teleQ.dataUpdatedAt;
  // useVivo: a idade das leituras ao vivo continua andando mesmo se o navegador perder a conexão.
  const sl = useVivo(trpc.bess.liveSmartlogger.useQuery({ slug }, { refetchInterval: 10_000, retry: false }));
  const wave = useVivo(trpc.bess.liveWaveshare.useQuery({ slug }, { refetchInterval: 10_000, retry: false }));
  const { q: ruleQ, items } = useControllerNext(slug);
  // A lista vem nova a cada desenho; só troca quando o texto muda, para a tela não redesenhar à toa.
  const nextKey = items ? JSON.stringify(items.map((a) => [a.key, a.text])) : null;
  const next = useMemo(() => (items ? items.map((a) => ({ key: a.key as string, text: a.text })) : null), [nextKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const alarmsAll = trpc.bess.alarms.useQuery({ slug }, { refetchInterval: 60_000 }).data;
  // 60 e não 4: as tentativas sem efeito do controle antigo vêm em rajadas e são agrupadas numa linha.
  const actions = trpc.bess.getActions.useQuery({ slug, limit: 60 }, { refetchInterval: 60_000 }).data;
  // Manobras do controlador da usina (quem liga e desliga de fato onde ele existe): a mesma consulta da tela de Regras.
  const ctlActs = useControllerActions(slug, 2, ruleQ != null).data;
  const hist = trpc.bess.energyHistory.useQuery({ slug, days: 1 }, { refetchInterval: 5 * 60_000 }).data;
  // 30 dias: a mesma consulta da tela de Histórico (o servidor guarda o resultado por 5 min).
  const phQ = trpc.bess.pumpHours.useQuery({ slug, days: 30 }, { refetchInterval: 5 * 60_000, retry: false });
  const ph = phQ.data, phAt = phQ.dataUpdatedAt;

  // Relógio da tela: a idade da leitura anda mesmo sem dado novo.
  const tick = useAgora();

  return useMemo(() => {
    if (status === undefined) return undefined;
    if (status === null) return null;
    const now = new Date(tick);
    const cfg = SITE[slug] ?? SITE.barragem;
    const on = LIGADA[slug] ?? LIGADA.barragem;
    const devices = (tele?.devices ?? []) as unknown as Device[];
    const ess = devices.filter((d) => d.kind === "ess").sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const invDev = devices.filter((d) => d.kind === "inverter").sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const fresh = !!sl && sl.ok && sl.ageMs < 30_000;
    // Leituras por equipamento vêm da nuvem (a cada ~15 min). Velhas, não entram ao lado de um total ao vivo.
    const cloudAge = (d: Device) => (d.ageSeconds == null ? Infinity : d.ageSeconds * 1000 + Math.max(0, tick - teleAt));
    const cloudOk = invDev.length + ess.length > 0 && [...invDev, ...ess].every((d) => cloudAge(d) <= 20 * 60_000);
    const slEss = fresh ? nn(sl!.essPowerKw) : null;
    const soc = (fresh ? nn(sl!.soc) : null) ?? nn(status.derived.soc) ?? nn(status.state.currentSoc);
    const pv = (fresh ? nn(sl!.pvPowerKw) : null) ?? nn(status.state.currentPvPower);
    // Direta: negativo carregando (conferido 05/12). Na tela, + carrega.
    const bat = (slEss != null ? -slEss : null) ?? nn(status.state.currentBatteryPower);
    const load = (fresh ? nn(sl!.loadKw) : null) ?? nn(status.state.currentLoadPower);
    // Inversor em espera (sem sol) informa 0 Hz e 0 V: isso é "sem leitura", não o barramento parado (a bateria forma a rede).
    const viva = (v: number | null, min: number) => (v != null && v > min ? v : null);
    const busV = (fresh ? viva(nn(sl!.voltageAbV), 50) : null) ?? (cloudOk && invDev.length ? viva(pt(invDev[0], "ab_u"), 50) : null);
    const busHz = cloudOk && invDev.length ? viva(pt(invDev[0], "elec_freq"), 40) : null;
    const sum = (list: Device[], key: string) => { const v = list.map((d) => pt(d, key)).filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    const sohs = ess.map((d) => pt(d, "battery_soh")).filter((x): x is number => x != null);
    const socs = ess.map((d) => pt(d, "battery_soc")).filter((x): x is number => x != null);

    // O dia: faixas desde a meia-noite, do tamanho que o histórico devolve (5 min com leitura direta).
    const step = Math.max(1, hist?.bucketMinutes || 30), slots = Math.round(1440 / step);
    const series: PlantData["series"] = Array.from({ length: slots }, () => ({ pv: null, load: null, soc: null }));
    const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    for (const p of hist?.points ?? []) {
      const i = Math.floor((p.t - midnight.getTime()) / (step * 60_000));
      if (i >= 0 && i < slots) series[i] = { pv: p.pv, load: p.load, soc: p.soc };
    }
    const peaks = series.map((p) => p.pv).filter((x): x is number => x != null);

    const waveOk = releFresco(wave);
    const relay = !cfg.bomba.sys || !wave ? null : !waveOk ? "sem leitura" : wave.pumpRelayClosed ? "fechado" : "aberto";
    // Retorno do contator das bombas: o servidor só manda true/false quando a entrada está declarada como cabeada.
    // Só a carga acionada pelo controlador tem relé e retorno (no Piscinão, a bomba de 100 CV não tem).
    const k1: Contator = !cfg.bomba.sys || !wave || wave.contactorConfirmed == null ? null : !waveOk ? "sem leitura" : wave.contactorConfirmed ? "fechado" : "aberto";
    const wr = wave?.rede;
    const redeK: Contator = !wr ? null : !waveOk || wr.closed == null ? "sem leitura" : wr.closed ? "fechado" : "aberto";

    // Ligada: retorno do contator quando existe; senão, o consumo medido (mesma regra das horas de bomba).
    const pumpCount = status.site.pumpCount ?? 1, plural = cfg.bomba.sys && pumpCount > 1;
    // null = sem como saber (sem retorno e sem leitura do consumo): a tela não chama isso de "desligada".
    const aOn = k1 === "fechado" ? true : k1 === "aberto" ? false : load != null ? on.a(load) : null;
    const bOn = redeK === "fechado" ? true : redeK === "aberto" ? false : on.b && load != null ? on.b(load) : null;
    // Contator fechado sem o consumo da carga: algo no quadro impede a partida (proteção, boia, chave).
    // Só dá para afirmar quando a outra carga não está ligada (o consumo é o total da planta).
    const aSem = aOn === true && k1 === "fechado" && load != null && !on.a(load) && bOn !== true;
    const bSem = bOn === true && redeK === "fechado" && load != null && !!on.b && !on.b(load) && aOn !== true;
    // Contator dos poços fechado com a carga principal ligada pelo consumo (Piscinão: bomba do café): o total não
    // separa as duas, e contator fechado não prova poço rodando (23/12: parados com o contator fechado).
    const bJunto = bOn === true && redeK === "fechado" && !!on.b && aOn === true && k1 == null;
    // O consumo medido é o total da planta: só vira número de uma carga quando ela é a única ligada.
    const aKw = aOn === true && bOn !== true ? load : null;
    const bKw = bOn === true && aOn === false && on.b ? load : null;

    const alarms = (alarmsAll ?? []).filter((a) => a.active);
    const first = alarms[0];
    const alarmText = first ? String(first.description ?? first.type ?? "") : "";
    // Planta com controlador: só a regra dele, e só com leitura recente (next != null).
    const rule = next ? ruleQ?.rule ?? null : null;
    const ruleMain = rule ? rule.pumps ?? rule.wells : null;

    const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const today = ph?.days.find((d) => d.date === todayKey);
    const full = (ph?.days ?? []).filter((d) => !d.partial && d.date !== todayKey);
    const loads: PumpLoad[] = (ph?.loads ?? []).map((l) => {
      const t = today?.loads[l.key];
      return {
        label: l.label, hours: t?.hours ?? null, starts: t?.starts ?? 0, firstOn: t?.firstOn ?? null, lastOff: t?.lastOff ?? null,
        avg30: full.length ? full.reduce((s, d) => s + (d.loads[l.key]?.hours ?? 0), 0) / full.length : null,
      };
    });

    const data: PlantData = {
      slug, name: plantName(status.site.name), now, fresh,
      // Conversor da bateria parado com a leitura respondendo = bateria desligada (mesma regra de server/pump-hours.ts).
      batOff: fresh && nn(sl!.pcsRunning) === 0, cloudOk,
      readAt: fresh ? new Date(sl!.readAt) : status.state.lastTelemetryAt ? new Date(status.state.lastTelemetryAt) : null,
      soc, socs, units: Math.max(1, ess.length || 1),
      // Faixa da carga principal da regra do controlador: bombas; onde a guarda só tem os poços (Piscinão), os poços.
      floor: ruleMain ? ruleMain.off : status.config.socMinDesliga, religa: ruleMain ? ruleMain.on : status.config.socMinReliga,
      win: ruleMain ? `${ruleMain.from} às ${ruleMain.to}` : `${status.config.horarioLiberacao} às ${status.config.horarioCorte}`,
      regraCarga: rule && !rule.pumps ? "Poços" : undefined,
      mode: rule ? (rule.mode === "manual" ? "MANUAL" : "AUTO") : status.config.controlMode,
      // Planta comandada pelo controlador: sem a regra dele (sem leitura ou servidor sem o endereço), a tela não
      // usa o banco do painel no lugar.
      ruleMissing: cfg.bomba.sys || cfg.rede.sys ? !rule : !!ruleQ && !rule,
      next,
      pv, bat, load, busV, busHz,
      availKwh: fresh ? nn(sl!.dischargeableKwh) : null,
      genKwh: cloudOk ? sum(invDev, "day_cap") : null, peakKw: peaks.length ? Math.max(...peaks) : null,
      soh: sohs.length ? sohs.map((v) => Math.round(v) + "%").join(" e ") : null,
      invs: invDev.map(inverter), series, stepMin: step,
      bomba: {
        name: cfg.bomba.name, many: plural,
        cv: cfg.bomba.sys ? `${plural ? pumpCount + " × " : ""}${status.site.pumpPowerCv ?? 30} CV` : "100 CV",
        sys: cfg.bomba.sys, on: aOn, kw: aKw, relay: cfg.bomba.sys ? relay : null, contactor: cfg.bomba.sys ? k1 : null,
        semConsumo: aSem,
      },
      rede: { name: cfg.rede.name, desc: cfg.rede.desc, on: bOn, kw: bKw, k: cfg.rede.k, contactor: redeK, semConsumo: bSem, junto: bJunto, sys: cfg.rede.sys },
      loggerOk: fresh,
      alarmCount: alarms.length,
      alarmText: alarmText.length > 140 ? alarmText.slice(0, 139) + "…" : alarmText,
      log: [
        ...agruparTentativas(actions ?? []).map((a) => {
          const alvo = plural ? "as bombas" : "a bomba";
          const t = textoTentativa(a, alvo);
          return {
            at: new Date(a.timestamp).getTime(),
            what: t ? t.what : (ACT[a.action] ?? a.action) + (a.action === "TURN_ON" || a.action === "TURN_OFF" ? ` ${alvo}` : ""),
            note: t ? t.note : SRC[a.source] ?? String(a.source ?? ""),
          };
        }),
        ...ctlHistItems(slug, ctlActs).map((c) => ({ at: c.at, what: c.what, note: "controlador da usina" })),
      ].sort((x, y) => y.at - x.at).slice(0, 4).map((x) => ({ when: when(new Date(x.at), now), what: x.what, note: x.note })),
      pump: ph ? { rule: ph.rule, loads, at: phAt } : null,
    };
    return data;
  }, [slug, status, tele, teleAt, sl, wave, ruleQ, next, alarmsAll, actions, ctlActs, hist, ph, phAt, tick]);
}
