/**
 * Desenha um artboard do canvas de design (formato .dc.html) dentro do sistema, sem reescrever a marcação.
 *
 * O arquivo é lido como modelo (ver dc-fill.ts) e os valores vêm de e-vals.ts. Fica dentro de um Shadow DOM
 * para o CSS do canvas não vazar para o resto do app (nem o do app entrar). A cada leitura nova só os
 * atributos e textos que mudaram são trocados no DOM, para as animações das linhas de energia não
 * reiniciarem a cada 10 s.
 *
 * O modelo ocupa a largura disponível e rola com a página, no monitor e no celular. (Até 24/12/2026 o
 * desenho de celular era um quadro de 390 px escalado pela largura da janela: em aparelho mais estreito
 * as letras encolhiam junto.)
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { fill, morph } from "./dc-fill";

const fontsLoaded = new Set<string>();

export interface DcViewProps {
  /** Conteúdo do .dc.html (de <helmet> até antes de </x-dc>). */
  source: string;
  vals: Record<string, unknown>;
}

export default function DcView({ source, vals }: DcViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const parsed = useMemo(() => {
    const helmet = source.match(/<helmet>([\s\S]*?)<\/helmet>/)?.[1] ?? "";
    const css = Array.from(helmet.matchAll(/<style>([\s\S]*?)<\/style>/g)).map((m) => m[1]).join("\n");
    const fonts = Array.from(helmet.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)).map((m) => m[1]);
    const body = source.replace(/<helmet>[\s\S]*?<\/helmet>/, "").replace(/^[\s\S]*?<x-dc>/, "");
    const tpl = document.createElement("template");
    tpl.innerHTML = body;
    return { css, fonts, tpl };
  }, [source]);

  // Fontes do canvas: no documento (o @font-face não vale dentro do Shadow DOM).
  useEffect(() => {
    for (const href of parsed.fonts) {
      if (fontsLoaded.has(href)) continue;
      fontsLoaded.add(href);
      const l = document.createElement("link");
      l.rel = "stylesheet"; l.href = href;
      document.head.appendChild(l);
    }
  }, [parsed]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.replaceChildren();
    const style = document.createElement("style");
    style.textContent = `:host{display:block}\n${parsed.css}`;
    const stage = document.createElement("div");
    stage.className = "dc-stage";
    shadow.append(style, stage);
    stageRef.current = stage;
  }, [parsed]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const next = parsed.tpl.content.cloneNode(true) as DocumentFragment;
    Array.from(next.childNodes).forEach((ch) => fill(ch, [vals]));
    morph(stage, next);
  }, [parsed, vals]);

  return <div ref={hostRef} style={{ position: "relative", overflow: "hidden" }} />;
}
