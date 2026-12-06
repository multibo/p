# Changelog

pOS follows [semantic versioning](https://semver.org). The version is set in `package.json`. The in-app What's new
screen reads its notes from `src/lib/releases.ts`, so update both together (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## 1.0.0 — 2026-12-06

First release. pOS runs on Vercel as a static app, one Node.js function and a daily cron, with a Postgres database.

### Owners

- Monthly rent with UPI payment confirmation, receipts shared on WhatsApp and multi-month payments.
- UPI requests: a QR card for the exact amount, with the UPI ID and a payment link, for any month that's due.
- Scanning: a payment screenshot shared from WhatsApp or a UPI app fills in the amount, date, payer and UTR as they
  are read. Meter photos and bills fill their forms the same way, and typing the details in always works.
- Home in three foldable bands (Needs you now, This month, Insights), with a 7-day week strip.
- Rent calendar showing every due date and promised payment for the month, by status, with keyboard navigation.
- Daily collection round, promises and follow-ups, an on-time score and streak per tenant, smart WhatsApp
  reminders, bulk Rent actions and Quick search commands.
- Tenants, invites (link, QR and PIN), properties and units, leases and agreements, recurring charges, late fees,
  meters, expenses, settlement on move-out, statements, documents and automations.
- Financial-year reports with HRA, income from house property and TDS under section 194-IB, plus CSV export.
- Workspace backup and restore.

### Tenants and staff

- Tenants: Pay (a UPI QR with the amount and note under the code), History with an on-time streak, Lease, Profile, and
  repair requests with photos.
- Staff: Today and Units, for picking up and closing requests.

### Careful with data

- Amounts are read strictly. ₹, Rs and Hindi digits are accepted. Likely typos such as "10.000", "1e5", "5000 6000"
  or paise are refused with a clear message rather than guessed.
- Mobile numbers and UPI IDs are checked when they're entered, and again when they go into WhatsApp, call and UPI
  links.
- UTRs are compared without spaces or hyphens. A UTR already used on another payment needs a second look.
- Tenancy, payment, expense, meter-reading and recurring-expense dates have to fall within sensible limits.
- A second property, unit or tenant with the same name is flagged, with "Add anyway" (or "Save anyway" from the
  Outbox) when it really is a different one. An unusual rent or deposit needs a second tap.
- Editing follows the same rules as adding. Invisible characters are removed from names and notes, and a mistyped
  link shows "not found" instead of an error.
- Restoring a backup checks its dates, text and UPI ID before importing anything.

### Everyone

- Installable app (PWA) with an offline outbox, background sync, share target, push notifications and small updates.
- iOS-style motion: direction-aware screen transitions, sheets that follow the finger, and springy presses and
  switches. Lite mode and reduced motion are respected.
- Side navigation rail and two columns on every screen on tablets and laptops, with 40px+ touch targets on phones.
- English and Hindi throughout, server messages included.

### Platform

- Hono API bundled with esbuild into one Vercel function (Build Output API v3), with security headers, a CSRF guard,
  `__Host-` session cookies, rate limits and idempotent offline writes.
- Postgres through Drizzle ORM and postgres.js on the transaction pooler. Money rules are enforced by triggers,
  unique keys prevent duplicate properties, units and active tenancies, and row level security is on for every table.
- A single initial migration creates the whole schema.
- `/api/health` checks the database and reports the running version. `npm run doctor`, `npm run smoke`,
  `npm run backup` and `npm run reset-link` cover operations. CI runs the typecheck, the tests and the Vercel build.
