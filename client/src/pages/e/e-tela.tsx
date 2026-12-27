/**
 * Peças comuns às telas do front E: tema claro/escuro, tamanho da janela, a barra de cima e os avisos
 * de carregamento.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import DcView from "./DcView";
import { buildBarra, type Nav, type Secao, type SecaoMenu } from "./e-vals";
import { usePlants } from "./usePlantE";
import barraSrc from "./e-barra.dc.html?raw";
import celTopoSrc from "./e-cel-topo.dc.html?raw";
import "./e-tela.css";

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
  // Trocar de tela começa no topo (antes a tela nova abria na altura em que a anterior estava rolada).
  // Tocar na seção em que já se está volta ao topo dela.
  const go = useCallback((path: string) => {
    const mesma = path === window.location.pathname;
    if (!mesma) navigate(path);
    window.scrollTo({ top: 0, behavior: mesma ? "smooth" : "auto" });
  }, [navigate]);
  const nav = useMemo<Nav>(() => ({ escuro, setEscuro, go, plants }), [escuro, setEscuro, go, plants]);
  return { nav, janela };
}

/**
 * Cor de fundo da página inteira, igual à da tela. A barra do navegador no celular acompanha o topo escuro
 * (e-cel-topo.dc.html), para a tela começar numa faixa só; `comTopo` = false nas telas sem esse topo (entrada).
 */
export function useFundo(escuro: boolean, comTopo = true) {
  const { celular } = useJanela();
  useEffect(() => {
    const cor = escuro ? "#171617" : "#F3F2F2";
    const meta = document.querySelector('meta[name="theme-color"]');
    const antes = { fundo: document.body.style.background, meta: meta?.getAttribute("content") ?? null };
    document.body.style.background = cor;
    meta?.setAttribute("content", comTopo && celular && !escuro ? "#373435" : cor);
    return () => {
      document.body.style.background = antes.fundo;
      if (meta && antes.meta != null) meta.setAttribute("content", antes.meta);
    };
  }, [escuro, celular, comTopo]);
}

/** Altura do menu de baixo do celular, sem a barra de gestos do aparelho (ver e-tela.css). */
const RODAPE_ALT = 65;

/** Um desenho por seção do menu; seção nova sem desenho não compila. */
const ICONE: Record<SecaoMenu, ReactNode> = {
  agora: <path d="M3.5 11 12 4l8.5 7M5.5 9.5V20h13V9.5" />,
  historico: <path d="M3 20h18M6 20v-8M11 20V5M16 20v-11M20 20v-5" />,
  medicoes: <><path d="M4 17a8 8 0 1 1 16 0" /><path d="m12 17 4-6" /></>,
  equipamentos: <><rect x="4" y="4" width="16" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="16" height="6.5" rx="1.5" /><path d="M7.5 7.3h.01M7.5 16.8h.01" /></>,
  cameras: <><rect x="3" y="7" width="12" height="10" rx="2" /><path d="m15 11 6-3v8l-6-3" /></>,
  regras: <><path d="M4 7h8M18 7h2M4 17h2M12 17h8" /><circle cx="15" cy="7" r="2.5" /><circle cx="9" cy="17" r="2.5" /></>,
};

/**
 * Menu de baixo no celular: todas as seções da planta, sempre na tela. Substitui a faixa de seções da
 * barra de cima (que cortava as últimas) e o menu que ficava no fim da página da tela Agora.
 */
function Rodape({ itens, escuro }: { itens: Array<Record<string, unknown>>; escuro: boolean }) {
  // A página termina acima do menu.
  useEffect(() => {
    const antes = document.body.style.paddingBottom;
    document.body.style.paddingBottom = `calc(${RODAPE_ALT}px + env(safe-area-inset-bottom, 0px))`;
    return () => { document.body.style.paddingBottom = antes; };
  }, []);
  return (
    <nav aria-label="Seções" className={`e-rodape${escuro ? " dk" : ""}`}>
      {itens.map((m) => (
        <a key={String(m.id)} href={String(m.href)} onClick={(ev) => (m.go as (ev: Event) => void)(ev.nativeEvent)} aria-current={m.cur === "page" ? "page" : undefined} aria-label={m.aviso ? `${String(m.nome)}, com alarme ativo` : String(m.nome)}>
          <i aria-hidden="true" data-aviso={m.aviso ? "true" : undefined}><svg viewBox="0 0 24 24">{ICONE[m.id as SecaoMenu]}</svg></i>
          <span aria-hidden="true">{String(m.curto)}</span>
        </a>
      ))}
    </nav>
  );
}

/**
 * Barra de cima de todas as telas da planta e de Configurações. No monitor, uma faixa com logo, plantas,
 * seções e tema. No celular, o topo (logo, tema e as plantas em abas) e as seções no menu fixo de baixo;
 * `semTopo` deixa só o menu (vídeo da câmera, que começa no alto da tela).
 */
export function Barra({ slug, secao, nav, semTopo = false }: { slug: string; secao: Secao; nav: Nav; semTopo?: boolean }) {
  const { celular } = useJanela();
  const vals = useMemo(() => buildBarra(slug, secao, nav), [slug, secao, nav]);
  if (!celular) return <DcView source={barraSrc} vals={vals} />;
  return (
    <>
      {!semTopo && <DcView source={celTopoSrc} vals={vals} />}
      <Rodape itens={vals.menu as Array<Record<string, unknown>>} escuro={nav.escuro} />
    </>
  );
}

/** Enquanto a primeira leitura da planta não chega, no celular: a forma da tela, em cinza, no lugar de uma frase solta. */
export function Esqueleto({ escuro }: { escuro: boolean }) {
  return (
    <div className={`e-esq${escuro ? " dk" : ""}`} role="status" aria-label="Lendo a planta">
      <div className="ft" />
      <div className="l1" /><div className="l2" />
      <div className="an"><i /><i /><i /></div>
      <div className="bl" /><div className="bl" />
    </div>
  );
}

export function Aviso({ escuro, children, curto }: { escuro: boolean; children: string; curto?: boolean }) {
  return (
    <p style={{ margin: 0, minHeight: curto ? "40vh" : "100vh", padding: 24, boxSizing: "border-box", fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, background: escuro ? "#171617" : "#F3F2F2", color: escuro ? "#CFCCCD" : "#4A4748" }}>
      {children}
    </p>
  );
}
