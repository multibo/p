# Changelog

pOS follows [semantic versioning](https://semver.org). The version lives in `package.json`; the in-app What's new
screen reads its notes from `src/lib/releases.ts`. Keep the two in step (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## 1.0.0 — 2026-12-05

First production release, on Vercel (static app, one Node.js function and a daily cron) with a Supabase Postgres
database.

### Owners

- Rent each month with UPI payment confirmation, receipts shared on WhatsApp and multi-month payments.
- UPI requests: a QR card for the exact amount, with the UPI ID and a payment link, for any month that's due.
- Payment screenshot scanning (shared from WhatsApp or a UPI app) that fills in the amount, date, payer and UTR as
  they are read; meter photo and bill scanning that fill their forms the same way. Typing details in always works.
- Home in three foldable bands (Needs you now, This month, Insights) with a 7-day week strip.
- Rent calendar with every due date and promised payment for the month, colour-coded by status, with keyboard
  navigation.
- Daily collection round, promises and follow-ups, on-time score and streak per tenant, smart WhatsApp reminders,
  bulk Rent actions and Quick search commands.
- Tenants, invites (link, QR and PIN), properties and units, leases and agreements, recurring charges, late fees,
  meters, expenses, settlement on move-out, statements, documents and automations.
- Reports by financial year with HRA, income from house property and TDS under 194-IB, plus CSV export.
- Workspace backup and restore.

### Tenants and staff

- Tenants: Pay (UPI QR with the amount and note under the code), History with an on-time streak, Lease, Profile and
  repair requests with photos.
- Staff: Today and Units, picking up and closing requests.

### Everyone

- Installable app (PWA): offline outbox with background sync, share target, push notifications, small updates.
- Side navigation rail and two-column Home, Rent and Reports on laptops and tablets; 40px+ touch targets on phones.
- English and Hindi.

### Platform

- Hono API bundled with esbuild into one Vercel function (Build Output API v3) with security headers, CSRF guard,
  `__Host-` session cookies, rate limits and idempotent offline writes.
- Supabase Postgres through Drizzle ORM and postgres.js on the transaction pooler; money invariants enforced by
  triggers; row level security on every table and no Data API grants.
- `/api/health` checks the database and reports the running version; `npm run doctor`, `npm run smoke`,
  `npm run backup` and `npm run reset-link` for operations; CI runs the typecheck, tests and Vercel build.
