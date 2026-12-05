// Loads settings for local tools from `.env.local` and `.env` (in that order; the first value wins, and a variable
// already set in the shell wins over both). The format is the one `vercel env pull` writes: NAME=value per line,
// optional quotes, # comments.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const root = join(import.meta.dirname, "..", "..");

export function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const m =
        /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m || line.trimStart().startsWith("#")) continue;
      let value = m[2];
      if (/^(["']).*\1$/.test(value))
        value = value.slice(1, -1).replace(/\\n/g, "\n");
      else value = value.replace(/\s+#.*$/, "");
      if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
  }
}

/** The database URL for scripts: the direct (non-pooled) one when given, which suits migrations and long reads. */
export function databaseUrl() {
  return (
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.SUPABASE_DB_URL ||
    ""
  ).trim();
}

/** A postgres.js client for a script (one connection, no prepared statements, SSL unless local). */
export async function connect(url = databaseUrl()) {
  if (!url) {
    console.error(
      "DATABASE_URL isn't set. Put the Supabase connection string in .env.local (see .env.example and docs/deploy.md).",
    );
    process.exit(1);
  }
  // Same clean-up as the server (worker/db/index.ts cleanDatabaseUrl): drop parameters meant for other drivers.
  try {
    const u = new URL(url);
    for (const p of ["supa", "pgbouncer", "connection_limit", "pool_timeout"])
      u.searchParams.delete(p);
    url = u.toString();
  } catch {
    /* not a URL postgres.js can parse either; let it report that */
  }
  const { default: postgres } = await import("postgres");
  const local =
    /@(localhost|127\.0\.0\.1)[:/]/.test(url) || /sslmode=disable/.test(url);
  return postgres(url, {
    max: 1,
    prepare: false,
    ssl: local ? false : "require",
    onnotice: () => {},
    connect_timeout: 15,
    types: {
      int8: { to: 20, from: [20], serialize: String, parse: Number },
      numeric: { to: 1700, from: [1700], serialize: String, parse: Number },
    },
  });
}
