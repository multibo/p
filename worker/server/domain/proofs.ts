import { and, eq, inArray, sql } from "drizzle-orm";
import {
  charges,
  db,
  paymentProofs,
  payments,
  syncStamps,
  tenancies,
  units,
  properties,
} from "../../db/index.ts";
import {
  aiConfigured,
  DEFAULT_VISION_MODEL,
  partialReader,
  runVision,
} from "../core/ai.ts";
import { env } from "../core/bindings.ts";
import { signKeys } from "../core/http.ts";
import { todayIST } from "../core/util.ts";
import { cleanLine, UTR_SQL_KEY } from "../../../shared/validate.ts";
import type { LedgerRow, Workspace } from "./data.ts";

/*
 * Payment proofs: a screenshot or photo of a payment (UPI success screen, bank SMS, a WhatsApp chat with a receipt).
 *
 *  1. `readPaymentProof` asks the vision model (core/ai.ts, the same one that reads meters) for the amount,
 *     date, payer, payee, UTR / transaction id, the app it came from, and, for a WhatsApp screenshot, the name or
 *     number of the chat at the top of the screen.
 *  2. `matchTenancies` ranks the owner's tenants against what was read (phone number, UPI handle, name, the WhatsApp
 *     chat, and whether the amount matches what is due), so the receipt lands on the right tenant without searching.
 *  3. `proofWarnings` flags what a person should double-check: a failed payment, a UTR already used, a payee that
 *     isn't the owner, an amount that doesn't match.
 *
 * The person always reviews and confirms; nothing is saved from the AI reply alone.
 */

export const proofAiEnabled = () => aiConfigured() && env("PROOF_AI") !== "off";
const MODEL = () =>
  env("PROOF_AI_MODEL") ??
  env("AI_MODEL") ??
  env("METER_AI_MODEL") ??
  DEFAULT_VISION_MODEL;

export interface ProofGuess {
  amount: number | null;
  paidOn: string | null;
  payerName: string;
  payerUpi: string;
  payerPhone: string;
  payeeName: string;
  payeeUpi: string;
  utr: string;
  app: string;
  method: "upi" | "bank" | "cash" | null;
  status: "success" | "pending" | "failed" | "unknown";
  /** Name or number at the top of a WhatsApp chat screenshot (who the picture was sent to or received from). */
  chatContact: string;
  confidence: number;
  note: string;
}

const EMPTY: ProofGuess = {
  amount: null,
  paidOn: null,
  payerName: "",
  payerUpi: "",
  payerPhone: "",
  payeeName: "",
  payeeUpi: "",
  utr: "",
  app: "",
  method: null,
  status: "unknown",
  chatContact: "",
  confidence: 0,
  note: "",
};

/** Model output is untrusted text too: no NUL or invisible characters, one line, cut without splitting an emoji. */
const str = (v: unknown, max = 80) => cleanLine(v, max);

/** `2026-11-28`, `28/11/2026`, `28 Nov 2026`, `Nov 28, 2026` → YYYY-MM-DD (never in the future). */
export function cleanProofDate(v: unknown): string | null {
  const s = str(v, 40);
  if (!s) return null;
  let y = 0,
    m = 0,
    d = 0;
  const months = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
  ];
  let r: RegExpMatchArray | null;
  if ((r = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)))
    [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/)))
    [d, m, y] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})\s*([A-Za-z]{3})[a-z]*,?\s*(\d{2,4})/)))
    [d, m, y] = [+r[1], months.indexOf(r[2].toLowerCase()) + 1, +r[3]];
  else if ((r = s.match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s*(\d{2,4})/)))
    [m, d, y] = [months.indexOf(r[1].toLowerCase()) + 1, +r[2], +r[3]];
  else return null;
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000)) return null;
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso)
    return null;
  return iso > todayIST() ? null : iso;
}

