/** Smart insights on owner Home (src/lib/smart/insights.ts): pure functions over the rent ledger. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildInsights,
  daysBetween,
  daysLate,
  ordinal,
  prevMonth,
  tenantHistory,
} from "../../src/lib/smart/insights.ts";
import type { LedgerRow, Payment } from "../../src/lib/types.ts";

let nextId = 1;
function pay(amount: number, paidOn: string, status = "confirmed"): Payment {
  return {
    id: nextId++,
    amount,
    method: "upi",
    utr: "",
    status,
    paidOn,
    note: "",
    createdAt: `${paidOn}T10:00:00Z`,
  };
}
function row(p: Partial<LedgerRow> & { month: string }): LedgerRow {
  const amount = p.amount ?? 10_000;
  const payments = p.payments ?? [];
  const paid = payments
    .filter((x) => x.status === "confirmed")
    .reduce((s, x) => s + x.amount, 0);
  const pending = payments
    .filter((x) => x.status === "pending")
    .reduce((s, x) => s + x.amount, 0);
  const balance = Math.max(0, amount - paid);
  return {
    id: nextId++,
    amount,
    dueDate: `${p.month}-05`,
    status: balance <= 0 ? "paid" : paid > 0 ? "partial" : "due",
    paid,
    pending,
    balance,
    overdue: false,
    tenancyId: 1,
    tenantId: 1,
    tenantName: "Ravi Kumar",
    tenantPhone: "9876543210",
    unitId: 1,
    unitLabel: "A-101",
    propertyId: 1,
    propertyName: "Green View",
    ...p,
    payments,
  };
}

test("date helpers: day counts, the previous month and ordinals", () => {
  assert.equal(daysBetween("2026-11-01", "2026-11-05"), 4);
  assert.equal(daysBetween("2026-11-05", "2026-11-01"), -4);
  assert.equal(prevMonth("2026-01"), "2025-12");
  assert.equal(prevMonth("2026-11"), "2026-10");
  assert.deepEqual(
    [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal),
    [
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "23rd",
      "101st",
      "111th",
    ],
  );
});

test("daysLate: paid months count from the last confirmed payment, open months from today", () => {
  const paidLate = row({
    month: "2026-09",
    payments: [pay(4000, "2026-09-03"), pay(6000, "2026-09-15")],
  });
  assert.equal(daysLate(paidLate, "2026-11-20"), 10);
  const paidEarly = row({
    month: "2026-10",
    payments: [pay(10_000, "2026-10-02")],
  });
  assert.equal(daysLate(paidEarly, "2026-11-20"), -3);
  const open = row({ month: "2026-11" });
  assert.equal(daysLate(open, "2026-11-12"), 7);
  assert.equal(daysLate(open, "2026-11-04"), null, "not due yet");
  assert.equal(
    daysLate(row({ month: "2026-11", amount: 0 }), "2026-11-12"),
    null,
    "nothing to pay",
  );
  // A rejected payment never counts as paid.
  const rejected = row({
    month: "2026-08",
    payments: [pay(10_000, "2026-08-01", "rejected")],
  });
  assert.equal(daysLate(rejected, "2026-08-10"), 5);
});

test("tenantHistory looks at up to six earlier months and finds the usual pay day", () => {
  const rows = [
    row({ month: "2026-04", payments: [pay(10_000, "2026-04-04")] }),
    row({ month: "2026-05", payments: [pay(10_000, "2026-05-20")] }), // 15 days late
    row({ month: "2026-06", payments: [pay(10_000, "2026-06-05")] }),
    row({ month: "2026-07", payments: [pay(10_000, "2026-07-15")] }), // 10 days late
    row({ month: "2026-08", payments: [pay(10_000, "2026-08-06")] }),
    row({ month: "2026-09", payments: [pay(10_000, "2026-09-05")] }),
    row({ month: "2026-10", payments: [pay(10_000, "2026-10-05")] }),
    row({ month: "2026-11" }),
    row({
      month: "2026-10",
      tenancyId: 2,
      payments: [pay(10_000, "2026-10-30")],
    }), // someone else
  ];
  const h = tenantHistory(rows, 1, "2026-11", "2026-11-02");
  assert.equal(h.months, 6, "April falls outside the six-month window");
  assert.equal(h.paidInFull, 6);
  assert.equal(h.late, 2);
  assert.equal(h.avgLate, 13);
  assert.equal(h.usualDay, 6);
  assert.deepEqual(tenantHistory(rows, 3, "2026-11", "2026-11-02"), {
    months: 0,
    paidInFull: 0,
    late: 0,
    avgLate: 0,
    usualDay: null,
  });
});

test("no rent this month means no cards", () => {
  assert.deepEqual(
    buildInsights([row({ month: "2026-10" })], "2026-11", "2026-11-03"),
    [],
  );
});

test("rent due tomorrow gets a heads-up card with the usual pay day", () => {
  const rows = [
    row({ month: "2026-09", payments: [pay(10_000, "2026-09-04")] }),
    row({ month: "2026-10", payments: [pay(10_000, "2026-10-04")] }),
    row({ month: "2026-11" }),
  ];
  const cards = buildInsights(rows, "2026-11", "2026-11-04");
  const soon = cards.find((c) => c.kind === "dueSoon");
  assert.ok(soon);
  assert.equal(soon.title, "{name}'s rent is due tomorrow");
  assert.deepEqual(soon.titleVars, { name: "Ravi", n: 1 });
  assert.equal(soon.textVars?.day, "4th");
  assert.equal(soon.rows?.length, 1);
  assert.match(soon.id, /^dueSoon:2026-11:/);
});

test("several rents due soon are counted, and a claimed payment is left out", () => {
  const rows = [
    row({
      month: "2026-11",
      tenancyId: 1,
      tenantName: "Ravi Kumar",
      dueDate: "2026-11-05",
    }),
    row({
      month: "2026-11",
      tenancyId: 2,
      tenantName: "Asha Rao",
      dueDate: "2026-11-06",
    }),
    row({
      month: "2026-11",
      tenancyId: 3,
      tenantName: "Meera",
      dueDate: "2026-11-05",
      payments: [pay(10_000, "2026-11-03", "pending")],
    }),
    row({
      month: "2026-11",
      tenancyId: 4,
      tenantName: "Farhan",
      dueDate: "2026-11-20",
    }),
  ];
  const soon = buildInsights(rows, "2026-11", "2026-11-03").find(
    (c) => c.kind === "dueSoon",
  );
  assert.ok(soon);
  assert.equal(soon.title, "{n} rents due in the next 3 days");
  assert.deepEqual(soon.titleVars, { n: 2 });
  assert.equal(soon.textVars?.amount, "₹20,000");
});

test("a tenant late twice in recent months who still owes gets a 'often pays late' card", () => {
  const rows = [
    row({ month: "2026-08", payments: [pay(10_000, "2026-08-20")] }),
    row({ month: "2026-09", payments: [pay(10_000, "2026-09-04")] }),
    row({ month: "2026-10", payments: [pay(10_000, "2026-10-25")] }),
    row({ month: "2026-11", overdue: true }),
  ];
  const late = buildInsights(rows, "2026-11", "2026-11-12").find(
    (c) => c.kind === "late",
  );
  assert.ok(late);
  assert.equal(late.title, "{name} often pays late");
  assert.deepEqual(late.textVars, { late: 2, months: 3, days: 18 });
  assert.equal(late.to, "/tenants/1");
});

test("everything paid shows the celebration instead of a forecast", () => {
  const rows = [
    row({
      month: "2026-11",
      tenancyId: 1,
      payments: [pay(10_000, "2026-11-02")],
    }),
    row({
      month: "2026-11",
      tenancyId: 2,
      payments: [pay(10_000, "2026-11-03")],
    }),
  ];
  const cards = buildInsights(rows, "2026-11", "2026-11-10");
  assert.ok(cards.some((c) => c.kind === "allPaid" && c.textVars?.n === 2));
  assert.ok(!cards.some((c) => c.kind === "forecast"));
});

test("the forecast stays between what is in and what is due, rounded to ₹100", () => {
  const rows = [
    row({
      month: "2026-10",
      tenancyId: 1,
      payments: [pay(10_000, "2026-10-05")],
    }),
    row({ month: "2026-10", tenancyId: 2 }),
    row({
      month: "2026-11",
      tenancyId: 1,
      payments: [pay(10_000, "2026-11-04")],
    }),
    row({ month: "2026-11", tenancyId: 2, tenantName: "Asha Rao" }),
  ];
  const f = buildInsights(rows, "2026-11", "2026-11-20").find(
    (c) => c.kind === "forecast",
  );
  assert.ok(f?.meter);
  assert.equal(f.meter.now, 0.5);
  assert.ok(
    f.meter.expected > 0.5 && f.meter.expected < 1,
    `expected ${f.meter.expected}`,
  );
  const expected = Number(String(f.titleVars?.expected).replace(/[₹,]/g, ""));
  assert.equal(expected % 100, 0);
  assert.equal(f.titleVars?.due, "₹20,000");
  assert.equal(
    f.text,
    "1 tenant still to pay. Forecast from how each tenant paid in recent months.",
  );
});

test("part-paid rent and pace against last month", () => {
  const rows = [
    row({
      month: "2026-10",
      tenancyId: 1,
      payments: [pay(10_000, "2026-10-04")],
    }),
    row({
      month: "2026-10",
      tenancyId: 2,
      payments: [pay(10_000, "2026-10-05")],
    }),
    row({
      month: "2026-11",
      tenancyId: 1,
      payments: [pay(4_000, "2026-11-04")],
    }),
    row({ month: "2026-11", tenancyId: 2, tenantName: "Asha Rao" }),
  ];
  const cards = buildInsights(rows, "2026-11", "2026-11-10", 10);
  const partial = cards.find((c) => c.kind === "partial");
  assert.ok(partial);
  assert.equal(partial.textVars?.amount, "₹6,000");
  const pace = cards.find((c) => c.kind === "pace");
  assert.ok(pace);
  assert.equal(pace.title, "Collections are behind last month");
  assert.deepEqual(pace.textVars, { pts: 80 });
  assert.equal(pace.to, "/rent?view=overdue");
});

test("the card list is capped and every card text has its placeholders filled", () => {
  const rows = [
    row({
      month: "2026-10",
      tenancyId: 1,
      payments: [pay(10_000, "2026-10-04")],
    }),
    row({
      month: "2026-11",
      tenancyId: 1,
      payments: [pay(4_000, "2026-11-04")],
    }),
    row({
      month: "2026-11",
      tenancyId: 2,
      dueDate: "2026-11-11",
      tenantName: "Asha Rao",
    }),
  ];
  const all = buildInsights(rows, "2026-11", "2026-11-10", 10);
  assert.ok(all.length >= 3);
  assert.equal(buildInsights(rows, "2026-11", "2026-11-10", 2).length, 2);
  for (const c of all) {
    for (const [text, vars] of [
      [c.title, c.titleVars],
      [c.text, c.textVars],
    ] as const) {
      for (const m of text.matchAll(/\{(\w+)\}/g))
        assert.ok(vars && m[1] in vars, `${c.kind}: {${m[1]}} has no value`);
    }
  }
});
