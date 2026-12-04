// Applies supabase/migrations/*.sql to a Postgres database through postgres.js, once each, in name order.
//
// Applied migrations are recorded in `pos_migrations`. A migration the Supabase CLI already applied (`supabase db
// push` records it in supabase_migrations.schema_migrations) counts as applied too, so the two can be mixed.
// Each file runs in its own transaction with its record, so a failed migration leaves nothing half done.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const migrationsDir = join(import.meta.dirname, "..", "..", "supabase", "migrations");

export async function migrationFiles() {
  return (await readdir(migrationsDir)).filter((n) => n.endsWith(".sql")).sort();
}

/** Names of the migrations already applied. */
export async function appliedMigrations(sql) {
  await sql.unsafe(
    "create table if not exists pos_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const done = new Set((await sql.unsafe("select name from pos_migrations")).map((r) => r.name));
  const [{ cli }] = await sql.unsafe("select to_regclass('supabase_migrations.schema_migrations') is not null as cli");
  if (cli) {
    const versions = new Set(
      (await sql.unsafe("select version from supabase_migrations.schema_migrations")).map((r) => String(r.version)),
    );
    for (const name of await migrationFiles())
      if (versions.has(name.split("_")[0])) done.add(name.replace(/\.sql$/, ""));
  }
  // An existing database made before pos_migrations existed (tables are there, nothing is recorded).
  if (!done.size) {
    const [{ n }] = await sql.unsafe("select count(*)::int as n from pg_tables where tablename = 'charges'");
    if (n) {
      const first = (await migrationFiles())[0]?.replace(/\.sql$/, "");
      if (first) {
        await sql.unsafe("insert into pos_migrations (name) values ($1) on conflict do nothing", [first]);
        done.add(first);
      }
    }
  }
  return done;
}

/** Applies what is missing. Returns the names applied now. `log` gets one line per migration. */
export async function migrate(sql, log = () => {}) {
  const done = await appliedMigrations(sql);
  const applied = [];
  for (const file of await migrationFiles()) {
    const name = file.replace(/\.sql$/, "");
    if (done.has(name)) continue;
    const text = await readFile(join(migrationsDir, file), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      await tx.unsafe("insert into pos_migrations (name) values ($1)", [name]);
    });
    applied.push(name);
    log(`applied ${name}`);
  }
  return applied;
}

/** Every migration with whether it is applied. */
export async function migrationStatus(sql) {
  const done = await appliedMigrations(sql);
  return (await migrationFiles()).map((f) => ({
    name: f.replace(/\.sql$/, ""),
    applied: done.has(f.replace(/\.sql$/, "")),
  }));
}
