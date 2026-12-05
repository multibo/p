/*
 * Rent collection follow-ups on the phone: labels for a month's follow-up state, quick promise dates, the WhatsApp
 * text that fits the situation, and the calls that log what happened (worker/server/collectionRoutes.ts).
 */
import { api, invalidate } from "./api";
import { dateLabel, monthLabel, rupees, todayISO } from "./format";
import { reminderText, upcomingReminderText } from "./links";
import { tr } from "./i18n";
import type { FollowKind, FollowUp, LedgerRow } from "./types";
import type { IconName } from "../components/icons";

export function addDaysISO(d: string, n: number) {
  return new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Short day name with the date ("Fri 5 Dec"), or Today / Tomorrow / Yesterday. */
export function dayLabel(d: string, today = todayISO()) {
  if (d === today) return tr("Today");
  if (d === addDaysISO(today, 1)) return tr("Tomorrow");
  if (d === addDaysISO(today, -1)) return tr("Yesterday");
  const wd = new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(d));
  return `${tr(wd)} ${dateLabel(d)}`;
}

/** The next date (after today) that falls on day `n` of a month: salary days, "I'll pay on the 10th". */
function nextDayOfMonth(today: string, n: number) {
  const [y, m, d] = today.split("-").map(Number);
  const pick =
    d < n ? new Date(Date.UTC(y, m - 1, n)) : new Date(Date.UTC(y, m, n));
  return pick.toISOString().slice(0, 10);
}

/** One-tap promise and follow-up dates: the next few days and the usual salary days. */
export function quickDates(
  today = todayISO(),
  withToday = true,
): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const add = (value: string, label: string) => {
    if (!out.some((o) => o.value === value)) out.push({ value, label });
  };
  if (withToday) add(today, tr("Today"));
  add(addDaysISO(today, 1), tr("Tomorrow"));
  add(addDaysISO(today, 3), tr("In 3 days"));
  add(addDaysISO(today, 7), tr("In a week"));
  for (const n of [1, 5, 10]) {
    const d = nextDayOfMonth(today, n);
    add(d, dateLabel(d));
  }
  return out.sort((a, b) => a.value.localeCompare(b.value));
}

export type Tone = "red" | "purple" | "blue" | "gray" | "orange" | "green";

/** The badge a ledger line shows for its follow-up, or null when there's nothing worth saying. */
export function followBadge(
  f: FollowUp | null | undefined,
  today = todayISO(),
): { text: string; tone: Tone; icon: IconName } | null {
  if (!f) return null;
  switch (f.state) {
    case "broken":
      return {
        text: tr("Promise missed · {date}", { date: dateLabel(f.promiseOn) }),
        tone: "red",
        icon: "alert",
      };
    case "promised":
      return {
        text:
          f.promiseOn === today
            ? tr("Promised today")
            : tr("Promised {date}", {
                date: dayLabel(f.promiseOn ?? today, today),
              }),
        tone: "purple",
        icon: "calendar",
      };
    case "follow_up":
      return { text: tr("Follow up today"), tone: "orange", icon: "bell" };
    case "waiting":
      return {
        text: tr("On hold till {date}", {
          date: dayLabel(f.followUpOn ?? today, today),
        }),
        tone: "gray",
        icon: "clock",
      };
  }
  if (f.lastKind === "remind" && f.remindedAt)
    return {
      text: tr("Reminded {when}", { when: ago(f.remindedAt) }),
      tone: "blue",
      icon: "chat",
    };
  return null;
}

/** "today", "yesterday", "3 days ago" for a timestamp. */
export function ago(iso: string, today = todayISO()) {
  const d = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date(iso));
  const days = Math.round((Date.parse(today) - Date.parse(d)) / 86_400_000);
  if (days <= 0) return tr("today");
  if (days === 1) return tr("yesterday");
  return tr("{n} days ago", { n: days });
}

export const KIND: Record<
  FollowKind | "remind",
  { label: string; icon: IconName; tone: string }
> = {
  promise: {
    label: "Promised to pay",
    icon: "calendar",
    tone: "var(--purple-fill)",
  },
  call: { label: "Spoke to them", icon: "phone", tone: "var(--accent-fill)" },
  no_answer: { label: "No answer", icon: "phone", tone: "var(--gray-text)" },
  visit: { label: "Visited", icon: "home", tone: "var(--indigo)" },
  note: { label: "Note", icon: "pencil", tone: "var(--teal)" },
  snooze: { label: "Follow up later", icon: "clock", tone: "var(--orange)" },
  remind: { label: "WhatsApp reminder", icon: "chat", tone: "#1c9d4f" },
};

/** The WhatsApp message that fits: a heads-up before the due date, a nudge after a missed promise, or the reminder. */
export function smartReminder(
  r: Pick<
    LedgerRow,
    | "tenantName"
    | "month"
    | "balance"
    | "dueDate"
    | "unitLabel"
    | "overdue"
    | "followUp"
  >,
  owner: string,
  today = todayISO(),
) {
  const f = r.followUp;
  if (f?.state === "broken" && f.promiseOn) {
    const first = r.tenantName.split(/[\s&]/)[0];
    return `Hi ${first}, following up on rent for ${r.unitLabel} for ${monthLabel(r.month, true)}. You'd mentioned you would pay by ${dateLabel(f.promiseOn)}, and ${rupees(r.balance)} is still pending. Please pay by UPI from the pOS app and tap "I have paid", or let me know when to expect it. Thank you! – ${owner}`;
  }
  if (!r.overdue && r.dueDate >= today) return upcomingReminderText(r, owner);
  return reminderText(r, owner);
}

/** Everything that shows follow-ups. */
export function refreshFollowUps() {
  invalidate(
    "/api/ledger",
    "/api/dashboard",
    "/api/collections",
    "/api/charges",
    "/api/reminders",
    "/api/tenants",
  );
}

export interface FollowInput {
  kind: FollowKind;
  note?: string;
  promiseOn?: string | null;
  promiseAmount?: number | null;
  followUpOn?: string | null;
}

export async function logFollowUp(chargeId: number, input: FollowInput) {
  await api(`/api/charges/${chargeId}/followups`, { body: input });
  refreshFollowUps();
}

export async function logFollowUps(ids: number[], input: FollowInput) {
  await api(`/api/charges/bulk/followups`, { body: { ...input, ids } });
  refreshFollowUps();
}

/** Logs WhatsApp reminders (the message itself goes out from WhatsApp). Never throws: the reminder was sent anyway. */
export function markReminded(ids: number[]) {
  if (!ids.length) return;
  void api(`/api/charges/bulk/reminded`, { body: { ids } })
    .then(refreshFollowUps)
    .catch(() => {
      /* the reminder itself went out on WhatsApp; only the log entry failed */
    });
}
