/**
 * Folha de detalhes do celular: sobe do pé da tela ao tocar um marcador da foto, um anel ou uma carga da
 * tela Agora, e mostra o que foi lido daquele equipamento (cada inversor, cada bateria, a carga e sua regra).
 *
 * Só leitura: os valores vêm de buildE (`folhas`, em e-vals.ts) e acompanham as leituras com a folha aberta.
 * Ligar e Desligar aparecem desabilitados; quem comanda é o controlador da usina (Fase 2 pendente).
 * Fecha no X, tocando fora, arrastando para baixo ou com Esc.
 */
import { useEffect, useRef, type PointerEvent as PE } from "react";
import type { FolhaVals } from "./e-vals";

export default function EFolha({ folha, escuro, onFechar }: { folha: FolhaVals | null; escuro: boolean; onFechar: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const aberta = folha !== null;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (aberta && !d.open) {
      d.style.transform = "";
      if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
    } else if (!aberta && d.open) {
      if (typeof d.close === "function") d.close(); else d.removeAttribute("open");
    }
  }, [aberta]);

  // Com a folha aberta, a página de trás não rola.
  useEffect(() => {
    if (!aberta) return;
    const raiz = document.documentElement, antes = raiz.style.overflow;
    raiz.style.overflow = "hidden";
    return () => { raiz.style.overflow = antes; };
  }, [aberta]);

  // Arrastar o puxador para baixo fecha.
  const y0 = useRef<number | null>(null);
  const puxa = (ev: PE<HTMLDivElement>) => { y0.current = ev.clientY; ev.currentTarget.setPointerCapture(ev.pointerId); };
  const move = (ev: PE<HTMLDivElement>) => {
    if (y0.current == null || !ref.current) return;
    ref.current.style.transition = "none";
    ref.current.style.transform = `translateY(${Math.max(0, ev.clientY - y0.current)}px)`;
  };
  const solta = (ev: PE<HTMLDivElement>) => {
    if (y0.current == null || !ref.current) return;
    const dy = ev.clientY - y0.current;
    y0.current = null;
    ref.current.style.transition = "";
    if (dy > 90) onFechar(); else ref.current.style.transform = "";
  };

  return (
    <dialog ref={ref} className={`e-folha${escuro ? " dk" : ""}`} aria-labelledby="e-folha-t" onClose={onFechar} onClick={(ev) => { if (ev.target === ref.current) onFechar(); }}>
      {folha && (
        <div className="fo">
          <div className="px" onPointerDown={puxa} onPointerMove={move} onPointerUp={solta} onPointerCancel={solta}>
            <i aria-hidden="true" />
            <div className="tt">
              <div>
                <h2 id="e-folha-t">{folha.titulo}</h2>
                {folha.sub && <p>{folha.sub}</p>}
              </div>
              {folha.chip && <span className="ch" style={{ background: folha.chip.bg, color: folha.chip.cor }}>{folha.chip.txt}</span>}
              <button type="button" className="x" aria-label="Fechar" onClick={onFechar} onPointerDown={(ev) => ev.stopPropagation()}>
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
          </div>
          <div className="co">
            {(folha.anel || folha.linhas.length > 0) && (
              <div className="ri">
                {folha.anel && (
                  <div className="an" style={{ background: folha.anel.anel }}>
                    <div><b style={{ color: folha.anel.cor }}>{folha.anel.num}</b><span>{folha.anel.uni}</span></div>
                  </div>
                )}
                {folha.linhas.length > 0 && (
                  <dl>
                    {folha.linhas.map((l) => (
                      <div key={l.r}><dt>{l.amostra && <i aria-hidden="true" style={{ background: l.amostra }} />}{l.r}</dt><dd>{l.v}</dd></div>
                    ))}
                  </dl>
                )}
              </div>
            )}
            {folha.regua && (
              <div className="rg">
                <div className="b" aria-hidden="true">
                  <i style={{ width: folha.regua.larg }} />
                  {folha.regua.marcas.map((m) => <u key={m.l} style={{ left: m.l }} />)}
                </div>
                <p>{folha.regua.rot}</p>
              </div>
            )}
            {folha.unidades.length > 0 && (
              <ul className="un">
                {folha.unidades.map((u) => (
                  <li key={u.nome}>
                    <span className="n">{u.nome}{u.extra && <small>{u.extra}</small>}</span>
                    <b>{u.v}</b>
                    <span className="br" aria-hidden="true"><i style={{ width: u.larg, background: u.cor }} /></span>
                  </li>
                ))}
              </ul>
            )}
            {folha.textos.filter((t) => t !== "").map((t) => <p key={t} className="tx">{t}</p>)}
            {folha.botoes && (
              <>
                <div className="cm"><button type="button" disabled>Ligar</button><button type="button" disabled>Desligar</button></div>
                <p className="nt">{folha.cmdNota}</p>
              </>
            )}
            <nav aria-label="Ver mais">
              {folha.atalhos.map((a) => (
                <a key={a.href} href={a.href} onClick={(ev) => { onFechar(); a.go(ev.nativeEvent); }}>
                  {a.nome}<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7" /></svg>
                </a>
              ))}
            </nav>
          </div>
        </div>
      )}
    </dialog>
  );
}
