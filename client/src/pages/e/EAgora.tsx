/**
 * Tela "Agora" de uma planta no front E: foto com marcadores (/planta/:slug) ou esquema unifilar
 * (/planta/:slug/esquema). No monitor a página é fluida; no celular usa o desenho de 390 px, escalado
 * pela largura da janela.
 *
 * Só leitura: mostra o que as rotas existentes informam (ver usePlantE.ts). Os botões de ligar e desligar
 * aparecem desabilitados; quem comanda hoje é o controlador da usina (Fase 2 pendente).
 */
import { useEffect, useMemo } from "react";
import DcView from "./DcView";
import { buildE, type Vista } from "./e-vals";
import { Aviso, useFundo, useNav } from "./e-tela";
import { usePlantE, type Slug } from "./usePlantE";
import fotoSrc from "./e-foto.dc.html?raw";
import esquemaSrc from "./e-esquema.dc.html?raw";
import celFotoSrc from "./e-cel-foto.dc.html?raw";
import celEsquemaSrc from "./e-cel-esquema.dc.html?raw";

/** Largura do desenho de celular e o máximo que ele cresce em telas intermediárias. */
const CEL_W = 390, CEL_MAX = 520;

export default function EAgora({ slug, vista }: { slug: Slug; vista: Vista }) {
  const { nav, janela } = useNav();
  const data = usePlantE(slug);
  useFundo(nav.escuro);

  const largura = Math.min(janela.w, CEL_MAX);
  const altMin = janela.celular ? `${Math.ceil(janela.h / (largura / CEL_W))}px` : "100vh";
  const vals = useMemo(() => (data ? buildE(data, vista, nav, altMin) : null), [data, vista, nav, altMin]);

  const nome = data?.name;
  useEffect(() => { document.title = nome ? `${nome}: ${vista === "esquema" ? "esquema" : "agora"} · BESS Gama Solar` : "BESS Gama Solar"; }, [nome, vista]);

  if (data === null) return <Aviso escuro={nav.escuro}>Planta não encontrada.</Aviso>;
  if (!vals) return <Aviso escuro={nav.escuro}>Lendo a planta…</Aviso>;
  if (janela.celular) {
    return (
      <div style={{ maxWidth: CEL_MAX, margin: "0 auto" }}>
        <DcView source={vista === "esquema" ? celEsquemaSrc : celFotoSrc} vals={vals} scaleWidth={CEL_W} />
      </div>
    );
  }
  return <DcView source={vista === "esquema" ? esquemaSrc : fotoSrc} vals={vals} />;
}
