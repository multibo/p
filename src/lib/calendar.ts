/**
 * Date maths for the rent calendar (src/screens/owner/RentCalendar.tsx). Months are "YYYY-MM", days "YYYY-MM-DD",
 * all in UTC so a phone's time zone never shifts a due date. Unit-tested in tests/unit/calendar.test.ts.
 */

const pad = (n: number) => String(n).padStart(2, "0");

/** The month `by` months after `m` (negative goes back). */
export function shiftMonth(m: string, by: number): string {
  const [y, mm] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mm - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** Number of days in month `m`. */
export function daysIn(m: string): number {
  const [y, mm] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mm, 0)).getUTCDate();
}

/** Weekday of the 1st: 0 = Sunday, as on Indian wall calendars. */
export function firstWeekday(m: string): number {
  return new Date(`${m}-01T00:00:00Z`).getUTCDay();
}

/** The month grid: blank cells (null) before the 1st, every day, then blanks to finish the last week. */
export function monthCells(m: string): (string | null)[] {
  const cells: (string | null)[] = [
    ...Array.from({ length: firstWeekday(m) }, () => null),
    ...Array.from({ length: daysIn(m) }, (_, i) => `${m}-${pad(i + 1)}`),
  ];
  while (cells.length % 7) cells.push(null);
  return cells;
}

/** The day `by` days after `d` (crosses months and years). */
export function shiftDay(d: string, by: number): string {
  const t = new Date(`${d.slice(0, 10)}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + by);
  return t.toISOString().slice(0, 10);
}

/**
 * The same day number `by` months away, clamped to that month's last day (31 Jan + 1 month → 28/29 Feb), as
 * PageUp / PageDown do on the calendar grid.
 */
export function shiftDayByMonths(d: string, by: number): string {
  const m = shiftMonth(d.slice(0, 7), by);
  const day = Math.min(Number(d.slice(8, 10)), daysIn(m));
  return `${m}-${pad(day)}`;
}

/**
 * Where a key press moves the selected day on the grid, or null for keys the grid doesn't handle.
 * ←/→ a day, ↑/↓ a week, Home/End the start/end of the week (Sunday–Saturday), PageUp/PageDown a month
 * (with Shift, a year).
 */
export function dayForKey(
  d: string,
  key: string,
  shift = false,
): string | null {
  const wd = new Date(`${d.slice(0, 10)}T00:00:00Z`).getUTCDay();
  switch (key) {
    case "ArrowLeft":
      return shiftDay(d, -1);
    case "ArrowRight":
      return shiftDay(d, 1);
    case "ArrowUp":
      return shiftDay(d, -7);
    case "ArrowDown":
      return shiftDay(d, 7);
    case "Home":
      return shiftDay(d, -wd);
    case "End":
      return shiftDay(d, 6 - wd);
    case "PageUp":
      return shiftDayByMonths(d, shift ? -12 : -1);
    case "PageDown":
      return shiftDayByMonths(d, shift ? 12 : 1);
    default:
      return null;
  }
}

/** The fields of a ledger row the week strip reads (the app's `LedgerRow` fits). */
export interface WeekRow {
  id: number;
  dueDate: string;
  status: string;
  amount: number;
  balance: number;
  followUp?: { promiseOn: string | null } | null;
}

export interface WeekDay<R extends WeekRow = WeekRow> {
  day: string;
  /** Charges whose due date is this day. */
  due: R[];
  /** Unpaid charges a tenant promised to pay on this day. */
  promised: R[];
  /** What is still to come in that day: unpaid balances due plus promised balances (a promise can be for an older month). */
  amount: number;
  /** The loudest status among the day's charges (overdue > awaiting > partial > due > upcoming > paid), or null. */
  top: string | null;
}

const WEEK_RANK: Record<string, number> = {
  overdue: 0,
  awaiting: 1,
  partial: 2,
  due: 3,
  upcoming: 4,
  paid: 5,
};

/**
 * The next `n` days from `today` (today first) with the charges due and promises falling on each, for the compact
 * week strip on owner Home. Same placement rules as the rent calendar: charges on their `dueDate`,
 * promises on `followUp.promiseOn` while the charge still has a balance.
 */
export function weekAhead<R extends WeekRow>(
  rows: R[],
  today: string,
  n = 7,
): WeekDay<R>[] {
  const days: WeekDay<R>[] = Array.from({ length: n }, (_, i) => ({
    day: shiftDay(today, i),
    due: [],
    promised: [],
    amount: 0,
    top: null,
  }));
  const at = new Map(days.map((d) => [d.day, d]));
  for (const r of rows) {
    const d = at.get(r.dueDate.slice(0, 10));
    if (d) {
      d.due.push(r);
      d.amount += Math.max(0, r.balance);
    }
    const p = r.followUp?.promiseOn;
    const pd = p ? at.get(p.slice(0, 10)) : undefined;
    if (pd && r.balance > 0) {
      pd.promised.push(r);
      // Counted once: a promise on the same day the charge falls due is already in that day's amount.
      if (pd !== d) pd.amount += r.balance;
    }
  }
  for (const d of days) {
    d.due.sort((a, b) => (WEEK_RANK[a.status] ?? 9) - (WEEK_RANK[b.status] ?? 9));
    d.top = d.due[0]?.status ?? null;
  }
  return days;
}
