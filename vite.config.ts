import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "logo.png", "logo-full.png"],
      manifest: {
        name: "BESS Load Controller — Gama Solar",
        short_name: "BESS Gama",
        description: "Monitoramento e controle das microrredes BESS Gama Solar",
        start_url: "/",
        scope: "/",
        // `display: "fullscreen"` esconde URL bar do Chrome, barra de status do
        // Android e a barra de navegação. `display_override` declara cadeia de
        // fallback pra navegadores que não suportam fullscreen (cai pra
        // standalone ou minimal-ui).
        display: "fullscreen",
        display_override: ["fullscreen", "standalone", "minimal-ui"],
        // Qualquer orientação: o front tem desenho próprio para celular em pé e para tela larga.
        orientation: "any",
        background_color: "#171617",
        theme_color: "#373435",
        lang: "pt-BR",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true, // remove precaches de versões antigas ao ativar a nova
        // Sem fallback de navegação pelo precache: a casca do app NÃO pode sair
        // do cache antes de a rede responder, senão o Cloudflare Access (03/12)
        // nunca consegue pedir o PIN e o app fica preso numa tela velha
        // (22/12: celular do Fernando). A navegação é tratada abaixo, rede primeiro.
        navigateFallback: null,
        // O fallback de navegação (servir /index.html) NUNCA pode pegar as rotas
        // de backend: abrir um PDF de manual ou um arquivo em nova aba é uma
        // navegação, e sem esta lista o service worker devolvia a casca do app
        // no lugar do arquivo ("manual não abre").
        navigateFallbackDenylist: [/^\/api\//, /^\/storage\//],
        runtimeCaching: [
          {
            // Arquivos binários autenticados (PDF de manual, foto/quadro da
            // câmera, proxy go2rtc): direto da rede, sem cache e SEM timeout.
            // O timeout de 5s do /api/ derrubava o snapshot da câmera quando a
            // Starlink passava de 5s ("câmera não aparece").
            urlPattern: /\/api\/(manuals|camera|storage)\//,
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ request, url }) =>
              request.mode === "navigate" && !url.pathname.startsWith("/api/"),
            handler: "NetworkFirst",
            options: {
              cacheName: "html-cache",
              networkTimeoutSeconds: 3,
              // Só HTML de verdade entra no cache: o redirecionamento do Access
              // (status 0/302) tem de chegar ao navegador, que o segue até o PIN.
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Dados de /api/ nunca saem do cache: ou vêm da rede ou dão erro.
            // Num controlador de bombas, dado velho é pior que erro (22/12).
            urlPattern: /\/api\//,
            handler: "NetworkOnly",
          },
          {
            urlPattern: /\/assets\//,
            handler: "CacheFirst",
            options: {
              cacheName: "assets-cache",
              expiration: { maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  envDir: path.resolve(import.meta.dirname),
  root: path.resolve(import.meta.dirname, "client"),
  publicDir: path.resolve(import.meta.dirname, "client", "public"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    host: true,
    allowedHosts: ["localhost", "127.0.0.1"],
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
