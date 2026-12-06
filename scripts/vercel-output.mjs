// Writes the Vercel Build Output (https://vercel.com/docs/build-output-api/v3) from the Vite build in dist/:
//
//   .vercel/output/config.json                 routes (headers, function paths, SPA fallback) and the daily cron
//   .vercel/output/static/                     dist/, served from Vercel's CDN
//   .vercel/output/functions/api.func/         worker/vercel.ts bundled with esbuild (one Node.js function), plus
//                                              shell.html (the built index.html, for link previews)
//
//   npm run build:vercel    vite build, then this script (Vercel runs it as the build command, see vercel.json)
//
// Response headers come from the `headers` list in vercel.json and are written into config.json as routes, because a
// prebuilt output's routing is taken from config.json.
//
// Settings read at build time (all optional):
//   FUNCTION_REGION        Vercel region for the function, e.g. bom1 (Mumbai). Put it next to the Supabase project.
//   FUNCTION_MAX_DURATION  seconds a request may run (default 60; the daily cycle is the longest)
//   CRON_SCHEDULE          when the daily cycle runs, in UTC (default "30 0 * * *", 06:00 IST)
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(import.meta.dirname, "..");

/** Paths the function answers (regular expressions, matched before static files): the API and link previews. */
export const FUNCTION_ROUTES = [
  // The Hono API, including /api/cron/daily for Vercel Cron.
  "^/api(?:/.*)?$",
  // The app root and single-segment invite, receipt and unit links (worker/server/preview.ts isPreviewPath).
  "^/(?:(?:join|verify|u)/[^/]+/?)?$",
];

export const CRON = {
  path: "/api/cron/daily",
  schedule: process.env.CRON_SCHEDULE?.trim() || "30 0 * * *",
};

/** The `headers` rules from vercel.json (also used by scripts/dev-api.mjs and tests/unit/preview.test.ts). */
export function readHeaderRules() {
  return JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")).headers ?? [];
}

/** Header rules (vercel.json `headers` format) as Build Output routes that add headers and carry on matching. */
export function headerRoutes(rules) {
  return rules.map((r) => ({
    src: `^${r.source}$`,
    headers: Object.fromEntries(r.headers.map((h) => [h.key, h.value])),
    continue: true,
  }));
}

export function outputConfig(rules) {
  return {
    version: 3,
    routes: [
      ...headerRoutes(rules),
      ...FUNCTION_ROUTES.map((src) => ({ src, dest: "/api" })),
      { handle: "filesystem" },
      // Every other path is a screen of the single-page app.
      { src: "^/(?!api/).*$", dest: "/index.html" },
    ],
    crons: [CRON],
  };
}

async function build() {
  const dist = join(root, "dist");
  if (!existsSync(join(dist, "index.html"))) {
    console.error(
      "dist/index.html is missing. Run `vite build` first (npm run build:vercel does both).",
    );
    process.exit(1);
  }
  const out = join(root, ".vercel", "output");
  const fn = join(out, "functions", "api.func");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(fn, { recursive: true });

  cpSync(dist, join(out, "static"), { recursive: true });

  const { build: esbuild } = await import("esbuild");
  await esbuild({
    entryPoints: [join(root, "worker", "vercel.ts")],
    outfile: join(fn, "index.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    minify: true,
    sourcemap: "linked",
    legalComments: "none",
    logLevel: "warning",
    // Some dependencies are CommonJS and `require` Node built-ins; give the ES module bundle a `require`.
    banner: {
      js: "import { createRequire as __posRequire } from 'node:module'; const require = __posRequire(import.meta.url);",
    },
  });
  cpSync(join(dist, "index.html"), join(fn, "shell.html"));

  const vc = {
    runtime: "nodejs24.x",
    handler: "index.mjs",
    launcherType: "Nodejs",
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
    maxDuration: Number(process.env.FUNCTION_MAX_DURATION) || 60,
  };
  const region = process.env.FUNCTION_REGION?.trim();
  if (region) vc.regions = [region];
  writeFileSync(
    join(fn, ".vc-config.json"),
    `${JSON.stringify(vc, null, 2)}\n`,
  );
  writeFileSync(
    join(fn, "package.json"),
    `${JSON.stringify({ type: "module" })}\n`,
  );

  const rules = readHeaderRules();
  writeFileSync(
    join(out, "config.json"),
    `${JSON.stringify(outputConfig(rules), null, 2)}\n`,
  );
  console.log(
    `.vercel/output written: static files, the api function${region ? ` (${region})` : ""} and the daily cron (${CRON.schedule} UTC).`,
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
)
  await build();
