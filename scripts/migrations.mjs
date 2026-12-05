// Copies Drizzle migrations into the flat layout the Supabase CLI reads. Safe to re-run: files are only written when
// their content changed.
//
//   drizzle/<timestamp>_<name>/migration.sql   written by `drizzle-kit generate` (with its snapshot)
//     ↓
//   supabase/migrations/<timestamp>_<name>.sql applied by `npm run db:migrate` or `supabase db push`
//
// Runs as part of `npm run db:generate`. Hand-written SQL (triggers, backfills) starts as an empty Drizzle migration:
//   npx drizzle-kit generate --config drizzle/drizzle.config.ts --custom --name <verb_noun>
// Every new table needs `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` in its migration (see the initial migration).
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const drizzleDir = join(root, "drizzle");
const flatDir = join(root, "supabase", "migrations");

await mkdir(flatDir, { recursive: true });
let synced = 0;
for (const name of existsSync(drizzleDir)
  ? (await readdir(drizzleDir)).sort()
  : []) {
  const src = join(drizzleDir, name, "migration.sql");
  if (!existsSync(src)) continue;
  const body = `-- Generated from drizzle/${name}/migration.sql by scripts/migrations.mjs. Do not edit.\n${await readFile(src, "utf8")}\n`;
  const dest = join(flatDir, `${name}.sql`);
  if (existsSync(dest) && (await readFile(dest, "utf8")) === body) continue;
  await writeFile(dest, body);
  synced++;
  console.log(`synced supabase/migrations/${name}.sql`);
}
console.log(
  synced
    ? `${synced} migration(s) synced to supabase/migrations/`
    : "supabase/migrations/ is up to date",
);
