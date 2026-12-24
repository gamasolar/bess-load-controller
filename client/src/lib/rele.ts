/**
 * Leitura do relé (bess.liveWaveshare) ainda vale? A direta, por 30 s. A que vem do controlador da usina
 * (o Pi lê o relé a cada 30 s e o painel lê o Pi a cada 15 s), por 90 s.
 */
export function releFresco(w: { ok: boolean; ageMs: number; source?: "direto" | "controlador" } | null | undefined): boolean {
  return !!w && w.ok && w.ageMs <= (w.source === "controlador" ? 90_000 : 30_000);
}

/** Por onde a leitura chega, para a tela de Equipamentos. */
export function releVia(w: { source?: "direto" | "controlador" } | null | undefined): string {
  return w?.source === "controlador" ? "pelo controlador da usina, a cada 30 s" : "pela rede da usina, a cada 10 s";
}
