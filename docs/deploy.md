# Deploying pOS 1.0.0 on Vercel with Supabase

pOS runs as one Vercel project: the React app is served from Vercel's CDN and a single Node.js function
(`worker/vercel.ts`) answers the API, link previews and the daily cron. All data, including attached photos, lives in a
Supabase Postgres database. Nothing else is needed.

## 1. Create the Supabase project

1. Create a project at [supabase.com](https://supabase.com). Pick the region nearest your users (for India:
   `ap-south-1`, Mumbai).
2. Open **Project Settings → Database → Connection string** and copy two URIs:
   - **Transaction pooler** (port `6543`): this is `DATABASE_URL`, used by the app on Vercel.
   - **Session pooler** or **Direct connection** (port `5432`): this is `DATABASE_URL_UNPOOLED`, used by migrations,
     backups and other scripts.
3. pOS does not use Supabase's Data API (REST/GraphQL), Auth or Storage. Every table has row level security on with
   no policies, and the `anon` / `authenticated` roles have no grants, so the anon key exposes nothing. You can also
   turn the Data API off under **Project Settings → Data API**.

## 2. Apply the migrations

```bash
cp .env.example .env.local     # then fill in DATABASE_URL and DATABASE_URL_UNPOOLED
npm ci
npm run db:migrate             # applies supabase/migrations/*.sql once each
npm run db:status              # lists every migration and whether it is applied
```

`supabase db push` (Supabase CLI, after `supabase link --project-ref <ref>`; `supabase/config.toml` is already in
the repo) applies the same files; the two methods agree on what is already applied.

## 3. Create the Vercel project

1. Import the Git repository in Vercel. `vercel.json` already sets the install command (`npm ci`) and the build
   command (`npm run build:vercel`). Leave the framework preset on **Other**.
2. Add the environment variables (**Project Settings → Environment Variables**) for Production (and Preview if you
   use preview deployments with a separate database):

   | Name | Required | Notes |
   | --- | --- | --- |
   | `DATABASE_URL` | yes | Supabase transaction pooler URI (port 6543) |
   | `CRON_SECRET` | yes | `openssl rand -hex 32`; Vercel Cron sends it to `/api/cron/daily` |
   | `APP_URL` | recommended | e.g. `https://pos.example.com`, used in invite, receipt and reset links |
   | `FUNCTION_REGION` | recommended | Vercel region next to the database, e.g. `bom1` for Mumbai |
   | `RESEND_API_KEY`, `EMAIL_FROM` | optional | "Forgot password?" emails |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | optional | push keys (generated automatically if unset) |
   | `AI_GATEWAY_API_KEY` | optional | only outside Vercel; on Vercel the AI Gateway uses the deployment's OIDC token |
   | `VITE_CONTACT_EMAIL` | optional | contact address on /privacy and /terms |

   The **Supabase integration** from the Vercel Marketplace works too: it sets `POSTGRES_URL` and
   `POSTGRES_URL_NON_POOLING`, which pOS reads when `DATABASE_URL` is not set.
3. Deploy. The build writes `.vercel/output` (Vercel Build Output API v3, `scripts/vercel-output.mjs`): static files,
   the API function with the region and maximum duration you set, the routes and the daily cron at 00:30 UTC
   (06:00 IST).

## 4. Check the deployment

```bash
vercel env pull .env.local     # production settings, to check them locally
npm run doctor                 # settings, database reachability, pending migrations
npm run smoke -- https://your-app.vercel.app
```

The smoke test is read-only: health (it prints the version the deployment runs, `1.0.0`), the app shell and its
security headers, link previews, the manifest, the service worker cache rules and the CSRF guard. You can also open
`https://your-app/api/health` directly: `{"ok":true,"db":true,"version":"1.0.0"}`.

## Notes

- **AI features.** On Vercel, the photo readers (payment screenshots, meters, bills) and the assistant use the
  Vercel AI Gateway with no key to manage. Turn them off with `AI=off`. With no AI configured, people type the
  details in and the assistant uses its built-in templates.
- **Daily cycle.** Vercel Cron calls `GET /api/cron/daily`. Workspaces run three at a time (`DAILY_CONCURRENCY`).
  With many workspaces, raise `FUNCTION_MAX_DURATION` (up to 300 seconds on Hobby with Fluid compute). Re-run one
  workspace by hand:
  `curl -H "Authorization: Bearer $CRON_SECRET" "https://your-app/api/cron/daily?owner=<id>"`.
- **Backups.** `npm run backup` writes the whole database to `backups/` (sign-in data included, so store it
  encrypted). Owners can also download their own workspace in the app (More → Backup & restore).
- **Locked-out owner without email set up:** `npm run reset-link -- owner@example.com` prints a one-time reset link.
- **Custom domain.** Add it in Vercel, then set `APP_URL` to it and redeploy, so share links and link-preview images
  use the domain.

## Production checklist

Supabase

- [ ] Project in the region nearest your users, on a plan with daily backups (Pro adds point-in-time recovery).
- [ ] `npm run db:status` shows every migration applied.
- [ ] **Project Settings → Data API** turned off, or left on knowing the anon key can read nothing (RLS on, no grants).
- [ ] **Database → Settings → SSL enforcement** on (pOS always connects with TLS).
- [ ] Optional: **Network restrictions** limited to what needs direct access. Vercel functions don't have fixed IPs
      unless you use Vercel Secure Compute, so leave the pooler reachable for them.
- [ ] The database password is long and random, and only stored in Vercel and your password manager.

Vercel

- [ ] Production variables set: `DATABASE_URL` (port 6543), `CRON_SECRET` (32+ random bytes), `APP_URL` (your
      domain), `FUNCTION_REGION` (next to the database). Run `vercel env pull .env.local && npm run doctor`.
- [ ] Preview deployments use a separate database (a second Supabase project or a branch), or none, never production.
- [ ] Custom domain added, `APP_URL` set to it, redeployed.
- [ ] **Cron Jobs** shows `/api/cron/daily`. After the first night, its log shows a 200.
- [ ] `SIGNUPS=closed` if only you (and the people you invite) should use this deployment.
- [ ] Optional: `RESEND_API_KEY` and `EMAIL_FROM` (with the sending domain verified in Resend) for password-reset
      emails; `VITE_CONTACT_EMAIL` for the privacy and terms pages.

After every deploy

- [ ] `npm run smoke -- https://your-domain` passes and reports the expected version.
- [ ] An uptime monitor watches `https://your-domain/api/health` (it answers 503 when Postgres is unreachable).

## Updating and rolling back

- **Order:** apply migrations first (`npm run db:migrate`), then deploy the code. Keep each migration compatible
  with the release still running (CONTRIBUTING.md), so there is no downtime window.
- **Rollback:** in Vercel, promote the previous deployment (**Deployments → … → Promote to Production**). Migrations
  are not rolled back, which is why they have to stay compatible with the release before them.
- **Restore data:** Supabase's backups restore the whole database in place. `npm run backup -- --restore <file> --yes`
  loads a backup made with `npm run backup` into an empty, migrated database (a new Supabase project, for example).
