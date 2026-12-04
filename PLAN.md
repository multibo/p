# Daily rent collection upgrade

1. **Done** — Follow-up storage: `collection_notes` table (Supabase migration with row level security), backup/restore support.
2. **Done** — Follow-up API: log promise / call / no answer / visit / note / snooze per month, delete, bulk log, bulk "reminded"; follow-up summary on `/api/ledger`; `round` counts on `/api/dashboard`.
3. **Done** — Collection round API (`/api/collections/round`): today's queue ordered by urgency, on-hold list, today's work summary.
4. **Done** — Collection round screen at `/collect` (call, WhatsApp, record payment, promise, later, skip, shareable end-of-day summary).
5. **Done** — Follow-up components: `FollowBadge`, `LogFollowUpSheet`, `FollowUpSection` (screens/owner/FollowUps.tsx).
6. **Next** — Rent screen: "Start collection round" card, follow-up badges on ledger lines, multi-select with bulk Remind / Promise / Later / Record.
7. **Next** — Charge sheet: add `FollowUpSection`; use `smartReminder` text for WhatsApp.
8. **Next** — Owner Home: "Collect today" card from `dashboard.round` (count, missed promises).
9. **Next** — Hindi strings for the new text in `src/i18n/hi.json`; unit tests for `domain/collections.ts` (summarize, buildRound) and API tests for the new routes.
10. **Next** — Bulk "mark paid" (cash) for selected months, and late-fee waive in bulk.
