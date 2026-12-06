/**
 * Payment proofs (worker/server/domain/proofs.ts): turning the vision model's reply into a clean guess, reading the
 * dates people's apps print, and ranking the owner's tenants against what the picture shows. Pure functions only;
 * nothing here touches the database or the AI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanDetails,
  cleanProofDate,
  matchTenancies,
  parseProof,
  type ProofGuess,
} from "../../worker/server/domain/proofs.ts";
import { todayIST } from "../../worker/server/core/util.ts";
import type { LedgerRow, Workspace } from "../../worker/server/domain/data.ts";

const UNREADABLE: ProofGuess = {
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
  note: "Couldn't read this picture. Fill in the details yourself.",
};

/* ---------- parseProof ---------- */

const gpay = {
  amount: "₹12,500.00",
  paidOn: "28/10/2025",
  payerName: "  Ravi Kumar ",
  payerUpi: "Ravi.Kumar@OKSBI",
  payerPhone: "+91 98765-43210",
  payeeName: "Asha",
  payeeUpi: "asha@ybl",
  utr: "5301 2345 6789",
  app: "Google Pay",
  method: "UPI",
  status: "Payment Successful",
  chatContact: "",
  confidence: 0.92,
  note: "Clear screenshot",
};

const gpayGuess: ProofGuess = {
  amount: 12500,
  paidOn: "2025-10-28",
  payerName: "Ravi Kumar",
  payerUpi: "ravi.kumar@oksbi",
  payerPhone: "9876543210",
  payeeName: "Asha",
  payeeUpi: "asha@ybl",
  utr: "530123456789",
  app: "Google Pay",
  method: "upi",
  status: "success",
  chatContact: "",
  confidence: 0.92,
  note: "Clear screenshot",
};

test("a model reply object is normalised: rupee amount, Indian date, lower-case UPI, 10-digit phone, bare UTR", () => {
  assert.deepEqual(parseProof(gpay), gpayGuess);
});

test("a text reply is read from the JSON inside it, code fences and chatter included", () => {
  const text = `Sure! Here is what I found:\n\`\`\`json\n${JSON.stringify(gpay, null, 2)}\n\`\`\`\nLet me know.`;
  assert.deepEqual(parseProof(text), gpayGuess);
  assert.deepEqual(parseProof(JSON.stringify(gpay)), gpayGuess);
});

test("amounts: rupee signs, Rs., INR, commas and paise are handled and rounded to whole rupees", () => {
  const amount = (v: unknown) => parseProof({ amount: v }).amount;
  assert.equal(amount("₹12,500.00"), 12500);
  assert.equal(amount("₹ 1,00,000"), 100000);
  assert.equal(amount("Rs. 1,500"), 1500);
  assert.equal(amount("rs 750"), 750);
  assert.equal(amount("INR 2500"), 2500);
  assert.equal(amount("12,500.75"), 12501);
  assert.equal(amount(4999.6), 5000);
  assert.equal(amount(8000), 8000);
});

test("amounts that aren't a believable payment are dropped", () => {
  for (const v of [
    0,
    -500,
    "-500",
    "",
    "abc",
    "12.5.0",
    null,
    undefined,
    1e8,
    Infinity,
    Number.NaN,
    true,
  ]) {
    assert.equal(parseProof({ amount: v }).amount, null, `amount ${String(v)}`);
  }
});

test("status words from apps and banks map to success, pending or failed", () => {
  const status = (v: unknown) => parseProof({ status: v }).status;
  for (const v of [
    "SUCCESS",
    "Payment Successful",
    "Paid",
    "Completed",
    "Sent",
    "Received",
    "Credited",
    "Debited",
  ])
    assert.equal(status(v), "success", v);
  for (const v of ["Pending", "Processing", "in process"])
    assert.equal(status(v), "pending", v);
  for (const v of ["Failed", "Payment failed", "Declined", "Reversed"])
    assert.equal(status(v), "failed", v);
  for (const v of ["", "maybe", null, 1])
    assert.equal(status(v), "unknown", String(v));
});

test("method is read from the label, else inferred as UPI from a UTR or UPI handle", () => {
  const method = (j: Record<string, unknown>) => parseProof(j).method;
  assert.equal(method({ method: "UPI" }), "upi");
  assert.equal(method({ method: "NEFT" }), "bank");
  assert.equal(method({ method: "IMPS" }), "bank");
  assert.equal(method({ method: "RTGS" }), "bank");
  assert.equal(method({ method: "Bank transfer" }), "bank");
  assert.equal(method({ method: "Cash receipt" }), "cash");
  assert.equal(method({ utr: "530123456789" }), "upi");
  assert.equal(method({ payerUpi: "ravi@oksbi" }), "upi");
  assert.equal(method({ payeeUpi: "asha@ybl" }), "upi");
  assert.equal(method({ method: "Cheque" }), null);
  assert.equal(method({}), null);
});

