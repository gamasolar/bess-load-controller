/**
 * Tela "Agora" de uma planta no front E: foto com marcadores (/planta/:slug) ou esquema unifilar
 * (/planta/:slug/esquema). No monitor, uma página só. No celular, o topo e o menu de baixo comuns a todas
 * as telas (Barra, em e-tela.tsx) e o desenho de celular na largura do aparelho, com as letras no tamanho
 * desenhado (sem encolher em aparelho estreito). No celular, tocar num marcador da foto, num anel ou numa
 * carga abre a folha de detalhes daquele equipamento (EFolha.tsx).
 *
 * Só leitura: mostra o que as rotas existentes informam (ver usePlantE.ts). Os botões de ligar e desligar
 * aparecem desabilitados; quem comanda hoje é o controlador da usina (Fase 2 pendente).
 */
import { useEffect, useMemo, useState } from "react";
import DcView from "./DcView";
import EFolha from "./EFolha";
import { buildE, type FolhaK, type FolhaVals, type Nav, type Vista } from "./e-vals";
import { Aviso, Barra, Esqueleto, useFundo, useNav } from "./e-tela";
import { usePlantE, type Slug } from "./usePlantE";
import fotoSrc from "./e-foto.dc.html?raw";
import esquemaSrc from "./e-esquema.dc.html?raw";
import celFotoSrc from "./e-cel-foto.dc.html?raw";
import celEsquemaSrc from "./e-cel-esquema.dc.html?raw";

export default function EAgora({ slug, vista }: { slug: Slug; vista: Vista }) {
  const { nav, janela } = useNav();
  const data = usePlantE(slug);
  useFundo(nav.escuro);

  // Celular: a folha de detalhes aberta (qual equipamento), fechada ao trocar de planta ou de vista.
  const [aberta, setAberta] = useState<FolhaK | null>(null);
  useEffect(() => { setAberta(null); }, [slug, vista]);
  const navTela = useMemo<Nav>(() => (janela.celular ? { ...nav, abrir: setAberta } : nav), [nav, janela.celular]);

  const vals = useMemo(() => (data ? buildE(data, vista, navTela) : null), [data, vista, navTela]);

  const nome = data?.name;
  useEffect(() => { document.title = nome ? `${nome}: ${vista === "esquema" ? "esquema" : "agora"} · BESS Gama Solar` : "BESS Gama Solar"; }, [nome, vista]);

  if (janela.celular) {
    // O topo e o menu de baixo aparecem já durante a leitura: trocar de planta não some com a navegação.
    return (
      <>
        <Barra slug={slug} secao="agora" nav={nav} />
        {data === null ? <Aviso escuro={nav.escuro} curto>Planta não encontrada.</Aviso>
          : !vals ? <Esqueleto escuro={nav.escuro} />
          : <DcView source={vista === "esquema" ? celEsquemaSrc : celFotoSrc} vals={vals} />}
        <EFolha folha={aberta && vals ? (vals.folhas as Record<FolhaK, FolhaVals>)[aberta] : null} escuro={nav.escuro} onFechar={() => setAberta(null)} />
      </>
    );
  }
  if (data === null) return <Aviso escuro={nav.escuro}>Planta não encontrada.</Aviso>;
  if (!vals) return <Aviso escuro={nav.escuro}>Lendo a planta…</Aviso>;
  return <DcView source={vista === "esquema" ? esquemaSrc : fotoSrc} vals={vals} />;
}
