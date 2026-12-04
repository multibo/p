import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import pkg from "./package.json" with { type: "json" };

/**
 * WhatsApp, Telegram and Slack need an absolute URL for the link-preview image. The page is static, so the address is
 * filled in at build time from APP_URL (a build environment variable, e.g. https://pos.example.com). Without it the
 * relative path stays, which works for some crawlers but not WhatsApp.
 */
function absoluteShareImage(appUrl: string): Plugin {
  let origin = "";
  try {
    if (appUrl) origin = new URL(appUrl).origin;
  } catch {
    /* an unusable APP_URL leaves the relative path */
  }
  return {
    name: "pos-absolute-share-image",
    transformIndexHtml(html) {
      return origin ? html.replace(/(property="og:image"\s+content=")(\/[^"]*)"/, `$1${origin}$2"`) : html;
    },
  };
}

/**
 * Fails the build if the generated manifest carries a `theme_color`. Chrome bakes that colour into the installed app
 * and then pins Android's navigation bar to it, so the bar stops following the theme (src/lib/ui/chrome.ts). A plugin
 * default or a later edit could bring it back without anyone noticing, so this checks the file that is actually shipped.
 */
function noStaticThemeColor(): Plugin {
  return {
    name: "pos-no-static-theme-color",
    enforce: "post",
    generateBundle(_, bundle) {
      const file = bundle["manifest.webmanifest"];
      if (!file || file.type !== "asset") return;
      const manifest = JSON.parse(String(file.source)) as { theme_color?: string };
      if (manifest.theme_color) {
        this.error(
          `manifest.webmanifest has theme_color "${manifest.theme_color}". Leave it out so the navigation bar can follow the theme (see vite.config.ts).`,
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // "prompt": a new version waits in the background until src/lib/sync/appUpdate.ts switches to it at a moment
      // nothing would be lost (the app is in the background, no form open), instead of reloading mid-typing.
      registerType: "prompt",
      includeAssets: ["favicon.ico", "icons/icon.svg", "icons/favicon.svg", "icons/apple-touch-icon.png"],
      manifest: {
        name: "pOS",
        short_name: "pOS",
        description: "Rent, tenants, UPI payments and maintenance for owners in India.",
        id: "/",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "portrait",
        // Launch-screen colour only (the light page, --bg). There is deliberately NO `theme_color`: Chrome bakes it into
        // the installed app (the WebAPK) when it is installed, and that one colour was what pinned the navigation bar
        // light under the dark theme. Left out, the page's own <meta name="theme-color">, which src/lib/ui/chrome.ts
        // keeps in step with the theme, is what's left to decide. (Chromium's `user_preferences` dark colours are not
        // supported on Android, so they are not declared either.)
        background_color: "#f2f2f7",
        // vite-plugin-pwa fills in its own default (#42b883, a green) when the key is missing, so it is set to
        // undefined on purpose: that wins over the default and JSON leaves it out. The plugin then logs a "theme_color
        // is missing" warning at build time; ignore it, installing doesn't need the colour.
        theme_color: undefined,
        // Android lists pOS in the share sheet: a payment screenshot shared from WhatsApp, the gallery or a UPI app
        // opens the AI scanner with the picture (public/sw/share.js, src/screens/owner/ScanPayment.tsx).
        share_target: {
          action: "/share-target",
          method: "POST",
          enctype: "multipart/form-data",
          params: { title: "title", text: "text", files: [{ name: "file", accept: ["image/*"] }] },
        },
        shortcuts: [
          {
            name: "Scan a payment",
            short_name: "Scan",
            url: "/scan",
            icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }],
          },
          { name: "Rent", short_name: "Rent", url: "/rent", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
        ],
        lang: "en-IN",
        categories: ["finance", "productivity", "business"],
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
          { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "/icons/monochrome-512.png", sizes: "512x512", type: "image/png", purpose: "monochrome" },
          { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      workbox: {
        // The share image (img/og.jpg) is only for link previews, so it is left out of the offline cache.
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        navigateFallback: "/index.html",
        // /api/* is served by the Worker; never let the service worker answer those paths with the app shell.
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        // The first install takes control of the open page at once, so offline use works from the first visit.
        clientsClaim: true,
        // Add-ons to the generated worker, in public/sw/: Web Push (show a notification, open the right screen on
        // tap) and Background Sync (send the offline outbox after the app is closed, src/lib/sync/outbox.ts).
        importScripts: ["/sw/share.js", "/sw/push.js", "/sw/sync.js"],
      },
    }),
    absoluteShareImage((process.env.APP_URL || "").trim()),
    noStaticThemeColor(),
  ],
  // One version string for the whole app (shown in More and Settings), taken from package.json.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: { target: "es2022", cssCodeSplit: true },
  // `npm run dev` serves the app with hot reload and sends /api to `npm run dev:api` (wrangler dev on :8787), so
  // the browser still sees one origin and the session cookie works as in production. POS_API overrides the target.
  server: {
    proxy: {
      "/api": { target: process.env.POS_API || "http://localhost:8787", changeOrigin: false, ws: false },
    },
  },
});