test("UTRs keep only letters and digits, and anything shorter than 6 characters is dropped", () => {
  const utr = (v: unknown) => parseProof({ utr: v }).utr;
  assert.equal(utr("5301 2345 6789"), "530123456789");
  assert.equal(utr("T2611-2812-3456"), "T261128123456");
  assert.equal(utr(" #AXIS/0098765 "), "AXIS0098765");
  assert.equal(utr("12345"), "");
  assert.equal(utr("--"), "");
  assert.equal(utr(530123456789), "");
});

test("payer phones keep the last 10 digits; anything shorter is dropped", () => {
  const phone = (v: unknown) => parseProof({ payerPhone: v }).payerPhone;
  assert.equal(phone("+91 98765 43210"), "9876543210");
  assert.equal(phone("09876543210"), "9876543210");
  assert.equal(phone("98765"), "");
  assert.equal(phone(9876543210), "");
});

test("confidence is clamped to 0..1, and capped at 0.3 when no amount could be read", () => {
  assert.equal(parseProof({ amount: 500, confidence: 3 }).confidence, 1);
  assert.equal(parseProof({ amount: 500, confidence: -1 }).confidence, 0);
  assert.equal(parseProof({ amount: 500, confidence: "high" }).confidence, 0);
  assert.equal(parseProof({ amount: null, confidence: 0.9 }).confidence, 0.3);
  assert.equal(parseProof({ amount: "abc", confidence: 0.1 }).confidence, 0.1);
});

test("text fields are trimmed and cut to length; non-strings become empty", () => {
  const g = parseProof({
    payerName: "a".repeat(100),
    app: "b".repeat(50),
    note: "c".repeat(200),
    payeeName: 42,
  });
  assert.equal(g.payerName.length, 80);
  assert.equal(g.app.length, 30);
  assert.equal(g.note.length, 120);
  assert.equal(g.payeeName, "");
  assert.equal(
    parseProof({ chatContact: "  Ravi (G-1)  " }).chatContact,
    "Ravi (G-1)",
  );
});

test("junk, empty and unparseable replies give an empty guess that asks the person to fill it in", () => {
  for (const raw of [
    null,
    undefined,
    "",
    "   ",
    "I can't read this image.",
    "{not json}",
    "{amount: }",
    42,
    true,
  ]) {
    assert.deepEqual(
      parseProof(raw),
      UNREADABLE,
      `reply ${JSON.stringify(raw)}`,
    );
  }
});

test("an empty object is read as nothing found, without the unreadable note", () => {
  assert.deepEqual(parseProof({}), { ...UNREADABLE, note: "" });
});

test("cleanDetails keeps only the fields that were read (and never the note)", () => {
  assert.deepEqual(cleanDetails(null), {});
  assert.deepEqual(cleanDetails("₹500"), {});
  assert.deepEqual(
    cleanDetails({
      amount: "₹500",
      utr: "123456",
      note: "blurry",
      payerName: "",
    }),
    {
      amount: 500,
      utr: "123456",
      method: "upi",
      status: "unknown",
      confidence: 0,
    },
  );
});

/* ---------- cleanProofDate ---------- */

test("ISO dates, with or without a time, become YYYY-MM-DD", () => {
  assert.equal(cleanProofDate("2025-03-07"), "2025-03-07");
  assert.equal(cleanProofDate("2025-3-7"), "2025-03-07");
  assert.equal(cleanProofDate("2025-03-07T10:15:00+05:30"), "2025-03-07");
  assert.equal(cleanProofDate("  2025-03-07  "), "2025-03-07");
});

test("numeric dates are day first (Indian style), with /, - or . and two- or four-digit years", () => {
  assert.equal(cleanProofDate("07/03/2025"), "2025-03-07");
  assert.equal(cleanProofDate("7/3/2025"), "2025-03-07");
  assert.equal(cleanProofDate("07-03-2025"), "2025-03-07");
  assert.equal(cleanProofDate("7.3.25"), "2025-03-07");
  assert.equal(cleanProofDate("03/07/2025"), "2025-07-03");
  assert.equal(cleanProofDate("28/10/2025, 10:42 pm"), "2025-10-28");
});

test("dates with month names, day first or month first", () => {
  assert.equal(cleanProofDate("7 Mar 2025"), "2025-03-07");
  assert.equal(cleanProofDate("07 March, 2025"), "2025-03-07");
  assert.equal(cleanProofDate("7Mar25"), "2025-03-07");
  assert.equal(cleanProofDate("28 Oct 2025 at 10:42 PM"), "2025-10-28");
  assert.equal(cleanProofDate("Mar 7, 2025"), "2025-03-07");
  assert.equal(cleanProofDate("March 7 2025"), "2025-03-07");
  assert.equal(cleanProofDate("oct 28, 25"), "2025-10-28");
});

