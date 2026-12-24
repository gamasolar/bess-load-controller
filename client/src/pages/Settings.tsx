/**
 * Configurações do sistema (/configuracoes), no front E: mesma barra, cores e tema das telas da planta.
 * Só administradores. As abas usam os componentes de components/settings, com as cores do tema
 * (index.css), sem cor fixa.
 */
import { useEffect, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { UsersTab } from "@/components/settings/UsersTab";
import { SystemTab } from "@/components/settings/SystemTab";
import { WhatsappTab } from "@/components/settings/WhatsappTab";
import { SitesTab } from "@/components/settings/SitesTab";
import { AutomacaoTab } from "@/components/settings/AutomacaoTab";
import { Barra, useFundo, useNav } from "@/pages/e/e-tela";
import "@/pages/e/e-abas.css";

const ABAS = [
  ["users", "Usuários"], ["sites", "Plantas"], ["automacao", "Automação"], ["system", "Sistema"], ["whatsapp", "WhatsApp"],
] as const;
type TabId = (typeof ABAS)[number][0];

export default function Settings() {
  const { isAdmin, loading, user } = useAuth({ redirectOnUnauthenticated: true });
  const { nav } = useNav();
  useFundo(nav.escuro);
  const q = new URLSearchParams(window.location.search);
  const planta = q.get("planta") === "piscinao" ? "piscinao" : "barragem";
  // ?aba=automacao abre direto na aba.
  const [tab, setTab] = useState<TabId>(() => (ABAS.some(([id]) => id === q.get("aba")) ? (q.get("aba") as TabId) : "users"));
  useEffect(() => { document.title = "Configurações · BESS Gama Solar"; }, []);
  const tema = `cx${nav.escuro ? " dk" : ""}`;

  return (
    <div className={tema}>
      <Barra slug={planta} secao="config" nav={nav} />
      <main className="cx-main">
        <header className="cx-title">
          <p className="d">Sistema{user ? ` · ${user.name || user.email}` : ""}</p>
          <h1 className="d">Configurações</h1>
        </header>
        {loading || !user ? (
          <p className="cx-note" role="status">Carregando…</p>
        ) : !isAdmin ? (
          <p className="cx-note" data-tone="crit" role="alert">Só administradores abrem as configurações. Peça acesso à Gama Solar.</p>
        ) : (
          <>
            <nav className="cx-seg" aria-label="Seções das configurações" style={{ alignSelf: "start", flexWrap: "wrap", width: "fit-content", maxWidth: "100%" }}>
              {ABAS.map(([id, nome]) => (
                <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{nome}</button>
              ))}
            </nav>
            <section className="cx-card cx-config" aria-label={ABAS.find(([id]) => id === tab)?.[1]}>
              {tab === "users" && <UsersTab />}
              {tab === "sites" && <SitesTab />}
              {tab === "automacao" && <AutomacaoTab />}
              {tab === "system" && <SystemTab />}
              {tab === "whatsapp" && <WhatsappTab />}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
