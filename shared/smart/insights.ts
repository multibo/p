/*
 * Smart insights: what pOS notices in the rent ledger that the owner would otherwise have to work out. Pure functions
 * over ledger rows, shared by the app (src/lib/smart/insights.ts: owner Home, offline from the cached ledger) and the
 * server (worker/server/domain/insights.ts: the daily cycle's cache and push alerts, GET /api/insights). No DOM, no
 * storage, no imports from src/ or worker/, so both bundles can use it and it is unit-tested on its own.
 *
 *   forecast   How much of this month's rent is likely to come in, from how each tenant paid in earlier months.
 *   allPaid    Every charge this month is paid.
 *   dueSoon    Rent due in the next 3 days that nobody has paid yet: the moment a friendly heads-up helps most.
 *   late       A tenant who paid late in at least two of the last six months and still owes this month.
 *   pace       This month's collections against last month's at the same day of the month.
 *   partial    Tenants who paid only part of this month's rent.
 *
 * Titles and texts are English dictionary keys with `{placeholders}` (src/lib/i18n.ts), filled by the screen.
 */

/** The ledger fields insights read. The app's `LedgerRow` and the server's `loadLedger` rows both fit. */
export interface InsightPayment {
  amount: number;
  status: string;
  paidOn: string;
}
export interface InsightRow {
  id: number;
  month: string;
  amount: number;
  dueDate: string;
  status: string;
  paid: number;
  pending: number;
  balance: number;
  overdue: boolean;
  tenancyId: number;
  tenantId: number;
  tenantName: string;
  tenantPhone: string;
  payments: InsightPayment[];
}

export type InsightKind =
  "forecast" | "allPaid" | "dueSoon" | "late" | "pace" | "partial";
export type Vars = Record<string, string | number>;

