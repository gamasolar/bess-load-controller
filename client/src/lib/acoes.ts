/**
 * Ações registradas pelo painel (bess_actions) em linguagem de tela.
 *
 * Até 24/12/2026 o laço de controle antigo do painel mandava ligar/desligar pela automação aposentada (Sonoff)
 * quando a faixa do banco mandava; ela não respondia e nada mudava na planta. Essas tentativas chegavam à tela
 * como "Desligou a bomba", centenas por dia. Ficam no histórico: aqui viram "Tentou desligar, sem efeito" e as
 * seguidas viram uma linha. Desde então o painel não manda mais comando nenhum.
 */
export interface AcaoPainel {
  timestamp: Date | string;
  action: string;
  source: string;
  pumpStateBefore?: string | null;
  pumpStateAfter?: string | null;
  metadata?: unknown;
}

/** Comando de ligar/desligar que não mudou nada: estado igual antes e depois e a automação não confirmou. */
export function semEfeito(a: AcaoPainel): boolean {
  if (a.action !== "TURN_ON" && a.action !== "TURN_OFF") return false;
  if (a.pumpStateBefore == null || a.pumpStateBefore !== a.pumpStateAfter) return false;
  const m = typeof a.metadata === "string" ? a.metadata : JSON.stringify(a.metadata ?? "");
  return /não confirmou|offline|timeout/i.test(m);
}

/** Junta tentativas sem efeito seguidas (mesma ação e origem). Lista em ordem do mais novo para o mais velho. */
export function agruparTentativas<T extends AcaoPainel>(list: T[]): Array<T & { tentativas: number; desde: number }> {
  const out: Array<T & { tentativas: number; desde: number }> = [];
  for (const a of list) {
    const t = new Date(a.timestamp).getTime();
    const ult = out[out.length - 1];
    if (ult && semEfeito(a) && semEfeito(ult) && ult.action === a.action && ult.source === a.source) {
      ult.tentativas += 1;
      ult.desde = Math.min(ult.desde, t);
      continue;
    }
    out.push({ ...a, tentativas: 1, desde: t });
  }
  return out;
}

const hm = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** "Tentou desligar a bomba 128 vezes, sem efeito" e a nota com o período. null = ação comum. */
export function textoTentativa(a: { action: string; tentativas: number; desde: number; timestamp: Date | string } & AcaoPainel, alvo: string): { what: string; note: string } | null {
  if (!semEfeito(a)) return null;
  const verbo = a.action === "TURN_ON" ? "ligar" : "desligar";
  const vezes = a.tentativas > 1 ? ` ${a.tentativas} vezes` : "";
  const fim = new Date(a.timestamp).getTime();
  return {
    what: `Tentou ${verbo} ${alvo}${vezes}, sem efeito`,
    note: `automação antiga do painel, que não responde${a.tentativas > 1 ? ` · das ${hm(a.desde)} às ${hm(fim)}` : ""}`,
  };
}