/** Turns a model reply into a ProofGuess. Exported for tests. */
export function parseProof(raw: unknown): ProofGuess {
  let j: Record<string, unknown> | null = null;
  if (raw && typeof raw === "object") j = raw as Record<string, unknown>;
  else if (typeof raw === "string") {
    const m = raw.match(/\{[\s\S]*\}/);
    try {
      j = m ? (JSON.parse(m[0]) as Record<string, unknown>) : null;
    } catch {
      j = null;
    }
  }
  if (!j)
    return {
      ...EMPTY,
      note: "Couldn't read this picture. Fill in the details yourself.",
    };
  const amt =
    typeof j.amount === "string"
      ? Number(j.amount.replace(/[₹,\s]|rs\.?|inr/gi, ""))
      : j.amount;
  const amount =
    typeof amt === "number" && Number.isFinite(amt) && amt > 0 && amt < 1e8
      ? Math.round(amt)
      : null;
  const utr = str(j.utr, 40).replace(/[^A-Za-z0-9]/g, "");
  const phone = str(j.payerPhone, 20).replace(/\D/g, "").slice(-10);
  const statusRaw = str(j.status).toLowerCase();
  const status: ProofGuess["status"] = /fail|declin|revers/.test(statusRaw)
    ? "failed"
    : /pend|process/.test(statusRaw)
      ? "pending"
      : /succ|paid|complet|sent|receiv|credit|debit/.test(statusRaw)
        ? "success"
        : "unknown";
  const methodRaw = str(j.method).toLowerCase();
  const method: ProofGuess["method"] = /upi/.test(methodRaw)
    ? "upi"
    : /bank|neft|imps|rtgs|transfer/.test(methodRaw)
      ? "bank"
      : /cash/.test(methodRaw)
        ? "cash"
        : utr || str(j.payerUpi) || str(j.payeeUpi)
          ? "upi"
          : null;
  const conf =
    typeof j.confidence === "number"
      ? Math.min(1, Math.max(0, j.confidence))
      : 0;
  return {
    amount,
    paidOn: cleanProofDate(j.paidOn),
    payerName: str(j.payerName),
    payerUpi: str(j.payerUpi, 60).toLowerCase(),
    payerPhone: phone.length === 10 ? phone : "",
    payeeName: str(j.payeeName),
    payeeUpi: str(j.payeeUpi, 60).toLowerCase(),
    utr: utr.length >= 6 ? utr : "",
    app: str(j.app, 30),
    method,
    status,
    chatContact: str(j.chatContact),
    confidence: amount === null ? Math.min(conf, 0.3) : conf,
    note: str(j.note, 120),
  };
}

/**
 * Reads a payment screenshot. Throws when the model can't be reached (the caller answers with an empty guess).
 * `onPartial` gets each checked field as soon as the model has written it (streamed scans, core/stream.ts), so the
 * phone shows the amount while the rest is still being read.
 */
export async function readPaymentProof(
  bytes: ArrayBuffer,
  mimeType: string,
  onPartial?: (partial: Partial<ProofGuess>) => void,
): Promise<ProofGuess> {
  const prompt = [
    "This picture shows proof of a rent payment in India: a UPI app success screen (Google Pay, PhonePe, Paytm, BHIM,",
    "a bank app), a bank SMS or statement, a cash receipt, or a WhatsApp chat screenshot containing one of these.",
    "Extract: amount (rupees, number only), paidOn (date of the payment as YYYY-MM-DD), payerName and payerUpi and",
    "payerPhone (the person who paid / sent money / 'From'), payeeName and payeeUpi (who received it / 'To' / 'Paid to'),",
    "utr (the UPI transaction id, UTR, UPI Ref No., bank reference or transaction ID, digits and letters only),",
    "app (Google Pay, PhonePe, Paytm, BHIM, bank name, SMS, cash receipt…), method (upi, bank or cash),",
    "status (success, pending or failed as shown), and chatContact: if this is a WhatsApp screenshot, the contact name",
    "or phone number shown in the chat header at the top, else an empty string.",
    "Use empty strings or null for anything you can't see. Never guess digits.",
    "confidence is your probability (0 to 1) that amount and utr are exactly right. note is a short remark (max 80 chars).",
    "Reply with JSON only.",
  ].join(" ");
  const s = { type: "string" };
  const reply = await runVision({
    model: MODEL(),
    prompt,
    bytes,
    mimeType,
    maxTokens: 300,
    onText: onPartial
      ? partialReader<ProofGuess>(onPartial, parseProof, [
          "amount",
          "paidOn",
          "payerName",
          "utr",
          "app",
        ])
      : undefined,
    schema: {
      type: "object",
      properties: {
        amount: { type: ["number", "null"] },
        paidOn: s,
        payerName: s,
        payerUpi: s,
        payerPhone: s,
        payeeName: s,
        payeeUpi: s,
        utr: s,
        app: s,
        method: s,
        status: s,
        chatContact: s,
        confidence: { type: "number" },
        note: s,
      },
      required: [
        "amount",
        "paidOn",
        "payerName",
        "utr",
        "status",
        "confidence",
        "note",
      ],
    },
  });
  return parseProof(reply);
}

