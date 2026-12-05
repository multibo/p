// Applies the SQL migrations in supabase/migrations/ to the database in DATABASE_URL (Supabase).
//
//   npm run db:migrate             apply what is missing
//   npm run db:status              list every migration and whether it is applied
//
// Uses DATABASE_URL_UNPOOLED (or POSTGRES_URL_NON_POOLING) when set: migrations are long multi-statement scripts,
// which the direct connection (port 5432) suits better than the transaction pooler. `supabase db push` works too;
// the two agree on what is applied (scripts/lib/migrate.mjs).
import { connect, loadEnv } from "./lib/env.mjs";
import { migrate, migrationStatus } from "./lib/migrate.mjs";

loadEnv();
const sql = await connect();
try {
  if (process.argv.includes("--status")) {
    for (const m of await migrationStatus(sql))
      console.log(`${m.applied ? "applied " : "PENDING "} ${m.name}`);
  } else {
    const applied = await migrate(sql, (line) => console.log(line));
    console.log(
      applied.length
        ? `${applied.length} migration(s) applied.`
        : "The database is up to date.",
    );
  }
} catch (e) {
  console.error(`Migration failed: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
