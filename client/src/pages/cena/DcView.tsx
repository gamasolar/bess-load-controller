/**
 * Desenha um artboard do canvas de design (formato .dc.html) dentro do sistema, sem reescrever a marcação.
 *
 * O arquivo do canvas é usado como está (só os endereços de imagem e alguns textos ligados a dados foram
 * trocados, ver cena.dc.html). Aqui ele é lido como modelo: {{campo}} vira valor, <sc-for> repete,
 * <sc-if> mostra ou esconde, onClick="{{fn}}" vira evento. Os valores vêm de buildCena (cena-vals.ts).
 *
 * Fica dentro de um Shadow DOM para o CSS do canvas não vazar para o resto do app (nem o do app entrar).
 * A cada leitura nova só os atributos e textos que mudaram são trocados no DOM, para as animações das
 * linhas de energia não reiniciarem a cada 10 s.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type Scope = Array<Record<string, unknown>>;
type Handlers = Record<string, (ev: Event) => void>;
interface DcEl extends Element { __dcOn?: Handlers; __dcBound?: Set<string> }

const HOLE = /\{\{\s*([^}]+?)\s*\}\}/g;

function lookup(expr: string, scope: Scope): unknown {
  const e = expr.trim();
  if (e === "true") return true;
  if (e === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(e)) return Number(e);
  const parts = e.split(".");
  let v: unknown;
  for (const s of scope) if (s && Object.prototype.hasOwnProperty.call(s, parts[0])) { v = s[parts[0]]; break; }
  for (let i = 1; i < parts.length && v != null; i++) v = (v as Record<string, unknown>)[parts[i]];
  return v;
}
function subst(str: string, scope: Scope): unknown {
  const whole = str.match(/^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/);
  if (whole) return lookup(whole[1], scope);
  return str.replace(HOLE, (_, e: string) => { const v = lookup(e, scope); return v == null ? "" : String(v); });
}

function bind(el: DcEl, type: string) {
  el.__dcBound ??= new Set();
  if (el.__dcBound.has(type)) return;
  el.__dcBound.add(type);
  el.addEventListener(type, (ev) => el.__dcOn?.[type]?.(ev));
}

/** Preenche um nó do modelo (já clonado) com os valores. */
function fill(node: Node, scope: Scope): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node.nodeValue ?? "";
    if (t.includes("{{")) { const v = subst(t, scope); node.nodeValue = v == null ? "" : String(v); }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as DcEl;
  const tag = el.tagName.toLowerCase();
  if (tag === "sc-for") {
    const list = (subst(el.getAttribute("list") ?? "", scope) as unknown[]) ?? [];
    const as = el.getAttribute("as") ?? "item";
    const frag = document.createDocumentFragment();
    list.forEach((item, i) => {
      const copy = el.cloneNode(true) as Element;
      const sc: Scope = [{ [as]: item, $index: i }, ...scope];
      Array.from(copy.childNodes).forEach((ch) => fill(ch, sc));
      while (copy.firstChild) frag.appendChild(copy.firstChild);
    });
    el.replaceWith(frag);
    return;
  }
  if (tag === "sc-if") {
    if (!subst(el.getAttribute("value") ?? "", scope)) { el.remove(); return; }
    Array.from(el.childNodes).forEach((ch) => fill(ch, scope));
    const frag = document.createDocumentFragment();
    while (el.firstChild) frag.appendChild(el.firstChild);
    el.replaceWith(frag);
    return;
  }
  for (const a of Array.from(el.attributes)) {
    const isEvent = /^on/i.test(a.name);
    if (a.name.startsWith("hint-")) { el.removeAttribute(a.name); continue; }
    if (!a.value.includes("{{")) { if (isEvent) el.removeAttribute(a.name); continue; }
    const v = subst(a.value, scope);
    if (isEvent) {
      el.removeAttribute(a.name);
      if (typeof v === "function") { const type = a.name.slice(2).toLowerCase(); (el.__dcOn ??= {})[type] = v as (ev: Event) => void; }
      continue;
    }
    if (!a.name.startsWith("aria-") && (v === false || v == null)) el.removeAttribute(a.name);
    else el.setAttribute(a.name, v === true && !a.name.startsWith("aria-") ? "" : String(v));
  }
  Array.from(el.childNodes).forEach((ch) => fill(ch, scope));
}

