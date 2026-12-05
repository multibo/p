/**
 * pOS on Vercel: one Node.js function (built into .vercel/output/functions/api.func by scripts/vercel-output.mjs)
 * answers everything that isn't a static file from dist/:
 *
 *   /api/*                          the Hono API (worker/server/routes.ts), with the API security headers
 *   /, /join/*, /verify/*, /u/*     the app shell with link-preview tags for chat apps (worker/server/preview.ts)
 *   GET /api/cron/daily             the daily rent cycle, called by Vercel Cron at 00:30 UTC (06:00 IST) with
 *                                   `Authorization: Bearer $CRON_SECRET`
 *
 * The shell is the built index.html, copied next to the bundle as shell.html (locally, scripts/dev-api.mjs, it is
 * read from dist/ instead).
 *
 * The AI Gateway authenticates with the deployment's OIDC token. Vercel sends it with every request as the
 * `x-vercel-oidc-token` header; it is kept as the VERCEL_OIDC_TOKEN setting for worker/server/core/ai.ts.
 */
import { readFileSync } from "node:fs";
import { getRequestListener } from "@hono/node-server";
import api from "./server/routes.ts";
import { isApiPath, secure } from "./server/core/secure.ts";
import { isPreviewPath, servePreview } from "./server/preview.ts";

let shell: string | null | undefined;
function shellHtml(): string | null {
  if (shell === undefined) {
    shell = null;
    for (const path of ["./shell.html", "../dist/index.html"]) {
      try {
        shell = readFileSync(new URL(path, import.meta.url), "utf8");
        break;
      } catch {
        /* try the next place */
      }
    }
  }
  return shell;
}

/** Drops the cached shell (the local dev server calls this after a rebuild). */
export function reloadShell() {
  shell = undefined;
}

export async function handle(request: Request): Promise<Response> {
  const oidc = request.headers.get("x-vercel-oidc-token");
  if (oidc && process.env.VERCEL_OIDC_TOKEN !== oidc)
    process.env.VERCEL_OIDC_TOKEN = oidc;
  const url = new URL(request.url);
  if (isApiPath(url.pathname)) return secure(await api.fetch(request));
  if (isPreviewPath(url.pathname)) return servePreview(request, shellHtml());
  return new Response("Not found", { status: 404 });
}

export default getRequestListener(handle);
