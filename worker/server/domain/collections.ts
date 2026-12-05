import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { activityLog, collectionNotes, db, profiles } from "../../db/index.ts";
import { addDays, todayIST } from "../core/util.ts";
import type { LedgerRow } from "./data.ts";

/*
 * Rent collection follow-ups: the log of what happened each time a month's rent was chased (collection_notes), and
 * the daily collection round built from it.
 *
 * Each unpaid month gets a follow-up summary: the newest promise, when to look again, the last contact and the last
 * WhatsApp reminder (reminders are kept in activity_log as "remind" on the charge). Its `state` says where it stands:
 *
 *   broken     a promised date has passed and the promised money hasn't come in
 *   promised   the tenant promised a date that is today or later (`promiseOn` says which)
 *   follow_up  the look-again date has come (today or earlier)
 *   waiting    snoozed or "no answer, try tomorrow": not before `followUpOn`
 *   null       nothing logged that changes when to chase it
 */

export const NOTE_KINDS = [
  "promise",
  "call",
  "no_answer",
  "visit",
  "note",
  "snooze",
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export type FollowState =
  "broken" | "promised" | "follow_up" | "waiting" | null;

export interface FollowUp {
  state: FollowState;
  promiseOn: string | null;
  promiseAmount: number | null;
  followUpOn: string | null;
  lastKind: NoteKind | "remind" | null;
  lastNote: string;
  lastAt: string | null;
  remindedAt: string | null;
  /** Follow-ups logged on this month (not counting reminders). */
  count: number;
  /** Promises made on this month that were missed. */
  broken: number;
}

export interface NoteRow {
  id: number;
  chargeId: number;
  kind: NoteKind;
  note: string;
  promiseOn: string | null;
  promiseAmount: number | null;
  followUpOn: string | null;
  createdAt: string;
  byName: string;
}

type RawNote = typeof collectionNotes.$inferSelect;

/** Notes and reminder times for these charges, newest first. Two queries. */
async function loadRaw(ownerId: string, chargeIds: number[]) {
  if (!chargeIds.length)
    return { notes: [] as RawNote[], reminded: new Map<number, Date>() };
  const [notes, reminds] = await db.batch([
    db
      .select()
      .from(collectionNotes)
      .where(
        and(
          eq(collectionNotes.ownerId, ownerId),
          inArray(collectionNotes.chargeId, chargeIds),
        ),
      )
      .orderBy(desc(collectionNotes.createdAt), desc(collectionNotes.id)),
    db
      .select({ entityId: activityLog.entityId, at: activityLog.createdAt })
      .from(activityLog)
      .where(
        and(
          eq(activityLog.action, "remind"),
          eq(activityLog.entity, "charge"),
          inArray(
            activityLog.entityId,
            chargeIds.map((id) => String(id)),
          ),
        ),
      )
      .orderBy(desc(activityLog.createdAt)),
  ]);
  const reminded = new Map<number, Date>();
  for (const r of reminds) {
    const id = Number(r.entityId);
    if (!reminded.has(id)) reminded.set(id, r.at);
  }
  return { notes, reminded };
}

/** Money paid or reported on this month after `since` (voided and rejected payments don't count). */
function paidSince(row: Pick<LedgerRow, "payments">, since: Date) {
  return row.payments
    .filter(
      (p) =>
        (p.status === "confirmed" || p.status === "pending") &&
        new Date(p.createdAt) >= since,
    )
    .reduce((s, p) => s + p.amount, 0);
}

/** The follow-up summary of one month from its notes (newest first). */
export function summarize(
  row: Pick<LedgerRow, "balance" | "pending" | "payments">,
  notes: RawNote[],
  remindedAt: Date | undefined,
  today = todayIST(),
): FollowUp {
  const promises = notes.filter((n) => n.kind === "promise" && n.promiseOn);
  const latestPromise = promises[0];
  // A promise with no amount is for the whole balance as it stood when it was made, so a part payment since then
  // doesn't keep it (comparing with today's smaller balance would let half the money count as the full promise).
  const kept = (p: RawNote) => {
    const since = paidSince(row, p.createdAt);
    return since >= (p.promiseAmount ?? Math.max(1, row.balance + since));
  };
  const broken = promises.filter(
    (p) => (p.promiseOn as string) < today && !kept(p),
  ).length;
  // The newest row that says when to look again decides it; a promise looks again on its promised date.
  const scheduler = notes.find(
    (n) => n.followUpOn || (n.kind === "promise" && n.promiseOn),
  );
  const followUpOn = scheduler
    ? (scheduler.followUpOn ?? scheduler.promiseOn)
    : null;
  const last = notes[0];
  const lastIsRemind = !!remindedAt && (!last || remindedAt > last.createdAt);

  let state: FollowState = null;
  if (row.balance > 0 && row.pending === 0) {
    const promiseLive =
      !!latestPromise && scheduler === latestPromise && !kept(latestPromise);
    if (promiseLive && (latestPromise.promiseOn as string) < today)
      state = "broken";
    else if (promiseLive) state = "promised";
    else if (followUpOn && followUpOn > today) state = "waiting";
    else if (followUpOn) state = "follow_up";
  }
  return {
    state,
    promiseOn: latestPromise?.promiseOn ?? null,
    promiseAmount: latestPromise?.promiseAmount ?? null,
    followUpOn,
    lastKind: lastIsRemind
      ? "remind"
      : ((last?.kind as NoteKind | undefined) ?? null),
    lastNote: lastIsRemind ? "" : (last?.note ?? ""),
    lastAt: lastIsRemind
      ? remindedAt!.toISOString()
      : (last?.createdAt.toISOString() ?? null),
    remindedAt: remindedAt?.toISOString() ?? null,
    count: notes.length,
    broken,
  };
}

/** Follow-up summaries for the unpaid months among `rows`, keyed by charge id. */
export async function followUpsFor(
  ownerId: string,
  rows: LedgerRow[],
): Promise<Map<number, FollowUp>> {
  const open = rows.filter((r) => r.balance > 0);
  const { notes, reminded } = await loadRaw(
    ownerId,
    open.map((r) => r.id),
  );
  const byCharge = new Map<number, RawNote[]>();
  for (const n of notes) {
    const list = byCharge.get(n.chargeId) ?? [];
    list.push(n);
    byCharge.set(n.chargeId, list);
  }
  const today = todayIST();
  const out = new Map<number, FollowUp>();
  for (const r of open) {
    const list = byCharge.get(r.id) ?? [];
    const at = reminded.get(r.id);
    if (!list.length && !at) continue;
    out.set(r.id, summarize(r, list, at, today));
  }
  return out;
}

/** The whole history of one month's follow-ups, newest first, with who logged each. */
export async function notesFor(
  ownerId: string,
  chargeId: number,
): Promise<NoteRow[]> {
  const rows = await db
    .select({ n: collectionNotes, by: profiles.fullName })
    .from(collectionNotes)
    .leftJoin(profiles, eq(collectionNotes.createdBy, profiles.id))
    .where(
      and(
        eq(collectionNotes.ownerId, ownerId),
        eq(collectionNotes.chargeId, chargeId),
      ),
    )
    .orderBy(desc(collectionNotes.createdAt), desc(collectionNotes.id));
  return rows.map(({ n, by }) => ({
    id: n.id,
    chargeId: n.chargeId,
    kind: n.kind as NoteKind,
    note: n.note,
    promiseOn: n.promiseOn,
    promiseAmount: n.promiseAmount,
    followUpOn: n.followUpOn,
    createdAt: n.createdAt.toISOString(),
    byName: by ?? "",
  }));
}

/* ---------- the daily collection round ---------- */

export type RoundReason =
  | "broken"
  | "promise_today"
  | "follow_up"
  | "overdue"
  | "due_today"
  | "due_soon";

/** How soon "due soon" is: a heads-up two days ahead is what most tenants respond to. */
const SOON_DAYS = 2;

const REASON_ORDER: Record<RoundReason, number> = {
  broken: 0,
  promise_today: 1,
  follow_up: 2,
  overdue: 3,
  due_today: 4,
  due_soon: 5,
};

/**
 * Who to chase today, most urgent first: missed promises, promises due today, follow-ups that have come round, then
 * overdue rent (most days late first), rent due today and rent due in the next two days. Months already reported as
 * paid (waiting for confirmation), snoozed months and promises still in the future are left out of `queue` and
 * listed under `later`, so the owner can see who is on hold without being asked to chase them.
 */
export function buildRound(
  rows: LedgerRow[],
  follow: Map<number, FollowUp>,
  today = todayIST(),
) {
  const soon = addDays(today, SOON_DAYS);
  const queue: (LedgerRow & {
    reason: RoundReason;
    followUp: FollowUp | null;
  })[] = [];
  const later: (LedgerRow & { followUp: FollowUp })[] = [];
  for (const r of rows) {
    if (r.balance <= 0 || r.pending > 0) continue;
    const f = follow.get(r.id) ?? null;
    let reason: RoundReason | null = null;
    if (f?.state === "broken") reason = "broken";
    else if (f?.state === "promised" && f.promiseOn === today)
      reason = "promise_today";
    else if (f?.state === "promised" || f?.state === "waiting") {
      later.push({ ...r, followUp: f });
      continue;
    } else if (f?.state === "follow_up") reason = "follow_up";
    else if (r.overdue) reason = "overdue";
    else if (r.dueDate === today) reason = "due_today";
    else if (r.dueDate > today && r.dueDate <= soon) reason = "due_soon";
    if (reason) queue.push({ ...r, reason, followUp: f });
  }
  queue.sort(
    (a, b) =>
      REASON_ORDER[a.reason] - REASON_ORDER[b.reason] ||
      a.dueDate.localeCompare(b.dueDate) ||
      b.balance - a.balance ||
      a.tenantName.localeCompare(b.tenantName),
  );
  later.sort((a, b) =>
    (a.followUp.followUpOn ?? "").localeCompare(b.followUp.followUpOn ?? ""),
  );
  return { queue, later };
}

/** What has been done today: money in, reminders sent and follow-ups logged. For the end-of-round summary. */
export async function todaysWork(
  ownerId: string,
  rows: LedgerRow[],
  today = todayIST(),
) {
  // Midnight in India, as an instant.
  const start = new Date(`${today}T00:00:00+05:30`);
  const ids = rows.map((r) => r.id);
  const [notes, reminds] = ids.length
    ? await db.batch([
        db
          .select({
            kind: collectionNotes.kind,
            chargeId: collectionNotes.chargeId,
          })
          .from(collectionNotes)
          .where(
            and(
              eq(collectionNotes.ownerId, ownerId),
              gte(collectionNotes.createdAt, start),
            ),
          ),
        db
          .select({ entityId: activityLog.entityId })
          .from(activityLog)
          .where(
            and(
              eq(activityLog.action, "remind"),
              eq(activityLog.entity, "charge"),
              gte(activityLog.createdAt, start),
              inArray(
                activityLog.entityId,
                ids.map((id) => String(id)),
              ),
            ),
          ),
      ])
    : [[], []];
  let collected = 0;
  let payments = 0;
  for (const r of rows)
    for (const p of r.payments)
      if (p.status === "confirmed" && !p.voidedAt && p.paidOn === today) {
        collected += p.amount;
        payments++;
      }
  const count = (k: string) => notes.filter((n) => n.kind === k).length;
  return {
    collected,
    payments,
    reminded: new Set(reminds.map((r) => r.entityId)).size,
    promises: count("promise"),
    calls: count("call") + count("visit"),
    noAnswer: count("no_answer"),
    snoozed: count("snooze"),
    notes: count("note"),
    touched: new Set([
      ...notes.map((n) => String(n.chargeId)),
      ...reminds.map((r) => r.entityId),
    ]).size,
  };
}
