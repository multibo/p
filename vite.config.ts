/**
 * Vite build for the pOS web app (src/), plus the installable-app layer (vite-plugin-pwa / Workbox).
 *
 *   npm run dev            hot-reloading app on http://localhost:5173, /api proxied to the local API on :8787
 *                          (npm run dev:api, scripts/dev-api.mjs)
 *   npm run build          dist/ (the static app). `npm run build:vercel` also writes .vercel/output.
 *
 * Service worker: "prompt" mode, registered by src/lib/sync/appUpdate.ts, so a new version only takes over at a
 * moment nobody notices. The helpers in public/sw/ are loaded into the generated worker with importScripts:
 *   share.js  the Web Share Target (a payment screenshot shared from WhatsApp or a UPI app). First, so it answers
 *             the POST to /share-target before Workbox's own fetch handler.
 *   push.js   Web Push notifications.
 *   sync.js   Background Sync for the offline outbox.
 *
 * The manifest has no theme_color on purpose: the status and navigation bars follow the theme chosen in the app
 * (src/lib/ui/chrome.ts, public/theme-boot.js).
 *
 * APP_URL (optional, build time): makes the og:image in index.html absolute, which WhatsApp needs. On Vercel the
 * production domain (VERCEL_PROJECT_PRODUCTION_URL) is used when APP_URL isn't set. The function rewrites the tags
 * per link anyway (worker/server/preview.ts); this covers the static copy of index.html.
 */
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

function publicOrigin(): string | null {
  const raw =
    process.env.APP_URL?.trim() ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`
      : "");
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** Absolute og:image (and og:url) in the built index.html when the public origin is known. */
function absoluteShareImage(): Plugin {
  return {
    name: "pos-absolute-og-image",
    apply: "build",
    transformIndexHtml(html) {
      const origin = publicOrigin();
      if (!origin) return html;
      return html.replace(
       /(<meta\s+property="og:image"\s+content=")(\/[^"]*)("\s*\/?>)/,
        (_m, a: string, path: string, b: string) =>
          `${a}${origin}${path}${b}\n    <meta property="og:url" content="${origin}/" />`,
      );
    },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    react(),
    absoluteShareImage(),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: [
        "favicon.ico",
        "icons/*.svg",
        "icons/apple-touch-icon.png",
        "theme-boot.js",
      ],
      manifest: {
        id: "/",
        name: "pOS",
        short_name: "pOS",
        description:
          "Rent, tenants, UPI payments, repairs and receipts for property owners, staff and tenants.",
        lang: "en-IN",
        dir: "ltr",
        start_url: "/?source=pwa",
        scope: "/",
        display: "standalone",
        display_override: ["window-controls-overlay", "standalone"],
        orientation: "any",
        background_color: "#f2f2f7",
        theme_color: "#f2f2f7",
        categories: ["finance", "productivity", "business"],
        icons: [
          {
            src: "/icons/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/maskable-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/icons/maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/icons/monochrome-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "monochrome",
          },
          {
            src: "/icons/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
        ],
        shortcuts: [
          {
            name: "Scan a payment",
            short_name: "Scan",
            url: "/scan",
            icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }],
          },
          {
            name: "Rent",
            short_name: "Rent",
            url: "/rent",
            icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }],
          },
        ],
        share_target: {
          action: "/share-target",
          method: "POST",
          enctype: "multipart/form-data",
          params: {
            title: "title",
            text: "text",
            files: [{ name: "file", accept: ["image/*"] }],
          },
        },
      },
      workbox: {
        importScripts: ["/sw/share.js", "/sw/push.js", "/sw/sync.js"],
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2,webmanifest}"],
        // The OG images are for chat crawlers, the service-worker helpers are loaded by importScripts.
        globIgnores: ["img/og*.jpg", "sw/**"],
        navigateFallback: "/index.html",
        // The API and receipt checks always go to the network.
        navigateFallbackDenylist: [/^\/api\//, /^\/share-target/],
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        skipWaiting: false,
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.API_URL || "http://localhost:8787",
        changeOrigin: false,
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        // React and the router change far less often than the app: in a chunk of their own they keep the same file
        // name across releases, so an update downloads only the app code that changed.
        manualChunks(id) {
          if (
            /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/.test(
              id,
            )
          )
            return "react";
        },
      },
    },
  },
});
