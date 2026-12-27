/**
 * Moldura das telas de entrada (login e convite) no front E: fundo e cores do tema, faixa da marca igual
 * à barra das telas da planta e um cartão no meio.
 */
import type { ReactNode } from "react";
import { useEffect } from "react";
import { useFundo, useJanela, useTema } from "./e-tela";
import "./e-abas.css";

export default function Entrada({ titulo, sub, children }: { titulo: string; sub?: ReactNode; children: ReactNode }) {
  const { celular } = useJanela();
  const [escuro] = useTema(celular);
  useFundo(escuro, false);
  useEffect(() => { document.title = `${titulo} · BESS Gama Solar`; }, [titulo]);
  return (
    <div className={`cx${escuro ? " dk" : ""} cx-entrada`}>
      <main>
        <div className="cx-entrada-marca"><img src="/e/logo-bess-escuro.svg" alt="Gama Solar BESS" /></div>
        <section className="cx-card">
          <header style={{ flexDirection: "column", gap: 4 }}>
            <h1 className="d" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 600 }}>{titulo}</h1>
            {sub && <p className="cx-sub" style={{ fontSize: 14 }}>{sub}</p>}
          </header>
          {children}
        </section>
      </main>
    </div>
  );
}
