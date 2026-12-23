/**
 * Idade de uma leitura "ao vivo" que continua andando no navegador.
 *
 * As rotas ao vivo (leitura direta da usina, relé do controlador, regra do controlador) devolvem `ageMs`:
 * a idade que o servidor mediu ao responder. Quando o navegador perde a conexão, a última resposta fica
 * guardada e esse número congela; quem compara `ageMs < 30 s` seguiria dizendo "ao vivo" para sempre.
 *
 * Aqui a idade é a do servidor mais o tempo desde que a resposta chegou. As duas pontas dessa conta usam o
 * relógio do próprio navegador, então relógio errado no aparelho não envelhece nem rejuvenesce a leitura.
 */
import { useMemo, useSyncExternalStore } from "react";

/** Idade agora (ms) de uma leitura que tinha `ageMs` quando chegou, em `recebidoEm` (relógio do navegador). */
export function idadeAgora(ageMs: number, recebidoEm: number, agora: number): number {
  return ageMs + Math.max(0, agora - recebidoEm);
}

// Um relógio só para a tela toda: todos os usos andam juntos, a cada 5 s.
const PASSO_MS = 5_000;
const ouvintes = new Set<() => void>();
let agoraAtual = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

function assinar(cb: () => void): () => void {
  ouvintes.add(cb);
  if (!timer) timer = setInterval(() => { agoraAtual = Date.now(); ouvintes.forEach((f) => f()); }, PASSO_MS);
  return () => {
    ouvintes.delete(cb);
    if (ouvintes.size === 0 && timer) { clearInterval(timer); timer = null; }
  };
}
/** Com o relógio parado (nenhuma tela usando), a hora guardada pode estar velha: atualiza antes de devolver. */
function lerAgora(): number {
  if (!timer && Date.now() - agoraAtual > PASSO_MS) agoraAtual = Date.now();
  return agoraAtual;
}

/** Hora do relógio da tela (ms), atualizada a cada 5 s. */
export function useAgora(): number {
  return useSyncExternalStore(assinar, lerAgora, lerAgora);
}

/**
 * Dado de uma consulta ao vivo com `ageMs` corrigido para agora. Uso:
 * `const sl = useVivo(trpc.bess.liveSmartlogger.useQuery(...))`, no lugar de `.data`.
 * Devolve o mesmo tipo de `.data` (o tipo é tirado da consulta inteira, porque o resultado do useQuery é
 * uma união de estados e o TypeScript não infere o tipo do dado a partir de um campo dela).
 */
export function useVivo<Q extends { data: unknown; dataUpdatedAt: number }>(q: Q): Q["data"] {
  const agora = useAgora();
  const dado = q.data as { ageMs?: number | null } | null | undefined, recebidoEm = q.dataUpdatedAt;
  return useMemo(
    () => (dado && typeof dado.ageMs === "number" ? { ...dado, ageMs: idadeAgora(dado.ageMs, recebidoEm, agora) } : dado),
    [dado, recebidoEm, agora],
  ) as Q["data"];
}
