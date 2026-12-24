/**
 * Peças comuns às telas do front E: tema claro/escuro, tamanho da janela, a barra de cima e os avisos
 * de carregamento.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import DcView from "./DcView";
import { buildBarra, type Nav, type Secao } from "./e-vals";
import { usePlants } from "./usePlantE";
import barraSrc from "./e-barra.dc.html?raw";

/** Abaixo desta largura a tela usa o desenho de celular. */
export const CELULAR_MAX = 759;
const TEMA_KEY = "bess-tema";
const TEMA_EVT = "bess-tema";

export function useJanela(): { w: number; h: number; celular: boolean } {
  const [d, setD] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setD({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return { ...d, celular: d.w <= CELULAR_MAX };
}

function temaSalvo(): boolean | null {
  try {
    const v = window.localStorage.getItem(TEMA_KEY);
    return v === "escuro" ? true : v === "claro" ? false : null;
  } catch {
    return null;
  }
}
/** Escolha em uso nesta aba (vale mesmo se o navegador não deixar gravar). */
let escolha: boolean | null | undefined;

/**
 * Tema da tela. Sem escolha salva: escuro no monitor (sala de operação) e claro no celular (sol).
 * A escolha fica no navegador e vale para todas as telas do front.
 */
export function useTema(celular: boolean): [boolean, (escuro: boolean) => void] {
  if (escolha === undefined) escolha = temaSalvo();
  const [salvo, setSalvo] = useState<boolean | null>(escolha);
  useEffect(() => {
    const local = () => setSalvo(escolha ?? null);
    const outraAba = () => { escolha = temaSalvo(); setSalvo(escolha); };
    window.addEventListener(TEMA_EVT, local);
    window.addEventListener("storage", outraAba);
    return () => { window.removeEventListener(TEMA_EVT, local); window.removeEventListener("storage", outraAba); };
  }, []);
  const set = useCallback((escuro: boolean) => {
    escolha = escuro;
    try { window.localStorage.setItem(TEMA_KEY, escuro ? "escuro" : "claro"); } catch { /* sem armazenamento: vale só nesta aba */ }
    window.dispatchEvent(new Event(TEMA_EVT));
  }, []);
  return [salvo ?? !celular, set];
}

/** Tema, navegação e plantas no formato que e-vals.ts usa para montar a barra. */
export function useNav(): { nav: Nav; janela: ReturnType<typeof useJanela> } {
  const [, navigate] = useLocation();
  const janela = useJanela();
  const [escuro, setEscuro] = useTema(janela.celular);
  const plants = usePlants();
  const nav = useMemo<Nav>(() => ({ escuro, setEscuro, go: (path) => navigate(path), plants }), [escuro, setEscuro, navigate, plants]);
  return { nav, janela };
}

/** Cor de fundo da página inteira (e da barra do navegador no celular), igual à da tela. */
export function useFundo(escuro: boolean) {
  useEffect(() => {
    const cor = escuro ? "#171617" : "#F3F2F2";
    const meta = document.querySelector('meta[name="theme-color"]');
    const antes = { fundo: document.body.style.background, meta: meta?.getAttribute("content") ?? null };
    document.body.style.background = cor;
    meta?.setAttribute("content", cor);
    return () => {
      document.body.style.background = antes.fundo;
      if (meta && antes.meta != null) meta.setAttribute("content", antes.meta);
    };
  }, [escuro]);
}

/** Barra de cima das telas de Histórico, Medições, Equipamentos e Regras (a mesma das telas Agora). */
export function Barra({ slug, secao, nav }: { slug: string; secao: Secao; nav: Nav }) {
  const vals = useMemo(() => buildBarra(slug, secao, nav), [slug, secao, nav]);
  return <DcView source={barraSrc} vals={vals} />;
}

export function Aviso({ escuro, children }: { escuro: boolean; children: string }) {
  return (
    <p style={{ margin: 0, minHeight: "100vh", padding: 24, boxSizing: "border-box", fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, background: escuro ? "#171617" : "#F3F2F2", color: escuro ? "#CFCCCD" : "#4A4748" }}>
      {children}
    </p>
  );
}
