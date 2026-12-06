import type { Hono } from "hono";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  activityLog,
  chargeAdjustments,
  charges,
  collectionNotes,
  db,
} from "../db/index.ts";
import { actorOf, roles, type Env } from "./core/auth.ts";
import { body } from "./core/http.ts";
import {
  addDays,
  cleanDate,
  cleanInt,
  cleanStr,
  oneOf,
  todayIST,
  idParam,
  optionalDate,
} from "./core/util.ts";
import { paymentDateProblem } from "../../shared/validate.ts";
import {
  ensureCharges,
  insertPaymentIfDue,
  loadLedger,
  loadWorkspace,
  lockCharge,
  logActivity,
  syncChargeStatus,
} from "./domain/data.ts";
import { afterPaymentConfirmed } from "./domain/automations.ts";
import {
  buildRound,
  followUpsFor,
  NOTE_KINDS,
  notesFor,
  todaysWork,
} from "./domain/collections.ts";

/*
 * Rent collection: follow-ups on a month's rent and the daily collection round (worker/server/domain/collections.ts).
 *
 *   GET    /api/collections/round          owner   today's queue, who is on hold, and what was done today
 *   GET    /api/charges/:id/followups      owner   one month's follow-up history and summary
 *   POST   /api/charges/:id/followups      owner   { kind, note?, promiseOn?, promiseAmount?, followUpOn? }
 *   DELETE /api/followups/:id              owner   removes a follow-up logged by mistake
 *   POST   /api/charges/bulk/followups     owner   { ids, kind, note?, promiseOn?, followUpOn? } the same note on many
 *   POST   /api/charges/bulk/reminded      owner   { ids } logs a WhatsApp reminder on each
 *   POST   /api/charges/bulk/paid          owner   { ids, paidOn?, note? } marks unpaid months paid in cash
 *   POST   /api/charges/bulk/waive-fees    owner   { ids, reason } waives unwaived late fees across selected months
 */

const MAX_BULK = 100;
/** Promises and follow-ups further out than this are almost always a typo. */
const MAX_AHEAD_DAYS = 120;

type Input = {
  kind: (typeof NOTE_KINDS)[number];
  note: string;
  promiseOn: string | null;
  promiseAmount: number | null;
  followUpOn: string | null;
};

/** Checks a follow-up from the request body. Returns the row to store, or an error message. */
function readNote(b: Record<string, unknown>, today: string): Input | string {
  const kind = oneOf(b.kind, NOTE_KINDS);
  if (!kind) return "Choose what happened.";
  const note = cleanStr(b.note, 500);
  const limit = addDays(today, MAX_AHEAD_DAYS);
  let promiseOn: string | null = null;
  let promiseAmount: number | null = null;
  if (kind === "promise") {
    promiseOn = cleanDate(b.promiseOn);
    if (!promiseOn) return "Pick the date they promised to pay.";
    if (promiseOn < today) return "A promise date can't be in the past.";
    if (promiseOn > limit)
      return "Pick a promise date within the next four months.";
    const given =
      b.promiseAmount !== undefined &&
      b.promiseAmount !== null &&
      b.promiseAmount !== "";
    promiseAmount = given ? cleanInt(b.promiseAmount, 1) : null;
    if (given && promiseAmount === null) return "Enter a valid amount.";
  }
  let followUpOn: string | null = null;
  if (
    b.followUpOn !== undefined &&
    b.followUpOn !== null &&
    b.followUpOn !== ""
  ) {
    followUpOn = cleanDate(b.followUpOn);
    if (!followUpOn) return "Pick a valid follow-up date.";
    if (followUpOn < today) return "A follow-up date can't be in the past.";
    if (followUpOn > limit)
      return "Pick a follow-up date within the next four months.";
  }
  if (kind === "snooze" && !followUpOn) return "Pick when to follow up.";
  if (kind === "note" && !note) return "Write a note.";
  return { kind, note, promiseOn, promiseAmount, followUpOn };
}

/** The ids among `ids` that are charges in this owner's workspace. */
async function ownedCharges(ownerId: string, ids: number[]) {
  const ws = await loadWorkspace(ownerId);
  const tenancyIds = ws.tenancyRows.map((t) => t.id);
  // A bad id in the URL (`/charges/abc/...`) is "not found", not a database error.
  ids = ids.filter((id) => Number.isSafeInteger(id) && id > 0);
  if (!ids.length || !tenancyIds.length)
    return { ws, ids: [] as number[], tenancyIds: [] as number[] };
  const rows = await db
    .select({ id: charges.id, tenancyId: charges.tenancyId })
    .from(charges)
    .where(
      and(inArray(charges.id, ids), inArray(charges.tenancyId, tenancyIds)),
    );
  return {
    ws,
    ids: rows.map((r) => r.id),
    tenancyIds: [...new Set(rows.map((r) => r.tenancyId))],
  };
}

