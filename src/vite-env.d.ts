/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Optional contact address printed on /privacy and /terms (set at build time). */
  readonly VITE_CONTACT_EMAIL?: string;
}
