# Contributing to pOS

## Setup

```bash
nvm use            # Node 24 (.nvmrc); 22.18+ also works
npm ci
npm run dev:api    # API on :8787 with a local PGlite database (.pglite/), migrations applied on start
npm run dev        # app on :5173, /api proxied to :8787
```

Before opening a pull request run `npm run typecheck` and `npm test`. CI runs both, plus `npm run build:vercel`.

## Conventions

- **Settings** are environment variables, read with `env("NAME")` from `worker/server/core/bindings.ts`, never
  `process.env` directly. Document every new one in `.env.example` and, if it matters for a deploy, in
  `docs/deploy.md` and `scripts/doctor.mjs`. Never commit real values.
- **Money** is whole rupees in `integer` columns. The Postgres triggers in the initial migration are the source of
  truth for money and meter invariants; don't duplicate them in application code only.
- **Database access** goes through `db` from `worker/db/index.ts`. Use `transaction()` or `db.batch()` for writes
  that must succeed together, and `lockRows()` before changing money rows that concurrent requests could touch.
- **Routes** live in `worker/server/*Routes.ts`, business logic in `worker/server/domain/`, shared app/server code in
  `shared/`. Every mutation goes through the CSRF guard (the app's API client sets the header for you).
- **Text in the app** goes through `t()`; add the Hindi translation to `src/i18n/hi.json` with the same `{placeholders}`.
- **Dependencies**: everything the code imports must be declared in `package.json` (`tests/unit/dependencies.test.ts`
  checks this). Commit `package-lock.json`.
- **Tests**: unit tests in `tests/unit/`, API tests against PGlite in `tests/api/` (`tests/helpers/app.ts` starts
  the app on a fresh database).

## Database migrations

Migrations are generated from `worker/db/schema.ts` with Drizzle and applied as flat SQL files from
`supabase/migrations/`.

1. Change `worker/db/schema.ts`.
2. `npm run db:generate` writes `drizzle/<timestamp>_<name>/` (SQL and snapshot) and copies the SQL to
   `supabase/migrations/<timestamp>_<name>.sql`.
3. Every new table needs `ALTER TABLE "<name>" ENABLE ROW LEVEL SECURITY;` in its migration, like the initial one.
   Hand-written SQL (triggers, backfills) starts as an empty migration:
   `npx drizzle-kit generate --config drizzle/drizzle.config.ts --custom --name <verb_noun>`, then `npm run db:sync`.
4. Commit both the `drizzle/` folder and the `supabase/migrations/` file. Never edit a migration that has been
   applied to production; add a new one.
5. Apply with `npm run db:migrate` (or `supabase db push`) **before** deploying code that needs the change, and keep
   migrations backwards compatible with the code that is still running (add columns first, drop them a release later).

## Releasing

1. Bump `version` in `package.json` (and `package-lock.json`, `npm version <x.y.z> --no-git-tag-version` does both).
   Patch for fixes, minor for features, major for breaking changes.
2. Add the release at the top of `RELEASES` in `src/lib/releases.ts` (the What's new screen and the one-time Home
   card), with Hindi translations for each item's title and text in `src/i18n/hi.json`.
3. Add a section to `CHANGELOG.md`.
4. Apply pending migrations to production (`npm run db:status`, `npm run db:migrate`).
5. Merge to `main`; Vercel builds and deploys. Then run `npm run smoke -- https://<your-domain>` and check that it
   reports the new version.
