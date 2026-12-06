/**
 * Response hardening for every API response (applied in worker/vercel.ts). Static files get theirs from
 * the `headers` in vercel.json through the build output's routes (scripts/vercel-output.mjs).
 */

/** True for `/api` and everything under `/api/` (the API routes in worker/server/routes.ts). */
export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** Adds the security headers every API response carries, and `no-store` unless a route chose its own caching. */
export function secure(res: Response): Response {
  const out = new Response(res.body, res);
  const h = out.headers;
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "strict-origin-when-cross-origin");
  if (!h.has("cache-control")) h.set("cache-control", "no-store");
  return out;
}
