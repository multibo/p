/**
 * On-time streak: how many months in a row the rent was settled by its due date,
 * newest first, plus the last twelve months as a strip. Shown to the tenant on History and to the owner on the
 * tenant's detail page. Pure functions, unit-tested in tests/unit/streak.test.ts.
 */

/** The parts of a ledger row the streak needs (LedgerRow from /api/ledger and /api/tenant/home both fit). */
export interface StreakRow {
  id: number;
  month: string;
  dueDate: string;
  status: string;
  overdue: boolean;
  payments: { status: string; paidOn: string }[];
}

export type Mark = "ontime" | "late" | "overdue" | "awaiting" | "open";

export const MARK_LABEL: Record<Mark, string> = {
  ontime: "Paid on time",
  late: "Paid late",
  overdue: "Overdue",
  awaiting: "To confirm",
  open: "Not due yet",
};

/** The day the month was settled: its latest confirmed payment (YYYY-MM-DD), or undefined. */
export function settledOn(r: StreakRow): string | undefined {
  return r.payments
    .filter((p) => p.status === "confirmed")
    .map((p) => p.paidOn.slice(0, 10))
    .sort()
    .pop();
}

/** A month is on time when its latest confirmed payment is on or before the due date. */
export function markOf(r: StreakRow): Mark {
  if (r.status === "paid") {
    const on = settledOn(r);
    return on && on > r.dueDate.slice(0, 10) ? "late" : "ontime";
  }
  if (r.status === "awaiting") return "awaiting";
  if (r.overdue || r.status === "overdue") return "overdue";
  return "open";
}

export interface Streak<R extends StreakRow = StreakRow> {
  /** Months in a row paid on time, counting back from the newest settled or overdue month. */
  streak: number;
  /** Up to the last twelve months, oldest first. */
  recent: { r: R; mark: Mark }[];
  /** Of `recent`: months paid on time, and months settled at all (on time or late). */
  onTime: number;
  settled: number;
}

/**
 * Months not yet due, or waiting for the owner to confirm, at the newest end don't break the streak; anything late
 * or overdue after that does. Several rows for the same month (e.g. two tenancies) are each counted.
 */
export function onTimeStreak<R extends StreakRow>(ledger: readonly R[]): Streak<R> {
  const months = [...ledger].sort((a, b) => b.month.localeCompare(a.month));
  let streak = 0;
  let started = false;
  for (const r of months) {
    const m = markOf(r);
    if (!started && (m === "open" || m === "awaiting")) continue;
    started = true;
    if (m !== "ontime") break;
    streak++;
  }
  const recent = months
    .slice(0, 12)
    .reverse()
    .map((r) => ({ r, mark: markOf(r) }));
  const onTime = recent.filter((x) => x.mark === "ontime").length;
  const settled = recent.filter(
    (x) => x.mark === "ontime" || x.mark === "late",
  ).length;
  return { streak, recent, onTime, settled };
}
