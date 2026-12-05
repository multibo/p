import { monthLabel, rupees } from "./format.ts";

/**
 * upi://pay link understood by GPay, PhonePe, Paytm, BHIM and bank apps (as a tap or inside a QR code). Without an
 * amount (or with 0) the payer types it in; without a note the app asks for none.
 */
export function upiLink(p: {
  upiId: string;
  name: string;
  amount?: number;
  note?: string;
}) {
  const q = new URLSearchParams({
    pa: p.upiId.trim(),
    pn: (p.name || "Owner").trim().slice(0, 50),
  });
  if (p.amount && p.amount > 0) q.set("am", String(Math.round(p.amount)));
  const note = (p.note ?? "").trim();
  if (note) q.set("tn", note.slice(0, 50));
  q.set("cu", "INR");
  return `upi://pay?${q.toString().replace(/\+/g, "%20")}`;
}

/** The note a rent payment carries in the UPI app ("Rent Nov 2026 Flat 2B"); the Pay sheet and requests share it. */
export const rentUpiNote = (month: string, unitLabel: string) =>
  `Rent ${monthLabel(month)} ${unitLabel}`.trim();

/**
 * A "request money" message for one charge, to send the tenant on WhatsApp (with the QR card where the phone can
 * share images). Most chat apps don't make `upi://` links tappable, so the UPI ID and amount are spelled out too:
 * the tenant can scan the card, tap the link where it works, or pay the UPI ID by hand.
 */
export function upiRequestText(
  c: { tenantName: string; month: string; amount: number; unitLabel: string },
  payee: { name: string; upiId: string },
) {
  const first = c.tenantName.split(/[\s&]/)[0] || "there";
  const link = upiLink({
    upiId: payee.upiId,
    name: payee.name,
    amount: c.amount,
    note: rentUpiNote(c.month, c.unitLabel),
  });
  return [
    `Hi ${first}, here is the UPI request for rent for ${c.unitLabel ? `${c.unitLabel}, ` : ""}${monthLabel(c.month, true)}: ${rupees(c.amount)}.`,
    `UPI ID: ${payee.upiId.trim()}`,
    `Pay: ${link}`,
    `Or scan the QR code with GPay, PhonePe, Paytm or BHIM. Then tap "I have paid" in the pOS app. Thank you! – ${payee.name || "Owner"}`,
  ].join("\n");
}

/** The same check the Settings screen uses for the owner's UPI ID (name@bank). */
export const validUpiId = (id: string) =>
  /^[\w.-]{2,}@[a-zA-Z][\w.-]*$/.test(id.trim());

function waPhone(phone: string) {
  const d = (phone || "").replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  return d.length === 11 && d.startsWith("0") ? `91${d.slice(1)}` : d;
}
/** "5 November" for a YYYY-MM-DD date. UTC, because the date has no time and must not shift with the device's zone. */
const dueLabel = (dueDate: string) =>
  new Date(dueDate).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
export function whatsappLink(phone: string, text: string) {
  const p = waPhone(phone);
  return `https://wa.me/${p}?text=${encodeURIComponent(text)}`;
}
export function reminderText(
  c: {
    tenantName: string;
    month: string;
    balance: number;
    dueDate: string;
    unitLabel: string;
  },
  owner: string,
) {
  const first = c.tenantName.split(/[\s&]/)[0];
  return `Hi ${first}, a gentle reminder that rent for ${c.unitLabel} for ${monthLabel(c.month, true)} (${rupees(c.balance)}) was due on ${dueLabel(c.dueDate)}. You can pay by UPI from the pOS app and tap "I have paid". Thank you! – ${owner}`;
}
/** A reminder from what the tenant owes in total (quick search's "remind ravi"; no single month to name). */
export function balanceReminderText(
  t: { fullName: string; balance?: number; unitLabel: string },
  owner: string,
) {
  const first = t.fullName.split(/[\s&]/)[0];
  return `Hi ${first}, a gentle reminder that ${rupees(t.balance ?? 0)} rent is pending${t.unitLabel ? ` for ${t.unitLabel}` : ""}. You can pay by UPI from the pOS app and tap "I have paid". Thank you! – ${owner}`;
}
export function telLink(phone: string) {
  const d = (phone || "").replace(/[^\d+]/g, "");
  return `tel:${d.length === 12 && d.startsWith("91") ? `+${d}` : d}`;
}
/** Friendly nudge before the due date (the overdue wording lives in `reminderText`). */
export function upcomingReminderText(
  c: {
    tenantName: string;
    month: string;
    balance: number;
    dueDate: string;
    unitLabel: string;
  },
  owner: string,
) {
  const first = c.tenantName.split(/[\s&]/)[0];
  return `Hi ${first}, a quick heads-up that rent for ${c.unitLabel} for ${monthLabel(c.month, true)} (${rupees(c.balance)}) is due on ${dueLabel(c.dueDate)}. You can pay by UPI from the pOS app and tap "I have paid". Thank you! – ${owner}`;
}
