/**
 * A throwaway Postgres for tests and local development: PGlite (Postgres compiled to WebAssembly, in this process)
 * behind its wire-protocol server, so the app talks to it through postgres.js exactly as it talks to Supabase.
 * Every migration in supabase/migrations/ is applied. Nothing leaves the machine.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";

export const migrationsDir = join(
  import.meta.dirname,
  "../../supabase/migrations",
);

/** Applies every migration file in order (each file is one multi-statement script). */
export async function applyMigrations(
  run: (sqlText: string) => Promise<unknown>,
) {
  for (const name of (await readdir(migrationsDir))
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    await run(await readFile(join(migrationsDir, name), "utf8"));
  }
}

export interface LocalPg {
  url: string;
  sql: postgres.Sql;
  stop: () => Promise<void>;
}

/** Starts PGlite on a free local port (or `dataDir` for a database that survives restarts) with migrations applied. */
export async function startLocalPg(
  opts: { dataDir?: string; port?: number; migrate?: boolean } = {},
): Promise<LocalPg> {
  const pg = await PGlite.create(opts.dataDir ? { dataDir: opts.dataDir } : {});
  if (opts.migrate !== false) {
    const done = await pg
      .query<{ n: number }>(
        "select count(*)::int as n from pg_tables where tablename = 'charges'",
      )
      .then((r) => r.rows[0]?.n ?? 0);
    if (!done) await applyMigrations((text) => pg.exec(text));
  }
  const server = new PGLiteSocketServer({
    db: pg,
    port: opts.port ?? 0,
    host: "127.0.0.1",
  });
  await server.start();
  const addr = (
    server as unknown as { server?: { address(): { port: number } } }
  ).server?.address();
  const port = addr?.port ?? opts.port ?? 5432;
  const url = `postgres://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`;
  // PGlite runs one query at a time, so one connection.
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    onnotice: () => {},
    types: {
      int8: {
        to: 20,
        from: [20],
        serialize: (v: unknown) => String(v),
        parse: (v: string) => Number(v),
      },
      numeric: {
        to: 1700,
        from: [1700],
        serialize: (v: unknown) => String(v),
        parse: (v: string) => Number(v),
      },
    },
  });
  return {
    url,
    sql,
    stop: async () => {
      await sql.end({ timeout: 1 }).catch(() => {});
      await server.stop().catch(() => {});
      await pg.close().catch(() => {});
    },
  };
}