test("impossible dates, unknown months, years before 2000 and non-dates are refused", () => {
  for (const v of [
    "31/02/2025",
    "29/02/2025",
    "2025-13-01",
    "2025-04-31",
    "00/01/2025",
    "15 Foo 2025",
    "1999-12-31",
    "yesterday",
    "",
    "   ",
    null,
    undefined,
    20250307,
  ]) {
    assert.equal(cleanProofDate(v), null, `date ${String(v)}`);
  }
  assert.equal(cleanProofDate("29/02/2024"), "2024-02-29");
});

test("a date in the future is refused; today is fine", () => {
  assert.equal(cleanProofDate("2099-01-01"), null);
  assert.equal(cleanProofDate("01/01/2099"), null);
  const today = todayIST();
  assert.equal(cleanProofDate(today), today);
});

/* ---------- matchTenancies ---------- */

type Property = Workspace["props"][number];
type Unit = Workspace["unitRows"][number];
type Tenant = Workspace["tenantRows"][number];
type Tenancy = Workspace["tenancyRows"][number];

const created = new Date("2025-01-01T00:00:00Z");
const property = (id: number, name: string): Property => ({
  id,
  name,
  address: "",
  ownerId: "owner-1",
  electricityRate: null,
  waterRate: null,
  createdAt: created,
  nameKey: name.toLowerCase(),
});
const unit = (id: number, label: string, propertyId = 1): Unit => ({
  id,
  propertyId,
  label,
  labelKey: label.toLowerCase(),
  type: "2BHK",
  baseRent: 10000,
});
const tenant = (id: number, fullName: string, phone: string): Tenant => ({
  id,
  ownerId: "owner-1",
  userId: null,
  fullName,
  phone,
  email: "",
  idNote: "",
  emergencyContact: "",
  moveInDate: null,
  deposit: 0,
  createdAt: created,
  pan: "",
  clientKey: null,
});
const tenancy = (
  id: number,
  unitId: number,
  tenantId: number,
  rent: number,
  status = "active",
): Tenancy => ({
  id,
  unitId,
  tenantId,
  rent,
  dueDay: 5,
  deposit: 0,
  startDate: "2025-01-01",
  endDate: null,
  status,
  moveOutDate: null,
  escalationType: "none",
  escalationValue: 0,
  escalationEveryMonths: 12,
  escalationRound: 1,
  nextEscalationDate: null,
  lockInMonths: 0,
  noticeDays: 30,
  noticeGivenOn: null,
  rentGstRate: 0,
});
/** Only id, month, balance and tenancyId matter to matching; the rest just satisfies LedgerRow. */
const charge = (
  id: number,
  tenancyId: number,
  month: string,
  balance: number,
  amount = balance,
): LedgerRow => ({
  id,
  month,
  amount,
  extra: 0,
  fees: 0,
  rentPart: null,
  proratedDays: null,
  dueDate: `${month}-05`,
  status: balance > 0 ? "due" : "paid",
  paid: amount - balance,
  pending: 0,
  balance,
  overdue: false,
  tenancyId,
  tenantId: 0,
  tenantName: "",
  tenantPhone: "",
  unitId: 0,
  unitLabel: "",
  propertyId: 1,
  propertyName: "",
  payments: [],
});

// Ravi owes two months of ₹10,000 on G-1, Priya owes ₹12,500 on F-1, Mohan (no phone) is paid up on S-1, and an
// old tenant's ended tenancy and a tenancy whose tenant record is missing must never be suggested.
const ws: Workspace = {
  props: [property(1, "Lakshmi Nilaya")],
  unitRows: [unit(10, "G-1"), unit(11, "F-1"), unit(12, "S-1")],
  tenantRows: [
    tenant(100, "Ravi Kumar", "+91 98765 43210"),
    tenant(101, "Priya Sharma", "9123456780"),
    tenant(102, "Mohan Das", ""),
    tenant(103, "Old Tenant", "9000000001"),
  ],
  tenancyRows: [
    tenancy(1, 10, 100, 10000),
    tenancy(2, 11, 101, 12500),
    tenancy(3, 12, 102, 8000),
    tenancy(4, 12, 103, 8000, "ended"),
    tenancy(5, 11, 999, 9000),
  ],
};
const ledger: LedgerRow[] = [
  charge(502, 1, "2026-11", 10000),
  charge(500, 1, "2026-09", 0, 10000),
  charge(501, 1, "2026-10", 10000),
  charge(503, 2, "2026-11", 12500),
  charge(504, 3, "2026-11", 0, 8000),
  charge(505, 4, "2026-11", 8000),
];

