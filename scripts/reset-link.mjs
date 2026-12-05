// Makes a one-time password reset link for any account, for when an owner is locked out and email isn't set up.
//
//   npm run reset-link -- owner@example.com
//   npm run reset-link -- owner@example.com --origin https://pos.example.com
//
// The link works once and expires after an hour, exactly like the links the app makes (worker/server/authRoutes.ts).
// Earlier unused links for the same account stop working. Share it with the person privately (it signs them in).
// Reads DATABASE_URL_UNPOOLED / DATABASE_URL and APP_URL from the shell, .env.local or .env.
import { createHash, randomBytes } from "node:crypto";
import { connect, loadEnv } from "./lib/env.mjs";

loadEnv();
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const email = (
  args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--origin") || ""
)
  .trim()
  .toLowerCase();
if (!email || !email.includes("@")) {
  console.error(
    "Usage: npm run reset-link -- <email> [--origin https://your-app]",
  );
  process.exit(1);
}
let origin = (flag("--origin") || process.env.APP_URL || "").trim();
try {
  origin = origin ? new URL(origin).origin : "";
} catch {
  origin = "";
}
if (!origin) {
  console.error(
    "Set APP_URL (or pass --origin https://your-app) so the link points at the right address.",
  );
  process.exit(1);
}

const RESET_MS = 60 * 60_000;
const sql = await connect();
try {
  const [user] =
    await sql`select id, name from users where email = ${email} limit 1`;
  if (!user) {
    console.error(`No account uses ${email}.`);
    process.exitCode = 1;
  } else {
    const token = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    await sql.begin(async (tx) => {
      await tx`update password_resets set used_at = now() where user_id = ${user.id} and used_at is null`;
      await tx`insert into password_resets (token_hash, user_id, expires_at, created_at)
               values (${hash}, ${user.id}, ${new Date(Date.now() + RESET_MS)}, now())`;
    });
    console.log(
      `Reset link for ${user.name || email} (works once, for 1 hour):`,
    );
    console.log(`  ${origin}/?reset=${encodeURIComponent(token)}`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
