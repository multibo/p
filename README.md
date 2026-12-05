# pOS — Property Operating System

Rent collection, tenant management, UPI payment confirmation, repairs, receipts and daily operations for property
owners, their staff and their tenants in India. An installable web app (PWA) that works offline, takes payment
screenshots shared from WhatsApp or UPI apps, sends push notifications and speaks English and Hindi.

**Version:** 1.0.0. **Hosting:** Vercel (static app + one Node.js function + daily cron). **Database:** Supabase Postgres.

## What's in 1.0.0

- **Rent and UPI payments.** Monthly charges, UPI payment confirmation, payment QR codes with the amount and note
  under the code, UPI requests for any month that's due, receipts shared on WhatsApp, multi-month payments.
- **Payment screenshot scanning.** Share a screenshot from WhatsApp or a UPI app; the amount, date, payer and UTR
  fill in as the AI reads them. Meter photos and bills work the same way. Every scan has a type-it-in fallback.
- **Owner Home** in three foldable bands (Needs you now, This month, Insights) with a 7-day week strip.
- **Rent calendar** (`/rent/calendar`): every due date and promised payment for the month, by status, with keyboard
  navigation on computers.
- **Collections.** Daily collection round, promises and follow-ups, on-time score and streak (owners on the tenant's
  page, tenants on History), smart WhatsApp reminders, bulk Rent actions and Quick search commands.
- **Operations.** Repair requests with photos, staff Today and Units screens, expenses, meters, recurring charges,
  leases and agreements, settlement on move-out, statements, documents, automations.
- **Reports and tax.** Financial-year reports with HRA, income from house property and TDS under 194-IB, CSV export.
- **Installable and offline.** PWA with an offline outbox, background sync, share target, push notifications and
  small updates; a side rail and two-column Home, Rent and Reports on laptops and tablets; English and Hindi.

Release notes live in [CHANGELOG.md](CHANGELOG.md) and, for people using the app, on the What's new screen
(`src/lib/releases.ts`).

## Technologies

- **Frontend:** React 19, React Router 7, Vite 7, vite-plugin-pwa (Workbox) for offline use, share target, push and
  background sync. PDFs (receipts, agreements, statements, reports) are drawn on the phone with pdf-lib.
- **API:** Hono on Node.js, bundled with esbuild into one Vercel function (Build Output API v3).
- **Database:** Supabase Postgres through Drizzle ORM and postgres.js (transaction pooler, no prepared statements).
  Money invariants are enforced by Postgres triggers; every table has row level security on and no Data API access.
- **AI (optional):** Vercel AI Gateway (OpenAI-compatible) for reading payment screenshots, meter photos and bills,
  and for the assistant. Everything has a non-AI fallback.
- **Email (optional):** Resend, for password-reset emails.
- **Tests:** `node:test` with Node's built-in TypeScript support; API tests run against PGlite (real Postgres in
  WebAssembly), so no database server is needed.

## Run it locally

Requires Node.js 22.18+ (24 recommended, see `.nvmrc`).

```bash
npm ci
npm run dev:api     # API on http://localhost:8787; uses a local PGlite database in .pglite/ unless DATABASE_URL is set
npm run dev         # the app with hot reload on http://localhost:5173 (sends /api to :8787)
```

Or build once and serve everything the way Vercel does: `npm run preview` (http://localhost:8787).

To use a Supabase database locally, copy `.env.example` to `.env.local`, fill in `DATABASE_URL`, and run
`npm run db:migrate`.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `npm run dev:api` | app with hot reload / local API server |
| `npm run build` | static app in `dist/` |
| `npm run build:vercel` | `dist/` plus `.vercel/output` (what Vercel runs) |
| `npm test` | unit and API tests (`npm run test:unit` for the fast ones) |
| `npm run typecheck` | TypeScript check of app, API, shared code and tests |
| `npm run db:generate` | new Drizzle migration from `worker/db/schema.ts`, copied to `supabase/migrations/` |
| `npm run db:migrate` / `db:status` | apply / list migrations on `DATABASE_URL` |
| `npm run doctor` | checks settings, database and pending migrations |
| `npm run smoke -- <url>` | read-only checks against a running deployment |
| `npm run backup` | full database backup to `backups/` (`--restore <file> --yes` to load one) |
| `npm run reset-link -- <email>` | one-time password reset link for a locked-out account |
| `npm run android:config` | Trusted Web Activity config for a Play Store build |

## Deploying

See [docs/deploy.md](docs/deploy.md): create the Supabase project, run the migrations, import the repo in Vercel,
set `DATABASE_URL`, `CRON_SECRET`, `APP_URL` and `FUNCTION_REGION`, deploy, then run `npm run doctor` and
`npm run smoke -- <url>`. The guide ends with a production checklist.

## Contributing

Conventions, the migration workflow and the release process are in [CONTRIBUTING.md](CONTRIBUTING.md). CI
(`.github/workflows/ci.yml`) runs the typecheck, the tests and the Vercel build on every push and pull request.

## Project layout

```
index.html, public/         app shell, icons, share images, service-worker helpers (public/sw/)
src/                        React app: screens by role (owner, tenant, staff, tools, shared, public), lib/, styles/
shared/                     code used by both app and server (PDF builders, insights, assistant templates, login key)
worker/vercel.ts            the Vercel function entry: API, link previews, cron
worker/server/              Hono routes (*Routes.ts), core/ (auth, AI, mail, push, rate limits), domain/ (business logic)
worker/db/                  Drizzle schema and the Postgres client
drizzle/ → supabase/migrations/   generated migrations (with snapshots) → flat SQL files that are applied
supabase/config.toml        Supabase CLI settings (only for `supabase link` / `supabase db push`)
scripts/                    build output, local server, migrations, doctor, smoke, backup, tooling
tests/                      unit/ and api/ tests, helpers/ (PGlite test database)
```

## Roles & screens

| Role   | Primary screens |
|--------|-----------------|
| Owner  | Home, Rent, Rent calendar, Collection round, Tenants, Invites, Settlement, Backup |
| Tenant | Home, Pay, History, Lease, Profile |
| Staff  | Today, Units |
| Tools  | Meters, Reports, Documents, QR codes, Statements, Automations |
| Shared | Requests, Expenses, Notifications, Settings, Outbox |
