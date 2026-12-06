# Deploying pOS to Vercel

A pOS deployment is a single Vercel project. The React app is served from Vercel's CDN, and one Node.js function
(`worker/vercel.ts`) handles the API, link previews and the daily cron. All data, attached photos included, is stored
in Postgres. This guide uses Supabase, but any Postgres 15+ that Vercel can reach over TLS will work.

## 1. Create the database

1. Create a project at [supabase.com](https://supabase.com) in the region closest to your users. For India that's
   `ap-south-1` (Mumbai).
2. From the project's connection settings, copy two connection strings:
   - **Transaction pooler** (port `6543`) becomes `DATABASE_URL`. The app uses this one on Vercel.
   - **Session pooler** or **direct connection** (port `5432`) becomes `DATABASE_URL_UNPOOLED`. Migrations, backups
     and the other scripts use this one.
3. pOS doesn't use Supabase's Data API, Auth or Storage. Every table has row level security turned on with no
   policies, and the `anon` and `authenticated` roles get no grants, so the anon key can't read anything. You can turn
   the Data API off entirely.

## 2. Create the schema

```bash
cp .env.example .env.local     # fill in DATABASE_URL and DATABASE_URL_UNPOOLED
npm ci
npm run db:migrate             # applies supabase/migrations/*.sql once each
npm run db:status              # every migration should show as applied
```

`supabase db push`, run after `supabase link --project-ref <ref>`, applies the same files. The two tools agree on
which migrations are already applied, so you can use either one.

## 3. Create the Vercel project

1. Import the Git repository in Vercel and leave the framework preset on **Other**. `vercel.json` already sets the
   install command (`npm ci`), the build command (`npm run build:vercel`) and the response headers.
2. Add these environment variables for Production. If you use Preview deployments, give them their own database.

   | Name | Required | Notes |
   | --- | --- | --- |
   | `DATABASE_URL` | yes | transaction pooler URI (port 6543) |
   | `CRON_SECRET` | yes | `openssl rand -hex 32`. Vercel Cron sends it to `/api/cron/daily` |
   | `APP_URL` | recommended | e.g. `https://pos.example.com`. Used in invite, receipt and reset links and in link previews |
   | `FUNCTION_REGION` | recommended | Vercel region next to the database, e.g. `bom1` for Mumbai (read at build time) |
   | `SIGNUPS` | optional | `closed` stops new owner sign-ups. Invited tenants and staff can still join |
   | `RESEND_API_KEY`, `EMAIL_FROM` | optional | emails for "Forgot password?" |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | optional | push keys. Generated and stored in the database if unset |
   | `AI_GATEWAY_API_KEY` | optional | only needed off Vercel. On Vercel, the AI Gateway uses the deployment's OIDC token |
   | `VITE_CONTACT_EMAIL` | optional | contact address shown on /privacy and /terms (read at build time) |

   `.env.example` lists every setting with a description. The Supabase integration from the Vercel Marketplace also
   works: it sets `POSTGRES_URL` and `POSTGRES_URL_NON_POOLING`, and pOS reads those when `DATABASE_URL` isn't set.
3. Deploy. The build writes `.vercel/output` in Vercel's Build Output API v3 format (`scripts/vercel-output.mjs`). It
   contains the static files, the API function with your region and maximum duration, the routes with the response
   headers, and the daily cron (00:30 UTC, which is 06:00 IST).

## 4. Check the deployment

```bash
vercel env pull .env.local     # production settings, for checking them locally
npm run doctor                 # settings, database connection and pending migrations
npm run smoke -- https://your-domain
```

The smoke test doesn't write anything. It checks the health endpoint (and prints the running version), the app shell
and its security headers, link previews, the manifest, the service worker's cache rules and the CSRF guard. You can
also open `https://your-domain/api/health` directly. It should return `{"ok":true,"db":true,"version":"1.0.0"}`.

## Operations

- **AI features.** On Vercel, scanning (payment screenshots, meters, bills) and the assistant go through the Vercel
  AI Gateway with no key to manage. Set `AI=off` to turn them off. Without AI, people type the details in and the
  assistant uses its built-in templates.
- **Daily cycle.** Vercel Cron calls `GET /api/cron/daily`, which processes three workspaces at a time
  (`DAILY_CONCURRENCY`). If you have many workspaces, raise `FUNCTION_MAX_DURATION` (up to 300 seconds with Fluid
  compute). To run one workspace by hand:
  `curl -H "Authorization: Bearer $CRON_SECRET" "https://your-domain/api/cron/daily?owner=<id>"`.
- **Backups.** `npm run backup` writes the whole database to `backups/`. The backup includes sign-in data, so store it
  encrypted. Owners can also download their own workspace in the app (More → Backup & restore).
- **Locked-out owner without email set up.** `npm run reset-link -- owner@example.com` prints a one-time reset link.
- **Custom domain.** Add the domain in Vercel, set `APP_URL` to it and redeploy, so share links and preview images
  use your domain.

## Production checklist

Database

- [ ] The region is close to your users, on a plan with daily backups (point-in-time recovery if you can).
- [ ] `npm run db:status` shows every migration applied.
- [ ] The Data API is off, or left on knowing the anon key can't read anything.
- [ ] SSL enforcement is on (pOS always connects with TLS).
- [ ] The database password is long and random, and stored only in Vercel and your password manager.

Vercel

- [ ] `DATABASE_URL` (port 6543), `CRON_SECRET` (32+ random bytes), `APP_URL` and `FUNCTION_REGION` are set for
      Production, and `vercel env pull .env.local && npm run doctor` passes.
- [ ] Preview deployments use a separate database, or none. Never the production database.
- [ ] The custom domain is added, `APP_URL` points to it, and you've redeployed since.
- [ ] Cron Jobs lists `/api/cron/daily`, and its log shows a 200 after the first night.
- [ ] `SIGNUPS=closed` is set if only you and the people you invite should use the deployment.
- [ ] Optional: `RESEND_API_KEY` and `EMAIL_FROM` (with the sending domain verified) and `VITE_CONTACT_EMAIL`.

After every deploy

- [ ] `npm run smoke -- https://your-domain` passes and reports the expected version.
- [ ] An uptime monitor watches `/api/health`, which returns 503 when the database can't be reached.

## Updates and rollbacks

- **Order.** Apply migrations first (`npm run db:migrate`), then deploy the code. Each migration has to keep working
  with the release that's still running (see CONTRIBUTING.md), so there's no downtime.
- **Rollback.** Promote the previous deployment in Vercel. Migrations aren't rolled back, which is why each one has to
  stay compatible with the release before it.
- **Restoring data.** Your database provider's backups restore the whole database in place.
  `npm run backup -- --restore <file> --yes` loads a backup made with `npm run backup` into an empty database that
  has the migrations applied.
