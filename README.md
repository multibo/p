# pOS — rent, tenants and UPI payments

An installable PWA for property owners in India: monthly rent, UPI payment confirmation, receipts, maintenance requests, expenses, meters, leases and reports, for owner, tenant and staff roles.

## Technologies
React 19 + Vite (PWA), Hono API on a single Vercel Node function, Supabase Postgres via Drizzle ORM, Vercel Cron for the daily rent cycle.

## Run locally
```
npm ci
npm run dev:api      # API on :8787 (uses local PGlite when DATABASE_URL is empty)
npm run dev          # app on :5173, proxies /api
```
Sign up, choose "demo data" during onboarding to explore. Set `DATABASE_URL` (Supabase pooled URL) to use Supabase; `npm run db:migrate` applies migrations. Deploy with `vercel deploy --prod`.

## Deploy

- Read [docs/deploy.md](docs/deploy.md) for the complete Supabase and Vercel setup.
- Run `npm run deploy:check` before every production deployment.
- Pushes to `main` run the GitHub Actions verification workflow.

## Roadmap
See PLAN.md — Rent screen bulk actions and follow-up badges, follow-ups in the charge sheet, a "Collect today" card on Home, Hindi strings and tests for the collection features.
