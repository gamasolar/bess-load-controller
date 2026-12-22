import { trpc } from "@/lib/trpc";
import { UNAUTHED_ERR_MSG } from '@shared/const';
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { LOGIN_PATH } from "./const";
import "./index.css";
import "./scada-theme.css";

const queryClient = new QueryClient();

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;

  const isUnauthorized = error.message === UNAUTHED_ERR_MSG;

  if (!isUnauthorized) return;
  // Avoid redirect loops when we are already on the login page.
  if (window.location.pathname === LOGIN_PATH) return;

  window.location.href = LOGIN_PATH;
};

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Mutation Error]", error);
  }
});

/** Recarrega uma vez por 30 s (evita laço se o Access devolver outro redirecionamento). */
function recarregarParaOAccess() {
  const chave = "bess_recarga_access";
  const ultima = Number(sessionStorage.getItem(chave) ?? 0);
  if (Date.now() - ultima < 30_000) return;
  sessionStorage.setItem(chave, String(Date.now()));
  window.location.reload();
}

// Versões antigas do app guardavam respostas de /api/ no cache "api-cache" e
// mostravam dado velho quando a rede falhava. Apaga de vez nos aparelhos.
if ("caches" in globalThis) {
  caches.delete("api-cache").catch(() => undefined);
}

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      async fetch(input, init) {
        // `redirect: "manual"`: se o Cloudflare Access redirecionar para o login
        // dele (sessão de 1 semana vencida), a resposta vem como "opaqueredirect"
        // em vez de um erro de CORS mudo. Aí recarregamos a página inteira: a
        // navegação segue o redirecionamento e cai na tela do PIN (22/12).
        const res = await globalThis.fetch(input, {
          ...(init ?? {}),
          credentials: "include",
          redirect: "manual",
        });
        if (res.type === "opaqueredirect" || res.status === 0) {
          recarregarParaOAccess();
        }
        return res;
      },
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>
);