/* ---------- matching a proof to a tenant ---------- */

export interface TenancyMatch {
  tenancyId: number;
  tenantId: number;
  tenantName: string;
  tenantPhone: string;
  unitLabel: string;
  propertyName: string;
  /** Oldest month with something still due (the payment is spread from there). */
  chargeId: number | null;
  month: string | null;
  due: number;
  score: number;
  reasons: string[];
}

const digits = (s: string) => s.replace(/\D/g, "").slice(-10);
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-zऀ-ॿ\s]/g, " ")
    .split(/\s+/)
    .filter(
      (w) =>
        w.length > 1 &&
        !["mr", "mrs", "ms", "shri", "smt", "dr", "the"].includes(w),
    );

/** 0..1: how much of the tenant's name appears in the text (first names count most). */
function nameScore(tenantName: string, text: string): number {
  const tw = words(tenantName);
  const xw = new Set(words(text));
  if (!tw.length || !xw.size) return 0;
  let hit = 0;
  tw.forEach((w, i) => {
    const weight = i === 0 ? 2 : 1;
    if (xw.has(w)) hit += weight;
    else if (
      w.length >= 4 &&
      [...xw].some((x) => x.length >= 4 && (x.startsWith(w) || w.startsWith(x)))
    )
      hit += weight * 0.6;
  });
  return Math.min(1, hit / (tw.length + 1));
}

/**
 * Ranks the workspace's current tenancies against what the picture shows. A phone number (from the payer, a UPI
 * handle like 98xxxxxx10@ybl, or the WhatsApp chat header) is near-certain; a name is good; the exact amount due
 * breaks ties. Returns the best few, best first.
 */
export function matchTenancies(
  ws: Workspace,
  ledger: LedgerRow[],
  g: ProofGuess,
): TenancyMatch[] {
  const phones = [
    g.payerPhone,
    digits(g.payerUpi.split("@")[0] ?? ""),
    digits(g.chatContact),
  ].filter((p) => p.length === 10);
  const names = [
    g.payerName,
    g.chatContact,
    g.payerUpi.split("@")[0]?.replace(/[._\d]/g, " ") ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const unitById = new Map(ws.unitRows.map((u) => [u.id, u]));
  const propById = new Map(ws.props.map((p) => [p.id, p]));
  const tenantById = new Map(ws.tenantRows.map((t) => [t.id, t]));
  const out: TenancyMatch[] = [];
  for (const tn of ws.tenancyRows) {
    if (tn.status !== "active") continue;
    const t = tenantById.get(tn.tenantId);
    const u = unitById.get(tn.unitId);
    if (!t || !u) continue;
    const open = ledger
      .filter((r) => r.tenancyId === tn.id && r.balance > 0)
      .sort((a, b) => a.month.localeCompare(b.month));
    const due = open.reduce((s, r) => s + r.balance, 0);
    const reasons: string[] = [];
    let score = 0;
    const tp = digits(t.phone ?? "");
    if (tp.length === 10 && phones.includes(tp)) {
      score += 70;
      reasons.push(
        phones[0] === tp && g.payerPhone
          ? "Payer's phone number"
          : "Phone number matches",
      );
    }
    const ns = nameScore(t.fullName, names);
    if (ns > 0.3) {
      score += Math.round(ns * 45);
      reasons.push(
        g.chatContact && nameScore(t.fullName, g.chatContact) > 0.3
          ? "WhatsApp chat name"
          : "Payer name",
      );
    }
    if (g.amount) {
      if (open.some((r) => r.balance === g.amount) || due === g.amount) {
        score += 20;
        reasons.push("Amount matches what's due");
      } else if (Math.abs(tn.rent - g.amount) <= Math.max(50, tn.rent * 0.01)) {
        score += 12;
        reasons.push("Amount matches the rent");
      }
    }
    if (due > 0) score += 3;
    out.push({
      tenancyId: tn.id,
      tenantId: tn.tenantId,
      tenantName: t.fullName,
      tenantPhone: t.phone ?? "",
      unitLabel: u.label,
      propertyName: propById.get(u.propertyId)?.name ?? "",
      chargeId: open[0]?.id ?? null,
      month: open[0]?.month ?? null,
      due,
      score: Math.min(100, score),
      reasons,
    });
  }
  return out.sort((a, b) => b.score - a.score || b.due - a.due);
}

/** Things worth a second look before confirming. */
export async function proofWarnings(
  ownerId: string,
  g: ProofGuess,
  owner: { upiId?: string | null; fullName?: string | null } | null,
  best: TenancyMatch | null,
): Promise<string[]> {
  const w: string[] = [];
  if (g.status === "failed") w.push("The picture says this payment failed.");
  if (g.status === "pending")
    w.push("The picture says this payment is still processing.");
  if (g.utr) {
    const [dup] = await db
      .select({
        id: payments.id,
        amount: payments.amount,
        paidOn: payments.paidOn,
      })
      .from(payments)
      .innerJoin(charges, eq(payments.chargeId, charges.id))
      .innerJoin(tenancies, eq(charges.tenancyId, tenancies.id))
      .innerJoin(units, eq(tenancies.unitId, units.id))
      .innerJoin(properties, eq(units.propertyId, properties.id))
      .where(
        and(
          eq(properties.ownerId, ownerId),
          // Compared the way UTRs are stored, so rows with spaces or lower case (a restore, a manual edit) match too.
          sql`${sql.raw(UTR_SQL_KEY(`"payments"."utr"`))} = ${g.utr.replace(/[^A-Za-z0-9]/g, "").toUpperCase()}`,
          inArray(payments.status, ["pending", "confirmed"]),
        ),
      )
      .limit(1);
    if (dup)
      w.push(
        `This UTR was already used for a payment on ${dup.paidOn}. It may be a duplicate.`,
      );
  }
  const upi = (owner?.upiId ?? "").toLowerCase();
  if (upi && g.payeeUpi && g.payeeUpi.includes("@") && g.payeeUpi !== upi)
    w.push(`Paid to ${g.payeeUpi}, not your UPI ID ${upi}.`);
  if (best && g.amount && best.due > 0 && g.amount > best.due)
    w.push(
      `₹${g.amount.toLocaleString("en-IN")} is more than the ₹${best.due.toLocaleString("en-IN")} due now.`,
    );
  if (
    g.paidOn &&
    g.paidOn < new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10)
  )
    w.push("This payment is more than 45 days old.");
  return w;
}

