// Checks a pOS setup before a deploy: required settings, database reachability and pending migrations.
//
//   npm run doctor
//
// Reads settings from the shell, .env.local or .env (run `vercel env pull .env.local` to check production settings).
// Never prints secret values, only whether they are set. Exits 1 when something required is missing.
import { connect, databaseUrl, loadEnv } from "./lib/env.mjs";
import { appliedMigrations, migrationFiles } from "./lib/migrate.mjs";

loadEnv();
let failed = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const warn = (m) => console.log(`  warn  ${m}`);
const fail = (m) => {
  failed++;
  console.log(`  FAIL  ${m}`);
};
const set = (name) => Boolean((process.env[name] || "").trim());

console.log("pOS doctor");

if (databaseUrl()) ok("database URL is set");
else fail("DATABASE_URL is not set (Supabase pooled URI, port 6543)");

const appUrl = (process.env.APP_URL || "").trim();
if (!appUrl)
  warn(
    "APP_URL is not set: invite, receipt and reset links fall back to the request origin",
  );
else if (!/^https:\/\//.test(appUrl) && !/localhost|127\.0\.0\.1/.test(appUrl))
  fail("APP_URL should start with https://");
else ok("APP_URL is set");

if (!set("CRON_SECRET"))
  fail(
    "CRON_SECRET is not set: the daily rent cycle (/api/cron/daily) can't be authorised",
  );
else if ((process.env.CRON_SECRET || "").trim().length < 16)
  warn("CRON_SECRET is short; use `openssl rand -hex 32`");
else ok("CRON_SECRET is set");

if (set("RESEND_API_KEY") !== set("EMAIL_FROM"))
  warn(
    "Set both RESEND_API_KEY and EMAIL_FROM for password-reset email (one is missing)",
  );
else if (set("RESEND_API_KEY")) ok("password-reset email is configured");
else
  warn(
    "email is off: owners share reset links from the app instead (npm run reset-link for owners)",
  );

if (set("VAPID_PUBLIC_KEY") !== set("VAPID_PRIVATE_KEY"))
  fail("Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither");
else if (set("VAPID_PUBLIC_KEY")) ok("push notifications are configured");
else
  ok(
    "push notifications: VAPID keys are generated on first use and kept in the database (set VAPID_* to pin them)",
  );

if (!set("FUNCTION_REGION"))
  warn(
    "FUNCTION_REGION is not set: the API runs in Vercel's default region; put it next to the Supabase project (e.g. bom1 for ap-south-1)",
  );
else ok(`FUNCTION_REGION is ${process.env.FUNCTION_REGION.trim()}`);

if (databaseUrl()) {
  const sql = await connect();
  try {
    const started = Date.now();
    await sql`select 1`;
    ok(`database answers (${Date.now() - started} ms)`);
    const files = (await migrationFiles()).map((f) => f.replace(/\.sql$/, ""));
    const done = await appliedMigrations(sql);
    const pending = files.filter((f) => !done.has(f));
    if (pending.length)
      fail(
        `${pending.length} migration(s) not applied: run npm run db:migrate (${pending.join(", ")})`,
      );
    else ok(`all ${files.length} migrations applied`);
  } catch (e) {
    fail(`database: ${e.message}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

console.log(failed ? `\n${failed} problem(s) found.` : "\nAll good.");
process.exit(failed ? 1 : 0);