function readIds(v: unknown): number[] | null {
  if (!Array.isArray(v) || !v.length || v.length > MAX_BULK) return null;
  const ids = [...new Set(v.map((x) => cleanInt(x, 1)))];
  return ids.every((x): x is number => x !== null) ? ids : null;
}

export function registerCollectionRoutes(api: Hono<Env>) {
  // Before the `/charges/:id/...` routes, so "bulk" isn't read as a charge id.
  api.post("/charges/bulk/followups", roles("owner"), async (c) => {
    const a = actorOf(c);
    const b = await body(c);
    const asked = readIds(b.ids);
    if (!asked)
      return c.json({ error: "Select between 1 and 100 months." }, 400);
    // A promise amount only makes sense for one month; in bulk it is always "the whole balance".
    const input = readNote({ ...b, promiseAmount: null }, todayIST());
    if (typeof input === "string") return c.json({ error: input }, 400);
    const { ids } = await ownedCharges(a.ownerId, asked);
    if (ids.length !== asked.length)
      return c.json({ error: "Some of these months couldn't be found." }, 404);
    await db.insert(collectionNotes).values(
      ids.map((chargeId) => ({
        ...input,
        ownerId: a.ownerId,
        chargeId,
        createdBy: a.id,
      })),
    );
    await logActivity(a.id, `followup_${input.kind}`, "charges", ids.length);
    return c.json({ ok: true, count: ids.length });
  });

  api.post("/charges/bulk/reminded", roles("owner"), async (c) => {
    const a = actorOf(c);
    const asked = readIds((await body(c)).ids);
    if (!asked)
      return c.json({ error: "Select between 1 and 100 months." }, 400);
    const { ids } = await ownedCharges(a.ownerId, asked);
    if (ids.length)
      await db.insert(activityLog).values(
        ids.map((id) => ({
          actorId: a.id,
          action: "remind",
          entity: "charge",
          entityId: String(id),
        })),
      );
    return c.json({ ok: true, count: ids.length });
  });

  api.post("/charges/bulk/paid", roles("owner"), async (c) => {
    const a = actorOf(c);
    const b = await body(c);
    const asked = readIds(b.ids);
    if (!asked)
      return c.json({ error: "Select between 1 and 100 months." }, 400);
    const today = todayIST();
    const rawDate = optionalDate(b.paidOn, today);
    if (!rawDate) return c.json({ error: "Pick a valid date." }, 400);
    if (rawDate > today)
      return c.json({ error: "Received date can't be in the future." }, 400);
    const note = cleanStr(b.note, 200);
    const { ws, ids, tenancyIds } = await ownedCharges(a.ownerId, asked);
    if (ids.length !== asked.length)
      return c.json({ error: "Some of these months couldn't be found." }, 404);
    // The same date bounds as one payment, against the latest move-in among the selected months.
    const latestStart = ws.tenancyRows
      .filter((t) => tenancyIds.includes(t.id))
      .reduce<string | null>(
        (m, t) => (m === null || t.startDate > m ? t.startDate : m),
        null,
      );
    const dateProblem = paymentDateProblem(rawDate, latestStart, today);
    if (dateProblem) return c.json({ error: dateProblem }, 400);

    const paymentIds: number[] = [];
    let skipped = 0;
    let total = 0;
    for (const id of ids) {
      const live = await lockCharge(db, id);
      if (!live || live.balance <= 0 || live.pending > 0) {
        skipped++;
        continue;
      }
      const paymentId = await insertPaymentIfDue(
        {
          chargeId: id,
          amount: live.balance,
          method: "cash",
          utr: "",
          status: "confirmed",
          recordedBy: a.id,
          paidOn: rawDate,
          note,
        },
        { noPending: true },
      );
      if (paymentId === null) {
        skipped++;
        continue;
      }
      await syncChargeStatus(id);
      await afterPaymentConfirmed(a.ownerId, paymentId);
      paymentIds.push(paymentId);
      total += live.balance;
    }
    if (!paymentIds.length) {
      return c.json(
        { error: "None of the selected months can be marked paid right now." },
        409,
      );
    }
    await logActivity(a.id, "bulk_paid", "charges", paymentIds.length);
    return c.json({
      ok: true,
      count: paymentIds.length,
      skipped,
      total,
      paymentIds,
    });
  });

  api.post("/charges/bulk/waive-fees", roles("owner"), async (c) => {
    const a = actorOf(c);
    const b = await body(c);
    const asked = readIds(b.ids);
    if (!asked)
      return c.json({ error: "Select between 1 and 100 months." }, 400);
    const reason = cleanStr(b.reason, 200);
    if (!reason)
      return c.json({ error: "Say why the fees are being waived." }, 400);
    const { ids } = await ownedCharges(a.ownerId, asked);
    if (ids.length !== asked.length)
      return c.json({ error: "Some of these months couldn't be found." }, 404);

    const fees = await db
      .select()
      .from(chargeAdjustments)
      .where(
        and(
          eq(chargeAdjustments.ownerId, a.ownerId),
          eq(chargeAdjustments.kind, "late_fee"),
          inArray(chargeAdjustments.chargeId, ids),
          isNull(chargeAdjustments.waivedAt),
        ),
      )
      .orderBy(chargeAdjustments.chargeId, chargeAdjustments.id);

    let waived = 0;
    let skippedPaid = 0;
    let amount = 0;
    const touched = new Set<number>();
    const now = new Date();
    for (const fee of fees) {
      try {
        const done = await db
          .update(chargeAdjustments)
          .set({ waivedAt: now, waivedBy: a.id, waiveReason: reason })
          .where(
            and(
              eq(chargeAdjustments.id, fee.id),
              eq(chargeAdjustments.ownerId, a.ownerId),
              isNull(chargeAdjustments.waivedAt),
            ),
          )
          .returning({ id: chargeAdjustments.id });
        if (done.length) {
          waived++;
          amount += fee.amount;
          touched.add(fee.chargeId);
        }
      } catch (e) {
        if (
          /pos:fee_already_paid/.test(
            String((e as Error)?.message ?? e) +
              String((e as Error)?.cause ?? ""),
          )
        ) {
          skippedPaid++;
          continue;
        }
        throw e;
      }
    }
    for (const chargeId of touched) await syncChargeStatus(chargeId);
    if (waived > 0) await logActivity(a.id, "bulk_waive", "late_fees", waived);
    return c.json({
      ok: true,
      waived,
      skippedPaid,
      amount,
      charges: touched.size,
    });
  });
  api.get("/collections/round", roles("owner"), async (c) => {
    const a = actorOf(c);
    const ws = await loadWorkspace(a.ownerId);
    await ensureCharges(a.ownerId, ws);
    const today = todayIST();
    const rows = await loadLedger(ws);
    const follow = await followUpsFor(a.ownerId, rows);
    const { queue, later } = buildRound(rows, follow, today);
    const done = await todaysWork(a.ownerId, rows, today);
    return c.json({ today, queue, later, done }, 200, {
      "cache-control": "private, no-store",
    });
  });

  api.get("/charges/:id/followups", roles("owner"), async (c) => {
    const a = actorOf(c);
    const id = idParam(c.req.param("id"));
    const { ws, ids } = await ownedCharges(a.ownerId, [id]);
    if (!ids.length) return c.json({ error: "Charge not found." }, 404);
    const [row] = await loadLedger(ws).then((rs) =>
      rs.filter((r) => r.id === id),
    );
    const notes = await notesFor(a.ownerId, id);
    const summary = row
      ? ((await followUpsFor(a.ownerId, [row])).get(id) ?? null)
      : null;
    return c.json({ notes, summary });
  });

  api.post("/charges/:id/followups", roles("owner"), async (c) => {
    const a = actorOf(c);
    const id = idParam(c.req.param("id"));
    const { ids } = await ownedCharges(a.ownerId, [id]);
    if (!ids.length) return c.json({ error: "Charge not found." }, 404);
    const input = readNote(await body(c), todayIST());
    if (typeof input === "string") return c.json({ error: input }, 400);
    const [row] = await db
      .insert(collectionNotes)
      .values({ ...input, ownerId: a.ownerId, chargeId: id, createdBy: a.id })
      .returning({ id: collectionNotes.id });
    await logActivity(a.id, `followup_${input.kind}`, "charge", id);
    return c.json({ ok: true, id: row.id });
  });

  api.delete("/followups/:id", roles("owner"), async (c) => {
    const a = actorOf(c);
    const id = idParam(c.req.param("id"));
    const gone = await db
      .delete(collectionNotes)
      .where(
        and(eq(collectionNotes.id, id), eq(collectionNotes.ownerId, a.ownerId)),
      )
      .returning({ id: collectionNotes.id });
    if (!gone.length) return c.json({ error: "Follow-up not found." }, 404);
    return c.json({ ok: true });
  });
}
