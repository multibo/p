/*
 * Idempotent create requests for the offline outbox (src/lib/sync/outbox.ts). The app sends a random `clientKey` with each
 * queued entry; the row stores it in a unique `client_key` column. A retry of something already saved finds the
 * original row and returns it instead of saving twice. The index is global, so callers also check that the row they
 * found belongs to the same person in the same workspace; a key owned by anyone else is refused (409).
 */

/** The client's idempotency key, or null when it sent none (the row then keeps `client_key` NULL). */
export function offlineKey(v: unknown): string | null {
  return typeof v === "string" && /^[\w-]{8,64}$/.test(v) ? v : null;
}

/** The Postgres error behind `e` (Drizzle wraps the driver's error as `cause`), or null. */
function pgErrorOf(
  e: unknown,
): { code?: string; constraint_name?: string; message?: string } | null {
  for (
    let cur = e, depth = 0;
    cur && typeof cur === "object" && depth < 5;
    depth++
  ) {
    const c = cur as { code?: unknown; cause?: unknown };
    if (typeof c.code === "string" && /^[0-9A-Z]{5}$/.test(c.code))
      return cur as never;
    cur = c.cause;
  }
  return null;
}

/**
 * True when `e` is a unique violation (SQLSTATE 23505) on a `client_key` index, as when a second request with the same
 * key won a race. The index names all end in `_client_key_uq`.
 */
export function isClientKeyConflict(e: unknown): boolean {
  const pg = pgErrorOf(e);
  if (!pg || pg.code !== "23505") return false;
  return (
    /client_key/i.test(pg.constraint_name ?? "") ||
    /client_key/i.test(pg.message ?? "")
  );
}

export const KEY_TAKEN =
  "This entry was already saved by someone else. Discard it and add it again.";

/** True when `e` is a unique violation (23505) on the index named `index`: another request saved the same thing first. */
export function isUniqueConflict(e: unknown, index: string): boolean {
  const pg = pgErrorOf(e);
  if (!pg || pg.code !== "23505") return false;
  return pg.constraint_name === index || (pg.message ?? "").includes(`"${index}"`);
}
