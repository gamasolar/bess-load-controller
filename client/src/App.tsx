import { Route, Switch, useLocation } from "wouter";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/contexts/ThemeContext";
import DashboardLayout from "@/components/DashboardLayout";
import Home from "@/pages/Home";
import Login from "@/pages/Login";
import Settings from "@/pages/Settings";
import AcceptInvitation from "@/pages/AcceptInvitation";
import Tablet from "@/pages/Tablet";
import Plant from "@/pages/Plant";
import Scada from "@/pages/Scada";
import Cena from "@/pages/cena/Cena";
import CenaAbas from "@/pages/cena/CenaAbas";
import Cameras from "@/pages/Cameras";
import CameraView from "@/pages/CameraView";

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

  // Controle, histórico e medições no mesmo visual da Cena única.
  if (/^\/planta\/[^/]+\/sinotico\/(controle|historico|medicoes|equipamentos)\/?$/.test(location)) {
    return (
      <ThemeProvider defaultTheme="dark">
        <CenaAbas />
        <Toaster />
      </ThemeProvider>
    );
  }
  // Cena única da planta (novo front, fiel ao canvas de design), fora do layout com menu.
  if (/^\/planta\/[^/]+\/sinotico\/?$/.test(location)) {
    return (
      <ThemeProvider defaultTheme="dark">
        <Cena />
        <Toaster />
      </ThemeProvider>
    );
  }

  // Supervisão em tela cheia (prévia do novo front), fora do layout com menu.
  if (location.startsWith("/scada")) {
    return (
      <ThemeProvider defaultTheme="dark">
        <Scada />
        <Toaster />
      </ThemeProvider>
    );
  }

  if (location === "/tablet") {
    return (
      <ThemeProvider defaultTheme="dark">
        <Tablet />
        <Toaster />
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider defaultTheme="dark">
      <DashboardLayout>
        <Switch>
          <Route path="/" component={Home} />
          <Route path="/configuracoes" component={Settings} />
          <Route path="/planta/:slug" component={Plant} />
          <Route path="/cameras" component={Cameras} />
          <Route path="/cameras/:id" component={CameraView} />
          <Route path="/convite/:token" component={AcceptInvitation} />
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