const guess = (g: Partial<ProofGuess>): ProofGuess => ({
  ...UNREADABLE,
  note: "",
  ...g,
});
const ranked = (g: Partial<ProofGuess>) =>
  matchTenancies(ws, ledger, guess(g)).map((m) => [
    m.tenantName,
    m.score,
    m.reasons,
  ]);

test("with nothing read, every current tenancy is listed, those with something due first", () => {
  const out = matchTenancies(ws, ledger, guess({}));
  assert.deepEqual(
    out.map((m) => [m.tenancyId, m.score, m.due]),
    [
      [1, 3, 20000],
      [2, 3, 12500],
      [3, 0, 0],
    ],
  );
  assert.deepEqual(out[0], {
    tenancyId: 1,
    tenantId: 100,
    tenantName: "Ravi Kumar",
    tenantPhone: "+91 98765 43210",
    unitLabel: "G-1",
    propertyName: "Lakshmi Nilaya",
    chargeId: 501,
    month: "2026-10",
    due: 20000,
    score: 3,
    reasons: [],
  });
  assert.equal(out[2].chargeId, null);
  assert.equal(out[2].month, null);
});

test("the payer's phone number is near-certain, whatever format the tenant's number was saved in", () => {
  assert.deepEqual(ranked({ payerPhone: "9876543210" })[0], [
    "Ravi Kumar",
    73,
    ["Payer's phone number"],
  ]);
});

test("a phone number inside the UPI handle matches too", () => {
  assert.deepEqual(ranked({ payerUpi: "9123456780@ybl" })[0], [
    "Priya Sharma",
    73,
    ["Phone number matches"],
  ]);
});

test("the payer's name matches, the first name counting most", () => {
  assert.deepEqual(ranked({ payerName: "RAVI KUMAR" })[0], [
    "Ravi Kumar",
    48,
    ["Payer name"],
  ]);
  assert.deepEqual(ranked({ payerName: "Mr. Ravi" })[0], [
    "Ravi Kumar",
    33,
    ["Payer name"],
  ]);
  // A surname alone counts for much less.
  assert.deepEqual(ranked({ payerName: "Kumar" })[0], [
    "Ravi Kumar",
    18,
    ["Payer name"],
  ]);
  assert.deepEqual(ranked({ payerName: "Suresh" })[0], ["Ravi Kumar", 3, []]);
});

test("a name in the UPI handle is read with dots, underscores and digits as spaces", () => {
  assert.deepEqual(ranked({ payerUpi: "priya.sharma_91@okhdfc" })[0], [
    "Priya Sharma",
    48,
    ["Payer name"],
  ]);
});

test("the WhatsApp chat header counts: a contact name, or a phone number", () => {
  assert.deepEqual(ranked({ chatContact: "Priya Sharma F-1" })[0], [
    "Priya Sharma",
    48,
    ["WhatsApp chat name"],
  ]);
  assert.deepEqual(ranked({ chatContact: "+91 98765 43210" })[0], [
    "Ravi Kumar",
    73,
    ["Phone number matches"],
  ]);
});

test("the amount due, or the rent, breaks ties", () => {
  assert.deepEqual(ranked({ amount: 12500 })[0], [
    "Priya Sharma",
    23,
    ["Amount matches what's due"],
  ]);
  assert.deepEqual(ranked({ amount: 20000 })[0], [
    "Ravi Kumar",
    23,
    ["Amount matches what's due"],
  ]);
  assert.deepEqual(ranked({ amount: 10000 })[0], [
    "Ravi Kumar",
    23,
    ["Amount matches what's due"],
  ]);
  // Mohan owes nothing, but ₹8,040 is within ₹80 (1%) of his rent; the others are then ordered by what they owe.
  assert.deepEqual(ranked({ amount: 8040 }), [
    ["Mohan Das", 12, ["Amount matches the rent"]],
    ["Ravi Kumar", 3, []],
    ["Priya Sharma", 3, []],
  ]);
});

test("phone, name and amount together are capped at 100", () => {
  assert.deepEqual(
    ranked({
      payerPhone: "9876543210",
      payerName: "Ravi Kumar",
      amount: 20000,
    })[0],
    [
      "Ravi Kumar",
      100,
      ["Payer's phone number", "Payer name", "Amount matches what's due"],
    ],
  );
});

test("ended tenancies and tenancies without a tenant record are never suggested", () => {
  const out = matchTenancies(
    ws,
    ledger,
    guess({ payerPhone: "9000000001", payerName: "Old Tenant", amount: 8000 }),
  );
  assert.deepEqual(out.map((m) => m.tenancyId).sort(), [1, 2, 3]);
  assert.ok(out.every((m) => m.tenantName !== "Old Tenant"));
  assert.deepEqual(
    matchTenancies(
      { ...ws, tenancyRows: [] },
      ledger,
      guess({ payerPhone: "9876543210" }),
    ),
    [],
  );
});
