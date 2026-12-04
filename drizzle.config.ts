import { defineConfig } from "drizzle-kit";

// `npm run db:generate` writes a new migration to drizzle/ from worker/db/schema.ts (no database needed), then
// scripts/migrations.mjs copies it to supabase/migrations/ (the flat layout the Supabase CLI and `npm run db:migrate`
// read). Hand-written SQL (triggers, row level security) lives at the end of the initial migration.
export default defineConfig({
  dialect: "postgresql",
  schema: "./worker/db/schema.ts",
  out: "./drizzle",
});
