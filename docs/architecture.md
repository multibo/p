# Architecture

pOS has three parts: a React app, a Hono API and a Postgres database. On Vercel the app is a set of static files and
the API is a single function. Locally, `npm run dev:api` serves both from one Node server, using the same routing.

## Request flow

```
browser ──► Vercel CDN ── static files (dist/), with the `headers` from vercel.json
        │
        └─► api function (worker/vercel.ts)
              /api/*                       Hono API (worker/server/routes.ts and the *Routes.ts files)
              /, /join/<t>, /verify/<c>,   the app shell with per-link preview tags (worker/server/preview.ts)
              /u/<c>
              /api/cron/daily              daily rent cycle, called by Vercel Cron
```

`scripts/vercel-output.mjs` holds the routing: `FUNCTION_ROUTES` lists the paths the function answers. Anything else
that isn't a file falls through to `index.html`, the single-page app. The function sets the page security headers
itself (`PAGE_HEADERS` in `worker/server/preview.ts`), because headers from `vercel.json` don't apply to function
responses. A unit test keeps the two lists identical.

## API

- `worker/server/*Routes.ts`: HTTP routes, grouped by area (auth, payments, billing, leases, tools, documents, exports,
  notifications, collections, proofs, smart features).
- `worker/server/domain/`: business logic (billing, payments, allocation, collections, meters, settlement, reports,
  backup and restore, the daily cycle).
- `worker/server/core/`: cross-cutting code: sessions and passwords, access control, rate limits, CSRF and response
  hardening, idempotent offline writes, AI, mail, Web Push and uploads.
- `shared/`: code used by both the app and the API. That includes the validators (`shared/validate.ts`) for amounts,
  phones, UPI IDs, UTRs, ids, text and dates. Always use these instead of `Number()` or one-off regexes.

Settings are read with `env("NAME")` from `worker/server/core/bindings.ts`. Sessions use `__Host-` cookies, and every
mutation has to carry the app's client header (CSRF guard). Offline writes carry a client key, so a replay from the
outbox is applied only once. Checks that ask the user to confirm (`duplicate_utr`, `possible_duplicate`) are skipped
when a request is a replay, and the Outbox screen offers "Save anyway".

## Database

- The schema is `worker/db/schema.ts` (Drizzle). The client in `worker/db/index.ts` uses postgres.js without prepared
  statements, so it works through a transaction pooler.
- Money is whole rupees in `integer` columns. Postgres triggers (in the hand-written part of the initial migration)
  enforce the money and meter rules: payments can't exceed what a month costs, adjustments keep charges in step, and
  credit balances never go negative. They hold for every code path, including restores and manual SQL. Errors are
  raised as `pos:<reason>`, and the API matches on that text.
- Unique keys stop duplicate property names per owner, duplicate unit labels per property, and more than one active
  tenancy per unit.
- Every table has row level security turned on, and the Supabase API roles get no grants.
- Migrations are written to `drizzle/` and copied as flat SQL files to `supabase/migrations/`, which is what gets
  applied. See CONTRIBUTING.md.

## App

- `src/App.tsx` routes by role: owner, tenant, staff, plus public pages (receipt verification, legal, What's new).
  Screens are loaded lazily.
- `src/lib/sync/` holds the offline outbox, background sync, live updates and the app update flow (the service worker
  runs in "prompt" mode). The service worker helpers in `public/sw/` handle the share target, push and sync.
- Every user-facing string goes through `t()` / `tr()`, and its Hindi translation goes in `src/i18n/hi.json`.
  `tests/unit/i18n.test.ts` fails if a fixed server error message has no Hindi entry.
- Release notes for the What's new screen are in `src/lib/releases.ts`, keyed by the `package.json` version.

## Styles

Styles are plain CSS. `src/styles/global.css` imports the global sheets in cascade order, so a later sheet can
override an earlier one:

| Sheet | Contents |
| --- | --- |
| `base.css` | Inter font, design tokens (colours, radii, type scale), resets, app shell |
| `components.css` | controls, lists, sheets, cards, display options, keyboard focus, top chrome, tour, info and install cards |
| `interactions.css` | effects, motion, gestures, the assistant, touch targets |
| `wide.css` | tablet and desktop layout, then finishing touches for every screen size |
| `physics.css` | iOS-style transitions, springs and wide-screen motion |

The screen sheets `owner.css`, `tenant.css`, `ops.css`, `auth.css`, `public.css` and `quicksearch.css` are loaded by
the screens that use them. A rule that has to beat a lazily loaded sheet starts with `body:has(...)` to gain
specificity.

### Breakpoints

- **Under 768px:** phone layout with the floating capsule tab bar. Every wide-screen rule is inside a
  `min-width: 768px` (or larger) media query, so phones never see it.
- **768px and up (and at least 500px tall):** compact side rail, and every screen has two columns.
- **1024px and up:** wider outer margins and a 16px gap between sections (tablets use 12px, so each column stays
  phone-width).
- **1280px and up:** labelled sidebar.

`RAIL_QUERY` in `App.tsx` (keeps the tab bar visible on detail screens) and `WIDE_QUERY` in `components/kit.tsx`
(docks the Rent charge sheet beside the list) must match the 768px rail query in `wide.css`.

### Two-column layouts

- `<Page wide>` lays out its own columns: `.wide-cols` with two `.wide-col` (Home, Reports, RequestDetail), `.split`
  (Rent) or `.hub-grid` (More).
- Every other `<Page>` gets the `auto-cols` class. From 768px, its direct children flow into two balanced columns, and
  a section is never split across them. `.large-title`, `.pad`, `.chips`, `.seg` and `.empty` span both columns. A
  section with 8 or more rows spans both columns and lays its list out as a grid. A single short section is centred.
  A new screen built as a sequence of `<Section>`s gets this automatically.
- Fixed elements (`.composer`, `.fab`, `.bulk-bar`) have to be direct children of `.page`. Pull to refresh moves the
  page's children with `translate`, which would trap a fixed element nested inside a column.
- Wide-screen motion is at the end of `physics.css`. Anything new must respect Lite mode (`data-perf="lite"`) and
  reduced motion.
