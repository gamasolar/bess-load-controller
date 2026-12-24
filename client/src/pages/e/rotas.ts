/**
 * Endereços do front E e a tradução dos endereços dos fronts anteriores. Função pura, testada em
 * rotas.test.ts.
 */

/**
 * Telas da planta: /planta/<planta> (agora, foto), /esquema, /historico, /medicoes, /equipamentos, /regras,
 * /cameras e /cameras/<id>. Use lerPlanta() em vez dos grupos.
 */
export const PLANTA = /^\/planta\/(barragem|piscinao)(?:\/(esquema|historico|medicoes|equipamentos|regras)|\/(cameras)(?:\/(\d+))?)?\/?$/;

export type Parte = "esquema" | "historico" | "medicoes" | "equipamentos" | "regras" | "cameras";

/** Planta, parte da tela e número da câmera de um endereço; null = não é tela da planta. */
export function lerPlanta(location: string): { slug: "barragem" | "piscinao"; parte: Parte | undefined; camera: string | undefined } | null {
  const m = location.match(PLANTA);
  if (!m) return null;
  return { slug: m[1] as "barragem" | "piscinao", parte: (m[2] ?? m[3]) as Parte | undefined, camera: m[4] };
}

/** Primeira tela do sistema. */
export const INICIO = "/planta/barragem";

/**
 * Endereços que existiam antes (favoritos, atalho instalado no celular, links em mensagens) e a tela
 * equivalente de hoje. null = o endereço não é dos antigos.
 */
export function enderecoAtual(location: string): string | null {
  if (location === "/" || location === "/tablet" || location === "/scada" || location === "/scada/") return INICIO;
  // Câmeras saíram do menu lateral e entraram na planta. /cameras/<id> é resolvido em App.tsx (CameraAntiga),
  // porque só a câmera sabe de que planta é.
  if (location === "/cameras" || location === "/cameras/") return `${INICIO}/cameras`;
  const scada = location.match(/^\/scada\/(barragem|piscinao)\/?$/);
  if (scada) return `/planta/${scada[1]}`;
  const cena = location.match(/^\/planta\/(barragem|piscinao)\/sinotico(?:\/(controle|historico|medicoes|equipamentos))?\/?$/);
  if (cena) return `/planta/${cena[1]}${!cena[2] ? "" : cena[2] === "controle" ? "/regras" : `/${cena[2]}`}`;
  return null;
}
