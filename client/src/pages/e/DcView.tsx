/**
 * Desenha um artboard do canvas de design (formato .dc.html) dentro do sistema, sem reescrever a marcação.
 *
 * O arquivo é lido como modelo (ver dc-fill.ts) e os valores vêm de e-vals.ts. Fica dentro de um Shadow DOM
 * para o CSS do canvas não vazar para o resto do app (nem o do app entrar). A cada leitura nova só os
 * atributos e textos que mudaram são trocados no DOM, para as animações das linhas de energia não
 * reiniciarem a cada 10 s.
 *
 * Dois modos: página fluida (monitor), que ocupa a largura e rola normalmente; e artboard de largura fixa
 * (celular, scaleWidth), que é escalado pela largura da janela e cresce na altura conforme o conteúdo.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { fill, morph } from "./dc-fill";

const fontsLoaded = new Set<string>();

export interface DcViewProps {
  /** Conteúdo do .dc.html (de <helmet> até antes de </x-dc>). */
  source: string;
  vals: Record<string, unknown>;
  /** Largura do artboard de celular (ex.: 390). Ausente: página fluida, sem escala. */
  scaleWidth?: number;
}

export default function DcView({ source, vals, scaleWidth }: DcViewProps) {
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
    style.textContent = `:host{display:block}\n.dc-stage{transform-origin:0 0}\n${parsed.css}`;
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

  // Artboard de celular: escala pela largura do espaço disponível; a altura acompanha o conteúdo.
  useLayoutEffect(() => {
    const host = hostRef.current, stage = stageRef.current;
    if (!host || !stage) return;
    if (!scaleWidth) {
      stage.style.width = ""; stage.style.transform = ""; host.style.height = "";
      return;
    }
    const apply = () => {
      const s = host.clientWidth / scaleWidth;
      const t = `scale(${s})`, h = `${Math.ceil(stage.offsetHeight * s)}px`;
      stage.style.width = `${scaleWidth}px`;
      if (stage.style.transform !== t) stage.style.transform = t;
      if (host.style.height !== h) host.style.height = h;
    };
    apply();
    // Fora do ciclo do observador: mexer na altura dentro dele faz o navegador acusar laço de medida.
    let raf = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(apply); });
    ro.observe(stage);
    ro.observe(host);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [parsed, scaleWidth]);

  return <div ref={hostRef} style={{ position: "relative", overflow: "hidden" }} />;
}
