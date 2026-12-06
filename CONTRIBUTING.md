# Contributing to pOS

## Setup

```bash
nvm use            # Node 24 (.nvmrc); 22.18+ also works
npm ci
npm run dev:api    # API on :8787 with a local PGlite database (.pglite/), migrations applied on start
npm run dev        # app on :5173, /api proxied to :8787
```

Run `npm run typecheck` and `npm test` before opening a pull request. CI runs both, plus `npm run build:vercel`.

[docs/architecture.md](docs/architecture.md) explains how the app, API, database and styles fit together.

## Conventions

- **Settings** are environment variables. Read them with `env("NAME")` from `worker/server/core/bindings.ts`, never
  through `process.env` directly. Document every new one in `.env.example`, and if it matters for deploying, in
  `docs/deploy.md` and `scripts/doctor.mjs` too. Never commit real values.
- **Money** is stored as whole rupees in `integer` columns. The Postgres triggers in the initial migration are the
  source of truth for the money and meter rules, so don't move them into application code.
- **Input** is read with the validators in `shared/validate.ts` (amounts, phones, UPI IDs, UTRs, ids, text, dates),
  never with inline `Number()` or one-off regexes.
- **Database access** goes through `db` from `worker/db/index.ts`. Use `transaction()` or `db.batch()` for writes that
  have to succeed together, and call `lockRows()` before changing money rows that concurrent requests could touch.
- **Routes** go in `worker/server/*Routes.ts`, business logic in `worker/server/domain/`, and code shared by the app
  and server in `shared/`. Every mutation passes the CSRF guard; the app's API client sets the header for you.
- **Text** shown in the app goes through `t()`. Add the Hindi translation to `src/i18n/hi.json` with the same
  `{placeholders}`. Every fixed server error message needs a Hindi entry too (`tests/unit/i18n.test.ts` checks this).
- **Styles** go in the sheets described in docs/architecture.md: layout rules in `wide.css`, screen-specific rules in
  that screen group's sheet.
- **Dependencies**: everything the code imports has to be declared in `package.json`
  (`tests/unit/dependencies.test.ts` checks this). Commit `package-lock.json`.
- **Tests**: unit tests go in `tests/unit/`, and API tests against PGlite go in `tests/api/`. `tests/helpers/app.ts`
  starts the app on a fresh database.

## Database migrations

Migrations are generated from `worker/db/schema.ts` with Drizzle, then applied as flat SQL files from
`supabase/migrations/`.

1. Change `worker/db/schema.ts`.
2. Run `npm run db:generate`. It writes `drizzle/<timestamp>_<name>/` (the SQL and a snapshot) and copies the SQL to
   `supabase/migrations/<timestamp>_<name>.sql`.
3. Every new table needs `ALTER TABLE "<name>" ENABLE ROW LEVEL SECURITY;` in its migration, as in the initial one.
   For hand-written SQL (triggers, data changes), start from an empty migration with
   `npx drizzle-kit generate --config drizzle/drizzle.config.ts --custom --name <verb_noun>`, then run
   `npm run db:sync`.
4. Commit both the `drizzle/` folder and the `supabase/migrations/` file. Once a migration has been applied to
   production, don't edit it. Add a new one instead.
5. Apply migrations with `npm run db:migrate` (or `supabase db push`) **before** deploying code that depends on them.
   Keep each migration compatible with the code that's still running: add columns first, and drop them a release
   later.

## Releasing

1. Bump `version` in `package.json` and `package-lock.json`. `npm version <x.y.z> --no-git-tag-version` does both.
   Bump the patch number for fixes, minor for features and major for breaking changes.
2. Add the release to the top of `RELEASES` in `src/lib/releases.ts` (it feeds the What's new screen and the one-time
   Home card), with Hindi translations of each item's title and text in `src/i18n/hi.json`.
3. Add a section to `CHANGELOG.md`.
4. Apply pending migrations to production (`npm run db:status`, then `npm run db:migrate`).
5. Merge to `main`, and Vercel builds and deploys. Then run `npm run smoke -- https://<your-domain>` and check that it
   reports the new version.
