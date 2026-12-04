# Deploy pOS to Vercel and Supabase

This project is deployed on **Vercel** with **Supabase Postgres**. The Vercel build creates one
Node.js API function and a static PWA; it does not require D1, Cloudflare, or another database.

## 1. Supabase setup

1. Create or select a Supabase project.
2. In Supabase, open **Project Settings -> Database -> Connection string**.
3. Copy the **pooling / Supavisor** URI using transaction mode, port `6543`, for
   `DATABASE_URL`.
4. Optionally copy the direct URI, port `5432`, for `DATABASE_URL_UNPOOLED`.
5. Do not expose either database URI in the client or commit it to Git.

Apply the SQL migrations from the repository:

```bash
cp .env.example .env.local
# Set DATABASE_URL and, when available, DATABASE_URL_UNPOOLED in .env.local
npm ci
npm run db:migrate
npm run db:status
npm run backup
```

The migration command applies every SQL file in `supabase/migrations/` that has not already
been recorded. `supabase db push` is also valid if the Supabase CLI is used. Run migrations
before deploying a schema-dependent build.

## 2. Vercel project setup

1. Import `multibo/p` in Vercel.
2. Keep these project settings:

   - Framework preset: **Other**
   - Root directory: repository root
   - Install command: `npm ci`
   - Build command: `npm run build:vercel`

3. Set **Node.js 22.x** or the version in `.nvmrc` for project builds. The API runtime is
   generated as Node.js 24 by `scripts/vercel-output.mjs`.
4. Deployments can use Preview and Production environments separately. Production is the
   environment used for the production domain.

The repository already contains `vercel.json` and `scripts/vercel-output.mjs`. The build
script outputs:

- static PWA files in Vercel's CDN
- one Hono API function at `/api/*`
- link-preview responses for `/`, `/join/*`, `/verify/*`, and `/u/*`
- a daily cron at `00:30 UTC` (`06:00 IST`)

## 3. Required environment variables

Set these in **Vercel -> Project -> Settings -> Environment Variables**:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Supabase pooled Postgres URI, transaction mode, port `6543` |
| `DATABASE_URL_UNPOOLED` | Recommended | Direct Supabase URI, port `5432`, for migrations and backups |
| `APP_URL` | Yes | Public HTTPS origin, for example `https://app.example.com` |
| `CRON_SECRET` | Yes | Random secret used to authorize `/api/cron/daily` |

Generate `CRON_SECRET` with:

```bash
openssl rand -hex 32
```

Set `APP_URL` separately for Preview deployments if previews need correct absolute preview
URLs. Vercel will use the request origin when `APP_URL` is omitted, but an explicit production
origin is strongly recommended.

For each variable, select at least the **Production** environment. Add **Preview** where
appropriate.

## 4. Optional environment variables

| Variable | Purpose |
| --- | --- |
| `SIGNING_SECRET` | Signs photo URLs. Generated and stored in the database when omitted |
| `DATABASE_POOL_MAX` | Maximum postgres.js pool size for a function instance; default `5` |
| `SUPABASE_URL` | Optional Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Optional browser-safe Supabase publishable key |
| `SUPABASE_SECRET_KEY` | Optional server-only Supabase secret key; never expose this in the browser or Git |
| `SUPABASE_JWKS_URL` | Optional Supabase JWKS endpoint for validating Supabase-issued tokens |
| `RESEND_API_KEY` | Resend API key for password-reset email |
| `EMAIL_FROM` | Verified sender such as `pOS <rent@example.com>` |
| `SIGNUPS` | Set to `closed` to require an invite for account creation |
| `VAPID_PUBLIC_KEY` | Web-push public key |
| `VAPID_PRIVATE_KEY` | Web-push private key |
| `AI_GATEWAY_API_KEY` | AI Gateway key if not using Vercel OIDC |
| `AI_MODEL` | Default text model |
| `AI_TIMEOUT_MS` | AI request timeout |
| `ASSISTANT_AI` | Set `off` to disable assistant AI |
| `ASSISTANT_AI_MODEL` | Assistant model |
| `PROOF_AI`, `BILL_AI`, `METER_AI` | Set `off` to disable individual AI features |
| `PROOF_AI_MODEL`, `BILL_AI_MODEL`, `METER_AI_MODEL` | Feature-specific models |
| `FUNCTION_REGION` | Build-time Vercel region, for example `bom1` |
| `FUNCTION_MAX_DURATION` | API function maximum seconds; default `60` |
| `CRON_SCHEDULE` | Build-time cron schedule in UTC; default `30 0 * * *` |

When deploying on Vercel, AI Gateway requests can authenticate with the deployment OIDC token;
`AI_GATEWAY_API_KEY` is optional in that mode.

## 5. Custom domain and DNS

1. Add the custom domain in **Vercel -> Project -> Settings -> Domains**.
2. Follow Vercel's DNS instructions.
3. Set `APP_URL` to the final HTTPS canonical origin.
4. Redeploy after changing `APP_URL`, because preview tags and links consume it at runtime.
5. Verify HTTPS and redirect behavior from the final domain.

## 6. Pre-deploy verification

Run locally:

```bash
npm run deploy:check
```

This runs:

- TypeScript validation
- Prettier validation
- 236 or more unit/API tests
- Vite production build
- Vercel Build Output generation

Before approving a production deployment, confirm:

- `npm run db:status` shows no pending migrations.
- `npm run smoke -- https://<production-domain>` passes against the deployed app.
- Signup, sign-in, invite, payment, and receipt flows work.
- The domain and `APP_URL` are identical.
- Supabase RLS and migration checks are applied.

The read-only smoke command is safe for production. A write smoke test may create a throwaway
user and is therefore only for local or staging:

```bash
npm run smoke -- http://localhost:8787 --write
```

## 7. Deploy

From a linked Vercel project:

```bash
npm run deploy:check
vercel deploy --prod
```

Or push to `main`; Vercel Git integration will build the commit if the project is connected.
GitHub Actions also verifies every push and pull request.

After deployment:

```bash
npm run smoke -- https://<production-domain>
```

Then inspect Vercel Runtime Logs and verify the `CRON_SECRET`-protected daily cron.

## 8. Rollback

1. Open **Vercel -> Deployments**.
2. Select the last known-good deployment.
3. Use **Promote to Production** or redeploy that commit.
4. Database migrations are not automatically rolled back. If a migration was incompatible,
   restore the prior migration through a reviewed SQL patch and retain database backups.

## 9. Troubleshooting

- **Build fails with a missing database setting:** database variables are runtime variables;
  migrations and smoke tests need `DATABASE_URL`, but ordinary PWA builds do not.
- **Database connections exhaust:** use the Supavisor pooled URI on port `6543`, not a direct
  URI on port `5432`, and reduce `DATABASE_POOL_MAX`.
- **Daily cron returns 401:** verify `CRON_SECRET` in Vercel and redeploy the cron build.
- **Link previews show the wrong domain:** set `APP_URL` to the canonical HTTPS origin and
  redeploy.
- **Password reset email is unavailable:** configure `RESEND_API_KEY` and a verified
  `EMAIL_FROM`.
- **CSP blocks a browser resource:** add only the specific resource origin to
  `vercel-headers.json`; do not broadly disable CSP.