export interface Insight<R extends InsightRow = InsightRow> {
  /** Stable for the month, so a hidden card stays hidden until next month. */
  id: string;
  kind: InsightKind;
  title: string;
  titleVars?: Vars;
  text: string;
  textVars?: Vars;
  /** Charges the card can act on (WhatsApp heads-ups); the screen writes the message. */
  rows?: R[];
  /** Where "View" goes. */
  to?: string;
  /** Collected so far and expected by month end, as shares of the month's rent (forecast only). */
  meter?: { now: number; expected: number };
}

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
/** ₹12,500 (lakh grouping, the same as src/lib/format.ts `rupees`). */
export const rupees = (n: number) => `₹${inr.format(n ?? 0)}`;
export const firstName = (n: string) => (n || "").split(/[\s&]/)[0];

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** YYYY-MM of the month before `m`. */
export function prevMonth(m: string) {
  const [y, mm] = m.split("-").map(Number);
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, "0")}`;
}

const confirmed = (r: InsightRow) =>
  r.payments.filter((p) => p.status === "confirmed");

/** Days after the due date the month was fully paid (negative = early), or how late it is now if still open. */
export function daysLate(r: InsightRow, today: string): number | null {
  if (r.amount <= 0) return null;
  if (r.balance <= 0) {
    const last = confirmed(r)
      .map((p) => p.paidOn)
      .filter(Boolean)
      .sort()
      .at(-1);
    return last ? daysBetween(r.dueDate, last) : null;
  }
  return r.dueDate < today ? daysBetween(r.dueDate, today) : null;
}

export interface History {
  months: number;
  paidInFull: number;
  late: number;
  avgLate: number;
  /** Day of the month the tenant usually pays on (median), when known. */
  usualDay: number | null;
}

/** How a tenant paid over the (up to) six months before `month`. */
export function tenantHistory(
  rows: InsightRow[],
  tenancyId: number,
  month: string,
  today: string,
): History {
  const past = rows
    .filter((r) => r.tenancyId === tenancyId && r.month < month && r.amount > 0)
    .sort((a, b) => b.month.localeCompare(a.month))
    .slice(0, 6);
  let paidInFull = 0,
    late = 0,
    lateDays = 0;
  const days: number[] = [];
  for (const r of past) {
    if (r.balance <= 0) paidInFull++;
    const d = daysLate(r, today);
    if (d !== null && d > 3) {
      late++;
      lateDays += d;
    }
    for (const p of confirmed(r))
      if (p.paidOn) days.push(Number(p.paidOn.slice(8, 10)));
  }
  days.sort((a, b) => a - b);
  return {
    months: past.length,
    paidInFull,
    late,
    avgLate: late ? Math.round(lateDays / late) : 0,
    usualDay: days.length >= 2 ? days[Math.floor(days.length / 2)] : null,
  };
}

/** Share of a tenant's open balance this month that is likely to come in before the month ends. */
function likelihood(h: History) {
  if (!h.months) return 0.75;
  // Smoothed, so one good or bad month doesn't swing the forecast to 0% or 100%.
  return (h.paidInFull + 0.75) / (h.months + 1);
}

/** "5th", "22nd", for the usual pay day. */
export function ordinal(n: number) {
  const s =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}

export function buildInsights<R extends InsightRow>(
  rows: R[],
  month: string,
  today: string,
  limit = 4,
): Insight<R>[] {
  const now = rows.filter((r) => r.month === month && r.amount > 0);
  if (!now.length) return [];
  const out: Insight<R>[] = [];
  const due = now.reduce((s, r) => s + r.amount, 0);
  const paid = now.reduce((s, r) => s + Math.min(r.amount, r.paid), 0);
  const histories = new Map<number, History>();
  const hist = (r: R) => {
    let h = histories.get(r.tenancyId);
    if (!h)
      histories.set(
        r.tenancyId,
        (h = tenantHistory(rows, r.tenancyId, month, today)),
      );
    return h;
  };

  /* Due in the next three days, not paid and not claimed. */
  const soon = now
    .filter((r) => r.balance > 0 && r.pending === 0 && !r.overdue)
    .map((r) => ({ r, d: daysBetween(today, r.dueDate) }))
    .filter((x) => x.d >= 0 && x.d <= 3)
    .sort((a, b) => a.d - b.d);
  if (soon.length) {
    const one = soon.length === 1 ? soon[0] : null;
    const usual = one ? hist(one.r).usualDay : null;
    out.push({
      id: `dueSoon:${month}:${soon.map((x) => x.r.id).join(",")}`,
      kind: "dueSoon",
      title: one
        ? one.d === 0
          ? "{name}'s rent is due today"
          : one.d === 1
            ? "{name}'s rent is due tomorrow"
            : "{name}'s rent is due in {n} days"
        : "{n} rents due in the next 3 days",
      titleVars: one
        ? { name: firstName(one.r.tenantName), n: one.d }
        : { n: soon.length },
      text: usual
        ? "{amount} due. They usually pay around the {day}. A friendly heads-up now means fewer late payments."
        : "{amount} due. A friendly heads-up before the due date means fewer late payments.",
      textVars: {
        amount: rupees(soon.reduce((s, x) => s + x.r.balance, 0)),
        day: usual ? ordinal(usual) : "",
        dayNum: usual ?? "",
      },
      rows: soon.map((x) => x.r),
    });
  }

  /* Tenants who are often late and still owe this month. */
  const late = now
    .filter((r) => r.balance > 0 && r.pending === 0)
    .map((r) => ({ r, h: hist(r) }))
    .filter((x) => x.h.late >= 2)
    .sort((a, b) => b.h.late - a.h.late || b.h.avgLate - a.h.avgLate)
    .slice(0, 2);
  for (const { r, h } of late) {
    out.push({
      id: `late:${month}:${r.tenancyId}`,
      kind: "late",
      title: "{name} often pays late",
      titleVars: { name: firstName(r.tenantName) },
      text: "Late {late} of the last {months} months, by about {days} days. A reminder 2 days before the due date helps.",
      textVars: { late: h.late, months: h.months, days: h.avgLate },
      rows: r.tenantPhone ? [r] : [],
      to: `/tenants/${r.tenantId}`,
    });
  }

  /* The month's forecast, or the all-paid celebration. */
  if (paid >= due) {
    out.push({
      id: `allPaid:${month}`,
      kind: "allPaid",
      title: "Every rent this month is in",
      text:
        now.length === 1
          ? "{amount} collected. Nothing left to chase."
          : "{amount} collected from {n} tenants. Nothing left to chase.",
      textVars: { amount: rupees(paid), n: now.length },
    });
  } else {
    let expected = paid;
    for (const r of now) {
      if (r.balance <= 0) continue;
      const claimed = Math.min(r.balance, r.pending);
      expected += claimed * 0.95 + (r.balance - claimed) * likelihood(hist(r));
    }
    expected = Math.min(due, Math.round(expected / 100) * 100);
    const open = now.filter((r) => r.balance > 0).length;
    out.push({
      id: `forecast:${month}`,
      kind: "forecast",
      title: "On track to collect {expected} of {due}",
      titleVars: { expected: rupees(expected), due: rupees(due) },
      text:
        open === 1
          ? "1 tenant still to pay. Forecast from how each tenant paid in recent months."
          : "{n} tenants still to pay. Forecast from how each tenant paid in recent months.",
      textVars: { n: open },
      meter: { now: due ? paid / due : 0, expected: due ? expected / due : 0 },
      to: "/rent",
    });
  }

  /* Part-paid rents. */
  const partial = now.filter((r) => r.status === "partial" && r.balance > 0);
  if (partial.length) {
    out.push({
      id: `partial:${month}`,
      kind: "partial",
      title:
        partial.length === 1
          ? "{name} paid only part of the rent"
          : "{n} tenants paid only part of the rent",
      titleVars: { name: firstName(partial[0].tenantName), n: partial.length },
      text: "{amount} is still open on part-paid rent this month.",
      textVars: { amount: rupees(partial.reduce((s, r) => s + r.balance, 0)) },
      to: "/rent",
    });
  }

  /* Pace against last month at the same day. */
  const day = Number(today.slice(8, 10));
  const prev = prevMonth(month);
  const before = rows.filter((r) => r.month === prev && r.amount > 0);
  if (before.length && day >= 3 && paid < due) {
    const [py, pm] = prev.split("-").map(Number);
    const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const cutoff = `${prev}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
    const share = (list: R[], until: string) => {
      const total = list.reduce((s, r) => s + r.amount, 0);
      const got = list.reduce(
        (s, r) =>
          s +
          confirmed(r)
            .filter((p) => p.paidOn && p.paidOn <= until)
            .reduce((t, p) => t + p.amount, 0),
        0,
      );
      return total ? Math.min(1, got / total) : 0;
    };
    const diff = Math.round((share(now, today) - share(before, cutoff)) * 100);
    if (Math.abs(diff) >= 10)
      out.push({
        id: `pace:${month}`,
        kind: "pace",
        title:
          diff > 0
            ? "Collections are ahead of last month"
            : "Collections are behind last month",
        text:
          diff > 0
            ? "{pts}% more of the rent is in than at this point last month."
            : "{pts}% less of the rent is in than at this point last month. Reminders now can close the gap.",
        textVars: { pts: Math.abs(diff) },
        to: diff > 0 ? undefined : "/rent?view=overdue",
      });
  }

  return out.slice(0, limit);
}

