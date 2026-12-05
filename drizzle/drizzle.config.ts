/**
 * drizzle-kit settings (kept in drizzle/, not the project root, so hosting build tools do not try to run their own
 * drizzle-kit on it; paths below are relative to the project root, where the npm scripts run): the schema in worker/db/schema.ts, migrations in drizzle/<timestamp>_<name>/ (with their
 * snapshots). `npm run db:generate` writes a migration and copies it to supabase/migrations/ (scripts/migrations.mjs),
 * which `npm run db:migrate` or `supabase db push` applies to the Supabase database.
 *
 * A plain object on purpose (no import from drizzle-kit), so tools can read this file without node_modules.
 */
export default {
  dialect: "postgresql",
  schema: "./worker/db/schema.ts",
  out: "./drizzle",
  migrations: { prefix: "timestamp" },
  dbCredentials: {
    url:
      process.env.DATABASE_URL_UNPOOLED ||
      process.env.POSTGRES_URL_NON_POOLING ||
      process.env.DATABASE_URL ||
      "",
  },
  strict: true,
  verbose: true,
};
