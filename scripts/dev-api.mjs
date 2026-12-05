// Runs pOS locally as one Node server, the way Vercel serves it: http://localhost:8787
//
//   npm run dev:api          API + link previews + dist/ (run `npm run build` once, or use `npm run dev` for the
//                            hot-reloading app on :5173, which sends /api here)
//   npm run preview          vite build, then this
//
// Database: DATABASE_URL from the shell, .env.local or .env (a Supabase project, or any Postgres). Without one, a
// local Postgres (PGlite, Postgres compiled to WebAssembly) runs inside this process and keeps its data in .pglite/
// (git-ignored; delete the folder to start over). Migrations in supabase/migrations/ are applied on start.
//
// Routing matches the build output (scripts/vercel-output.mjs): /api/* and the link-preview paths go to the
// function (worker/vercel.ts), everything else is a file from dist/ or the app shell, with the headers from
// vercel-headers.json. CRON_SECRET defaults to "dev-cron-secret" here, so the daily cycle can be run by hand:
//
//   curl -X POST -H "x-cron-secret: dev-cron-secret" http://localhost:8787/api/cron/daily
//
// Options: --port <n> (or PORT), --fresh (delete .pglite/ first).
import { createServer } from "node:http";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { loadEnv, root } from "./lib/env.mjs";
import { migrate } from "./lib/migrate.mjs";
import { FUNCTION_ROUTES } from "./vercel-output.mjs";

const args = process.argv.slice(2);
const portArg = args.indexOf("--port");
const port =
  Number(portArg >= 0 ? args[portArg + 1] : process.env.PORT) || 8787;

loadEnv();
process.env.CRON_SECRET ||= "dev-cron-secret";

const { setClient } = await import("../worker/db/index.ts");
const { handle, reloadShell } = await import("../worker/vercel.ts");

let stopDb = async () => {};
if (process.env.DATABASE_URL) {
  console.log(
    "Database: DATABASE_URL (migrations are applied with `npm run db:migrate`).",
  );
} else {
  const dataDir = join(root, ".pglite");
  if (args.includes("--fresh"))
    rmSync(dataDir, { recursive: true, force: true });
  const { startLocalPg } = await import("../tests/helpers/pg.ts");
  const pg = await startLocalPg({ dataDir, migrate: false });
  await migrate(pg.sql, (line) => console.log(`  ${line}`));
  setClient(pg.sql);
  stopDb = pg.stop;
  console.log(
    "Database: local Postgres in .pglite/ (set DATABASE_URL to use Supabase instead).",
  );
}

const dist = join(root, "dist");
if (!existsSync(join(dist, "index.html")))
  console.log(
    "dist/ has no build yet: the API works, the app pages need `npm run build` (or use `npm run dev`).",
  );

const rules = JSON.parse(
  readFileSync(join(root, "vercel-headers.json"), "utf8"),
).map((r) => ({
  re: new RegExp(`^${r.source}$`),
  headers: r.headers,
}));
const routes = FUNCTION_ROUTES.map((src) => new RegExp(src));

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
};

function staticFile(pathname) {
  let rel;
  try {
    rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
  } catch {
    return null;
  }
  if (rel.startsWith("..")) return null;
  const file = join(dist, rel);
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

const PREVIEW_CLEANUP_SW = `self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(e)=>{e.waitUntil((async()=>{const ks=await caches.keys();await Promise.all(ks.map((k)=>caches.delete(k)));await self.registration.unregister();const cs=await self.clients.matchAll({type:"window"});for(const c of cs)c.navigate(c.url);})());});`;

async function app(request) {
  const url = new URL(request.url);
  let res;
  if (url.pathname === "/sw.js") {
    res = new Response(request.method === "HEAD" ? null : PREVIEW_CLEANUP_SW, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  } else if (routes.some((re) => re.test(url.pathname))) {
    reloadShell();
    res = await handle(request);
  } else {
    const file =
      staticFile(url.pathname) ??
      (url.pathname.startsWith("/api/") ? null : staticFile("/index.html"));
    res = file
      ? new Response(request.method === "HEAD" ? null : readFileSync(file), {
          headers: {
            "content-type": TYPES[extname(file)] ?? "application/octet-stream",
          },
        })
      : new Response("Not found", { status: 404 });
  }
  const out = new Response(res.body, res);
  for (const r of rules)
    if (r.re.test(url.pathname))
      for (const h of r.headers) out.headers.set(h.key, h.value);
  return out;
}

const server = createServer(getRequestListener(app));
server.listen(port, "0.0.0.0", () =>
  console.log(`pOS is running on http://0.0.0.0:${port}`),
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    server.close();
    await stopDb().catch(() => {});
    process.exit(0);
  });
}