/*
 * Push alerts for the daily cycle (worker/server/domain/insights.ts). Each one is sent once: `dedupe` is unique per
 * charge or tenancy and month, and the notification table ignores a repeat.
 *
 *   dueTomorrow  Rent due tomorrow that nobody has paid or claimed yet.
 *   lateAgain    A tenant who paid late in at least two of the last six months, and whose rent this month is now
 *                past its due date with nothing paid or claimed.
 */
export interface InsightAlert<R extends InsightRow = InsightRow> {
  kind: "dueTomorrow" | "lateAgain";
  row: R;
  dedupe: string;
  /** English, like every other notification the server writes. */
  title: string;
  body: string;
}

export function insightAlerts<R extends InsightRow>(
  rows: R[],
  month: string,
  today: string,
): InsightAlert<R>[] {
  const out: InsightAlert<R>[] = [];
  const now = rows.filter(
    (r) =>
      r.month === month && r.amount > 0 && r.balance > 0 && r.pending === 0,
  );
  for (const r of now) {
    const d = daysBetween(today, r.dueDate);
    const name = firstName(r.tenantName) || "A tenant";
    if (d === 1) {
      out.push({
        kind: "dueTomorrow",
        row: r,
        dedupe: `insight_due:${r.id}:${r.dueDate}`,
        title: `${name}'s rent is due tomorrow`,
        body: `${rupees(r.balance)} due. A friendly heads-up now means fewer late payments.`,
      });
      continue;
    }
    if (d < 0) {
      const h = tenantHistory(rows, r.tenancyId, month, today);
      if (h.late < 2) continue;
      out.push({
        kind: "lateAgain",
        row: r,
        dedupe: `insight_late:${r.tenancyId}:${month}`,
        title: `${name} is late again`,
        body: `${rupees(r.balance)} was due ${-d === 1 ? "yesterday" : `${-d} days ago`}. Late ${h.late} of the last ${h.months} months.`,
      });
    }
  }
  return out;
}