/** Leva `to` para dentro de `from` mexendo só no que mudou. */
function morph(from: Node, to: Node): void {
  const a = Array.from(from.childNodes), b = Array.from(to.childNodes);
  for (let i = 0; i < b.length; i++) {
    const cur = a[i], next = b[i];
    if (!cur) { adopt(next); from.appendChild(next); continue; }
    if (cur.nodeType !== next.nodeType || (cur.nodeType === Node.ELEMENT_NODE && (cur as Element).tagName !== (next as Element).tagName)) {
      adopt(next); from.replaceChild(next, cur); continue;
    }
    if (cur.nodeType === Node.TEXT_NODE || cur.nodeType === Node.COMMENT_NODE) {
      if (cur.nodeValue !== next.nodeValue) cur.nodeValue = next.nodeValue;
      continue;
    }
    const ce = cur as DcEl, ne = next as DcEl;
    for (const at of Array.from(ce.attributes)) if (!ne.hasAttribute(at.name)) ce.removeAttribute(at.name);
    for (const at of Array.from(ne.attributes)) if (ce.getAttribute(at.name) !== at.value) ce.setAttribute(at.name, at.value);
    ce.__dcOn = ne.__dcOn;
    if (ce.__dcOn) Object.keys(ce.__dcOn).forEach((t) => bind(ce, t));
    morph(ce, ne);
  }
  for (let i = a.length - 1; i >= b.length; i--) from.removeChild(a[i]);
}
/** Liga os eventos de um nó que entra novo no DOM (e dos filhos). */
function adopt(n: Node) {
  if (n.nodeType !== Node.ELEMENT_NODE) return;
  const el = n as DcEl;
  if (el.__dcOn) Object.keys(el.__dcOn).forEach((t) => bind(el, t));
  el.querySelectorAll("*").forEach((c) => { const d = c as DcEl; if (d.__dcOn) Object.keys(d.__dcOn).forEach((t) => bind(d, t)); });
}

const fontsLoaded = new Set<string>();

export interface DcViewProps {
  /** Conteúdo do .dc.html (de <helmet> até antes de </x-dc>). */
  source: string;
  vals: Record<string, unknown>;
  /** Tamanho do artboard no canvas. */
  width: number;
  height: number;
  /** "width": ocupa a largura e a página rola; "contain": cabe inteiro na janela. */
  fit: "width" | "contain";
}

export default function DcView({ source, vals, width, height, fit }: DcViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);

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
    style.textContent = `:host{display:block}\n.dc-stage{position:absolute;left:0;top:0;transform-origin:0 0}\n${parsed.css}`;
    const stage = document.createElement("div");
    stage.className = "dc-stage";
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    shadow.append(style, stage);
    rootRef.current = stage;
  }, [parsed, width, height]);

  useLayoutEffect(() => {
    const stage = rootRef.current;
    if (!stage) return;
    const next = parsed.tpl.content.cloneNode(true) as DocumentFragment;
    Array.from(next.childNodes).forEach((ch) => fill(ch, [vals]));
    morph(stage, next);
  }, [parsed, vals]);

  useLayoutEffect(() => {
    const measure = () => {
      const w = window.innerWidth, h = window.innerHeight;
      setScale(fit === "width" ? w / width : Math.min(w / width, h / height));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [fit, width, height]);

  useLayoutEffect(() => {
    if (rootRef.current) rootRef.current.style.transform = `scale(${scale})`;
  }, [scale, parsed]);

  return (
    <div style={{ display: "flex", justifyContent: "center", alignItems: fit === "contain" ? "center" : "flex-start", minHeight: "100vh", background: "#100E13" }}>
      <div ref={hostRef} style={{ position: "relative", width: width * scale, height: height * scale, overflow: "hidden" }} />
    </div>
  );
}
