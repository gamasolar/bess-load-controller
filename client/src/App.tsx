import { useEffect } from "react";
import { Redirect, useLocation } from "wouter";
import { Toaster } from "@/components/ui/sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import Login from "@/pages/Login";
import Settings from "@/pages/Settings";
import AcceptInvitation from "@/pages/AcceptInvitation";
import EAgora from "@/pages/e/EAgora";
import EAbas, { type Aba } from "@/pages/e/EAbas";
import ECameras, { CameraAntiga } from "@/pages/e/ECameras";
import { enderecoAtual, INICIO, lerPlanta, type Parte } from "@/pages/e/rotas";
import { useJanela, useTema } from "@/pages/e/e-tela";
import type { Slug } from "@/pages/e/usePlantE";

function TelaPlanta({ slug, parte, camera }: { slug: Slug; parte: Parte | undefined; camera: string | undefined }) {
  const { loading, user } = useAuth({ redirectOnUnauthenticated: true });
  if (loading || !user) return null;
  if (!parte) return <EAgora slug={slug} vista="foto" />;
  if (parte === "esquema") return <EAgora slug={slug} vista="esquema" />;
  if (parte === "cameras") return <ECameras slug={slug} camera={camera} />;
  return <EAbas slug={slug} aba={parte as Aba} />;
}

function Antiga({ id }: { id: string }) {
  const { loading, user } = useAuth({ redirectOnUnauthenticated: true });
  const [, navigate] = useLocation();
  if (loading || !user) return null;
  return <CameraAntiga id={id} go={navigate} />;
}

/**
 * Tema do sistema inteiro: o mesmo das telas da planta (claro/escuro, escolhido na barra e guardado no
 * navegador). Os componentes de formulário (components/ui) seguem a classe .dark no <html>.
 */
function useTemaGlobal(): boolean {
  const { celular } = useJanela();
  const [escuro] = useTema(celular);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", escuro);
    document.documentElement.style.colorScheme = escuro ? "dark" : "light";
  }, [escuro]);
  return escuro;
}

function Tela({ location }: { location: string }) {
  if (location === "/login") return <Login />;
  if (location.startsWith("/convite/")) return <AcceptInvitation />;
  const novo = enderecoAtual(location);
  if (novo) return <Redirect to={novo} replace />;
  const planta = lerPlanta(location);
  if (planta) return <TelaPlanta slug={planta.slug} parte={planta.parte} camera={planta.camera} />;
  const antiga = location.match(/^\/cameras\/(\d+)\/?$/);
  if (antiga) return <Antiga id={antiga[1]} />;
  if (location === "/configuracoes" || location === "/configuracoes/") return <Settings />;
  // Endereço desconhecido: a primeira tela do sistema.
  return <Redirect to={INICIO} replace />;
}

export default function App() {
  const [location] = useLocation();
  const escuro = useTemaGlobal();
  return (
    <>
      <Tela location={location} />
      <Toaster theme={escuro ? "dark" : "light"} />
    </>
  );
}
