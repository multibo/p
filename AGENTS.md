# Agent notes

- Hosting is **Vercel + Supabase only** (user requirement). Do not move to other platforms.
- `src/` React app (screens per role in `src/screens/{owner,tenant,staff,shared,tools}`, kit components in `src/components/kit.tsx`, styles in `src/styles/`).
- `worker/` API: `worker/vercel.ts` entry, `worker/server/*Routes.ts` route groups registered in `routes.ts`, domain logic in `worker/server/domain/`, schema in `worker/db/schema.ts`.
- Migrations: edit schema, `npx drizzle-kit generate --name x`, append RLS enable + revoke for anon/authenticated, then `node scripts/migrations.mjs` to copy into `supabase/migrations/`.
- New tables owned by a workspace must be added to backup (`exportRoutes.ts`) and restore (`domain/restore.ts`).
- Client requests need the `x-pos-client: 1` header (lib/api.ts adds it). Money is whole rupees; dates are `YYYY-MM-DD` text in IST.
- UI text is English keys passed through `t()`; Hindi in `src/i18n/hi.json` must keep placeholders.
- Collection follow-ups: `worker/server/domain/collections.ts`, `collectionRoutes.ts`, `src/lib/followups.ts`, `src/screens/owner/FollowUps.tsx`, `Round.tsx` (`/collect`). Static routes (`/charges/bulk/...`) are registered before `/charges/:id/...`.
- Remaining work is tracked in PLAN.md.
