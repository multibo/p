# pOS — Property Operating System

pOS runs rental properties in India. Owners use it to collect rent, confirm UPI payments, look after tenants and
repairs, and send receipts. It's an installable web app (PWA) that works offline, reads payment screenshots shared from
WhatsApp or UPI apps, sends push notifications, and is available in English and Hindi.

- **Version:** 1.0.0
- **Hosting:** Vercel (static app on the CDN, one Node.js function, a daily cron)
- **Database:** Postgres (Supabase recommended)
- **License:** private

## Features

| Area | What you get |
| --- | --- |
| Rent and UPI | Monthly charges, UPI payment confirmation, QR codes with the amount and note, UPI requests for any month that's due, multi-month payments, receipts shared on WhatsApp |
| Scanning | Payment screenshots, meter photos and bills fill their forms as they are read; typing the details in always works |
| Collections | Owner Home in three bands (Needs you now, This month, Insights), a rent calendar, a daily collection round, promises and follow-ups, on-time score and streak, smart WhatsApp reminders, bulk actions |
| Operations | Properties and units, tenants and invites (link, QR, PIN), leases and agreements, recurring charges, late fees, meters, expenses, repair requests with photos, settlement on move-out |
| Reports and tax | Financial-year reports with HRA, income from house property and TDS under section 194-IB, statements, documents and CSV export |
| Data safety | Strict checks on amounts, phone numbers, UPI IDs, UTRs and dates; duplicate payment, tenant, unit and property warnings; money rules enforced in Postgres; workspace backup and restore |
| Everywhere | Offline outbox with background sync, share target, push notifications, side rail and two-column layouts on tablets and laptops, English and Hindi |

There are three roles:

| Role | Main screens |
| --- | --- |
| Owner | Home, Rent, Rent calendar, Collection round, Tenants, Invites, Settlement, Backup, Tools (Meters, Reports, Documents, QR codes, Statements, Automations) |
| Tenant | Home, Pay, History, Lease, Profile |
| Staff | Today, Units |

Requests, Expenses, Notifications, Settings and Outbox are available to every role.

## Tech stack

- **App:** React 19, React Router 7, Vite 7 and vite-plugin-pwa (Workbox). PDFs are drawn in the browser with pdf-lib.
- **API:** Hono on Node.js, bundled by esbuild into a single Vercel function (Build Output API v3).
- **Database:** Postgres through Drizzle ORM and postgres.js. It works on the transaction pooler and doesn't use
  prepared statements. Postgres triggers enforce the money rules, and every table has row level security turned on.
- **AI (optional):** Vercel AI Gateway, or any OpenAI-compatible endpoint, for scanning and the assistant.
- **Email (optional):** Resend, for password-reset emails.
- **Tests:** `node:test` with Node's built-in TypeScript support. API tests run against PGlite (Postgres in
  WebAssembly), so you don't need a database server.

## Quick start

You need Node.js 24 (see `.nvmrc`). Node 22.18 or newer also works.

```bash
npm ci
npm run dev:api   # API on http://localhost:8787 with a local PGlite database in .pglite/
npm run dev       # app with hot reload on http://localhost:5173 (sends /api to :8787)
```

Open http://localhost:5173 and create an owner account. To run the production build locally, the same way Vercel
serves it, run `npm run preview` (http://localhost:8787).

To work against a real Postgres database, copy `.env.example` to `.env.local`, set `DATABASE_URL`, then run
`npm run db:migrate`.

## Deploy to Vercel

1. Create a Postgres database (Supabase) and run `npm run db:migrate` against it.
2. Import the repository in Vercel. `vercel.json` already sets the install and build commands, the security headers
   and the framework preset (Other).
3. Set `DATABASE_URL`, `CRON_SECRET`, `APP_URL` and `FUNCTION_REGION`, then deploy.
4. Run `npm run doctor` and `npm run smoke -- https://your-domain`.

[docs/deploy.md](docs/deploy.md) has the full guide and a production checklist.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | app with hot reload |
| `npm run dev:api` | local API server, link previews and the built app |
| `npm run preview` | production build served locally |
| `npm run build` | static app in `dist/` |
| `npm run build:vercel` | `dist/` plus `.vercel/output` (what Vercel deploys) |
| `npm test` | unit and API tests (`npm run test:unit` runs the fast ones only) |
| `npm run typecheck` | TypeScript check of the app, API, shared code and tests |
| `npm run db:generate` | new migration from `worker/db/schema.ts` |
| `npm run db:migrate` / `npm run db:status` | apply / list migrations on `DATABASE_URL` |
| `npm run doctor` | checks settings, the database and pending migrations |
| `npm run smoke -- <url>` | read-only checks against a deployment |
| `npm run backup` | full database backup to `backups/` (`--restore <file> --yes` loads one) |
| `npm run reset-link -- <email>` | one-time password reset link for a locked-out account |
| `npm run og-images` | regenerates the link-preview images in `public/img/` |
| `npm run android:config` | Trusted Web Activity settings for a Play Store build |

## Project layout

```
index.html, public/       app shell, icons, share images, service-worker helpers (public/sw/)
src/                      React app
  screens/                screens by role: owner, tenant, staff, tools, shared, auth, public
  components/             shared UI (kit.tsx holds the building blocks)
  lib/                    API client, auth, i18n, offline sync, sharing, UI behaviour
  styles/                 global.css and the stylesheets it imports, plus one per screen group
  i18n/hi.json            Hindi translations
shared/                   code used by both app and API: validation, PDF builders, insights, assistant templates
worker/
  vercel.ts               the Vercel function: API, link previews, daily cron
  server/                 Hono routes (*Routes.ts), core/ (auth, AI, mail, push, rate limits), domain/ (business logic)
  db/                     Drizzle schema and the Postgres client
drizzle/                  generated migrations with their snapshots
supabase/migrations/      the same migrations as flat SQL files, which db:migrate and `supabase db push` apply
scripts/                  build output, local server, migrations, doctor, smoke, backup
tests/                    unit/, api/ and helpers/ (PGlite test database)
docs/                     deployment guide and architecture notes
```

## More documentation

- [docs/deploy.md](docs/deploy.md): deploying to Vercel and Supabase, with the production checklist
- [docs/architecture.md](docs/architecture.md): how the app, API, database and layout fit together
- [CONTRIBUTING.md](CONTRIBUTING.md): conventions, migrations and releases
- [CHANGELOG.md](CHANGELOG.md): release notes