/* ---------- storing and showing proofs ---------- */

/** Links a proof picture (already validated as the caller's upload) to a payment. One proof per payment. */
export async function attachProof(
  ownerId: string,
  paymentId: number,
  photoKey: string,
  uploadedBy: string,
  details: Record<string, unknown> = {},
) {
  await db
    .insert(paymentProofs)
    .values({ ownerId, paymentId, photoKey, uploadedBy, details })
    .onConflictDoUpdate({
      target: paymentProofs.paymentId,
      set: { photoKey, uploadedBy, details },
    });
}

/** Signed picture links for these payments (one query). */
export async function proofUrls(
  paymentIds: number[],
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!paymentIds.length) return out;
  const rows = await db
    .select({ paymentId: paymentProofs.paymentId, key: paymentProofs.photoKey })
    .from(paymentProofs)
    .where(inArray(paymentProofs.paymentId, paymentIds));
  if (!rows.length) return out;
  const urls = await signKeys(rows.map((r) => r.key));
  rows.forEach((r, i) => out.set(r.paymentId, urls[i]));
  return out;
}

/** Keeps only the fields worth storing from a client-sent AI reading. */
export function cleanDetails(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object") return {};
  const g = parseProof(v);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(g))
    if (val !== "" && val !== null && k !== "note") out[k] = val;
  return out;
}

/* ---------- live sync ---------- */

/** Marks the workspace as changed. Never throws: a missed bump only delays a refresh by one poll. */
export async function bumpSync(ownerId: string) {
  try {
    await db
      .insert(syncStamps)
      .values({ ownerId, version: 1, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: syncStamps.ownerId,
        set: { version: sql`${syncStamps.version} + 1`, updatedAt: new Date() },
      });
  } catch (e) {
    console.error("sync bump failed", e);
  }
}

export async function syncVersion(ownerId: string): Promise<number> {
  const [r] = await db
    .select({ v: syncStamps.version })
    .from(syncStamps)
    .where(eq(syncStamps.ownerId, ownerId));
  return r?.v ?? 0;
}
