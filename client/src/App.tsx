import { Redirect, Route, Switch, useLocation } from "wouter";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { useAuth } from "@/_core/hooks/useAuth";
import DashboardLayout from "@/components/DashboardLayout";
import Login from "@/pages/Login";
import Settings from "@/pages/Settings";
import AcceptInvitation from "@/pages/AcceptInvitation";
import Cameras from "@/pages/Cameras";
import CameraView from "@/pages/CameraView";
import EAgora from "@/pages/e/EAgora";
import EAbas, { type Aba } from "@/pages/e/EAbas";
import { enderecoAtual, PLANTA } from "@/pages/e/rotas";
import type { Slug } from "@/pages/e/usePlantE";

function TelaPlanta({ slug, parte }: { slug: Slug; parte: string | undefined }) {
  const { loading, user } = useAuth({ redirectOnUnauthenticated: true });
  if (loading || !user) return null;
  if (!parte) return <EAgora slug={slug} vista="foto" />;
  if (parte === "esquema") return <EAgora slug={slug} vista="esquema" />;
  return <EAbas slug={slug} aba={parte as Aba} />;
}

export default function App() {
  const [location] = useLocation();

  if (location === "/login") {
    return (
      <ThemeProvider defaultTheme="dark">
        <Login />
        <Toaster />
      </ThemeProvider>
    );
  }

  if (location.startsWith("/convite/")) {
    return (
      <ThemeProvider defaultTheme="dark">
        <AcceptInvitation />
        <Toaster />
      </ThemeProvider>
    );
  }

  const novo = enderecoAtual(location);
  if (novo) return <Redirect to={novo} replace />;

  // Telas da planta: fora do layout com menu lateral (têm a própria barra).
  const planta = location.match(PLANTA);
  if (planta) {
    return (
      <ThemeProvider defaultTheme="dark">
        <TelaPlanta slug={planta[1] as Slug} parte={planta[2]} />
        <Toaster />
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider defaultTheme="dark">
      <DashboardLayout>
        <Switch>
          <Route path="/configuracoes" component={Settings} />
          <Route path="/cameras" component={Cameras} />
          <Route path="/cameras/:id" component={CameraView} />
          <Route>
            <div className="flex items-center justify-center h-full">
              <p className="text-muted-foreground">Página não encontrada</p>
            </div>
          </Route>
        </Switch>
      </DashboardLayout>
      <Toaster />
    </ThemeProvider>
  );
}
