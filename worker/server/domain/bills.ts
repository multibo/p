import {
  aiConfigured,
  DEFAULT_VISION_MODEL,
  partialReader,
  runVision,
} from "../core/ai.ts";
import { env } from "../core/bindings.ts";
import { todayIST } from "../core/util.ts";
import { cleanProofDate } from "./proofs.ts";
import { cleanLine } from "../../../shared/validate.ts";

/*
 * Expense bills: a photo of a shop bill, an invoice, a UPI payment to a plumber, an electricity bill. The vision
 * model (core/ai.ts, the same one as payments and meters) reads the total, the date, who was paid and what it was for, and
 * picks one of the expense categories. Staff and owners use it from the expense form; a person always checks the
 * filled-in fields before saving. The picture itself isn't stored (expenses have no photo).
 */

export const billAiEnabled = () => aiConfigured() && env("BILL_AI") !== "off";
const MODEL = () =>
  env("BILL_AI_MODEL") ?? env("AI_MODEL") ?? DEFAULT_VISION_MODEL;

/** Same names as CATEGORIES in src/screens/shared/Expenses.tsx. */
export const BILL_CATEGORIES = [
  "Repairs",
  "Maintenance",
  "Utilities",
  "Cleaning",
  "Tax",
  "Insurance",
  "Salary",
  "Other",
] as const;
export type BillCategory = (typeof BILL_CATEGORIES)[number];

export interface BillGuess {
  amount: number | null;
  date: string | null;
  vendor: string;
  category: BillCategory | null;
  note: string;
  confidence: number;
}

export const EMPTY_BILL: BillGuess = {
  amount: null,
  date: null,
  vendor: "",
  category: null,
  note: "",
  confidence: 0,
};

/** Model output is untrusted text too: no NUL or invisible characters, one line, cut without splitting an emoji. */
const str = (v: unknown, max = 80) => cleanLine(v, max);

/** Turns a model reply (an object in JSON mode, or text with a JSON object in it) into a checked guess. */
export function parseBill(raw: unknown): BillGuess {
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
  if (!j) return { ...EMPTY_BILL };
  const n =
    typeof j.amount === "string"
      ? Number(j.amount.replace(/[₹,\s]/g, ""))
      : j.amount;
  const amount =
    typeof n === "number" && Number.isFinite(n) && n > 0 && n < 1e8
      ? Math.round(n)
      : null;
  const cat =
    BILL_CATEGORIES.find(
      (c) => c.toLowerCase() === str(j.category, 30).toLowerCase(),
    ) ?? null;
  const date = cleanProofDate(j.date);
  const conf =
    typeof j.confidence === "number"
      ? Math.min(1, Math.max(0, j.confidence))
      : 0;
  return {
    amount,
    date: date && date <= todayIST() ? date : null,
    vendor: str(j.vendor, 60),
    category: cat,
    note: str(j.note, 80),
    confidence: amount === null ? Math.min(conf, 0.3) : conf,
  };
}

/**
 * Reads an expense bill. Throws when the model can't be reached (the caller answers with an empty guess). `onPartial`
 * gets each checked field as soon as the model has written it (streamed scans, core/stream.ts).
 */
export async function readBillPhoto(
  bytes: ArrayBuffer,
  mimeType: string,
  onPartial?: (partial: Partial<BillGuess>) => void,
): Promise<BillGuess> {
  const prompt = [
    "This picture is a bill, invoice, receipt or payment screenshot for a property expense in India.",
    "Extract: amount (the grand total paid in rupees, number only), date (YYYY-MM-DD), vendor (shop, company or person",
    `paid), category (exactly one of: ${BILL_CATEGORIES.join(", ")}), and note (what it was for, max 8 words, e.g.`,
    "'Plumber: bathroom tap'). Use empty strings or null for anything you can't see. Never guess digits.",
    "confidence is your probability (0 to 1) that the amount is exactly right. Reply with JSON only.",
  ].join(" ");
  const s = { type: "string" };
  const reply = await runVision({
    model: MODEL(),
    prompt,
    bytes,
    mimeType,
    maxTokens: 160,
    onText: onPartial
      ? partialReader<BillGuess>(onPartial, parseBill, [
          "amount",
          "date",
          "vendor",
          "category",
          "note",
        ])
      : undefined,
    schema: {
      type: "object",
      properties: {
        amount: { type: ["number", "null"] },
        date: s,
        vendor: s,
        category: s,
        note: s,
        confidence: { type: "number" },
      },
      required: ["amount", "date", "vendor", "category", "note", "confidence"],
    },
  });
  return parseBill(reply);
}
