/**
 * Endereços do front E e a tradução dos endereços dos fronts anteriores. Função pura, testada em
 * rotas.test.ts.
 */

/** Telas da planta: /planta/<planta> (agora, foto), /esquema, /historico, /medicoes, /equipamentos, /regras. */
export const PLANTA = /^\/planta\/(barragem|piscinao)(?:\/(esquema|historico|medicoes|equipamentos|regras))?\/?$/;

/** Primeira tela do sistema. */
export const INICIO = "/planta/barragem";

/**
 * Endereços que existiam antes (favoritos, atalho instalado no celular, links em mensagens) e a tela
 * equivalente de hoje. null = o endereço não é dos antigos.
 */
export function enderecoAtual(location: string): string | null {
  if (location === "/" || location === "/tablet" || location === "/scada" || location === "/scada/") return INICIO;
  const scada = location.match(/^\/scada\/(barragem|piscinao)\/?$/);
  if (scada) return `/planta/${scada[1]}`;
  const cena = location.match(/^\/planta\/(barragem|piscinao)\/sinotico(?:\/(controle|historico|medicoes|equipamentos))?\/?$/);
  if (cena) return `/planta/${cena[1]}${!cena[2] ? "" : cena[2] === "controle" ? "/regras" : `/${cena[2]}`}`;
  return null;
}
