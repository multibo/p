/** The assistant's deterministic half (shared/assistant.ts): templates, topic/period parsing and the AI checks. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptReminder,
  acceptReportAnswer,
  acceptRequestSummary,
  amountsIn,
  reminderStage,
  reminderTemplate,
  reportAnswerTemplate,
  reportPeriod,
  reportTopic,
  requestSummaryTemplate,
  type ReminderFacts,
  type ReportFacts,
  type RequestFacts,
} from "../../shared/assistant.ts";

const reminder = (p: Partial<ReminderFacts> = {}): ReminderFacts => ({
  tenantName: "Ravi Kumar",
  unitLabel: "A-101",
  month: "2026-11",
  balance: 12_500,
  dueDate: "2026-11-05",
  today: "2026-11-09",
  owner: "Anita Sharma",
  upiId: "anita@upi",
  ...p,
});

test("reminder stage follows the due date", () => {
  assert.equal(
    reminderStage({ dueDate: "2026-11-05", today: "2026-11-03" }),
    "upcoming",
  );
  assert.equal(
    reminderStage({ dueDate: "2026-11-05", today: "2026-11-05" }),
    "today",
  );
  assert.equal(
    reminderStage({ dueDate: "2026-11-05", today: "2026-11-06" }),
    "overdue",
  );
});

test("reminder templates carry the amount, the home and the sign-off in both languages", () => {
  const en = reminderTemplate(reminder(), "en", "firm");
  assert.match(en, /^Hi Ravi,/);
  assert.match(en, /₹12,500/);
  assert.match(en, /4 days overdue/);
  assert.match(en, /anita@upi/);
  assert.match(en, /– Anita Sharma$/);
  const friendly = reminderTemplate(
    reminder({ today: "2026-11-03" }),
    "en",
    "friendly",
  );
  assert.match(friendly, /due on 5 Nov/);
  const hi = reminderTemplate(reminder(), "hi", "friendly");
  assert.match(hi, /नमस्ते Ravi जी/);
  assert.match(hi, /नवंबर 2026/);
  assert.match(hi, /₹12,500/);
});

test("amounts are read from ₹, Rs and INR", () => {
  assert.deepEqual(
    amountsIn("Pay ₹12,500 now, not Rs 500 or INR 1,00,000"),
    [12_500, 500, 100_000],
  );
});

test("an AI reminder is accepted only with the right amount, the right script and no links", () => {
  const f = reminder();
  const good =
    "Hi Ravi, your rent of ₹12,500 for A-101 is overdue. Please pay today via the pOS app.";
  assert.equal(acceptReminder(good, f, "en"), `${good} – Anita Sharma`);
  assert.equal(acceptReminder(`${good} – Anita`, f, "en"), `${good} – Anita`);
  assert.equal(
    acceptReminder(good.replace("12,500", "13,000"), f, "en"),
    null,
    "wrong amount",
  );
  assert.equal(
    acceptReminder(`${good} Plus ₹200 late fee.`, f, "en"),
    null,
    "invented amount",
  );
  assert.equal(
    acceptReminder(`${good} https://pay.example`, f, "en"),
    null,
    "link",
  );
  assert.equal(
    acceptReminder(good, f, "hi"),
    null,
    "English text for a Hindi draft",
  );
  assert.equal(acceptReminder("Pay ₹12,500", f, "en"), null, "too short");
  assert.equal(acceptReminder(null, f, "en"), null);
});

const request = (p: Partial<RequestFacts> = {}): RequestFacts => ({
  title: "Kitchen tap leaking",
  description: "Water drips all night",
  status: "in_progress",
  priority: "high",
  createdOn: "2026-11-20",
  updatedOn: "2026-11-24",
  today: "2026-11-30",
  unitLabel: "A-101",
  propertyName: "Green View",
  raisedByName: "Ravi",
  assignedName: "Suresh Yadav",
  comments: [
    { authorName: "Suresh", body: "Washer ordered", on: "2026-11-24" },
    { authorName: "Suresh", body: "Marked in progress.", on: "2026-11-24" },
  ],
  ...p,
});

test("request summaries quote the latest real update and suggest the next step", () => {
  const r = requestSummaryTemplate(request(), "en");
  assert.match(r.summary, /“Kitchen tap leaking” is in progress \(urgent\)/);
  assert.match(r.summary, /Latest update from Suresh: “Washer ordered”/);
  assert.equal(r.next, "No update for 6 days. Check in with Suresh.");
  assert.equal(
    requestSummaryTemplate(request({ assignedName: "", status: "open" }), "en")
      .next,
    "Urgent: assign it to a staff member today.",
  );
  assert.match(
    requestSummaryTemplate(request({ status: "done" }), "hi").next,
    /दोबारा खोलें/,
  );
});

test("an AI request summary must be JSON with both fields", () => {
  assert.deepEqual(
    acceptRequestSummary(
      '```json\n{"summary":"Tap leaks; washer ordered.","next":"Fit it."}\n```',
      "en",
    ),
    {
      summary: "Tap leaks; washer ordered.",
      next: "Fit it.",
    },
  );
  assert.equal(acceptRequestSummary("The tap leaks.", "en"), null);
  assert.equal(
    acceptRequestSummary('{"summary":"Tap leaks; washer ordered."}', "en"),
    null,
  );
  assert.equal(
    acceptRequestSummary(
      '{"summary":"Tap leaks; washer ordered.","next":"Fit it."}',
      "hi",
    ),
    null,
  );
});

test("report questions are sorted into topics, in English, Hinglish and Hindi", () => {
  assert.equal(reportTopic("How much did I earn last month?"), "income");
  assert.equal(reportTopic("Who pays late?"), "late");
  assert.equal(reportTopic("What is my taxable rent this year?"), "tax");
  assert.equal(reportTopic("TDS for FY?"), "tax");
  assert.equal(reportTopic("kitna kharcha hua repairs pe"), "expenses");
  assert.equal(reportTopic("कौन सा फ्लैट खाली है"), "occupancy");
  assert.equal(reportTopic("munafa kitna"), "profit");
  assert.equal(reportTopic("How am I doing?"), "overview");
});

test("report periods: financial year, last month, a named month, or the last 12 months", () => {
  const today = "2026-11-30";
  assert.deepEqual(reportPeriod("income this year", today), { kind: "fy" });
  assert.deepEqual(reportPeriod("expenses last month", today), {
    kind: "lastMonth",
  });
  assert.deepEqual(reportPeriod("rent in October", today), {
    kind: "month",
    month: "2026-10",
  });
  assert.deepEqual(reportPeriod("rent in dec", today), {
    kind: "month",
    month: "2025-12",
  });
  assert.deepEqual(reportPeriod("what may I claim", today), { kind: "year" });
  assert.deepEqual(reportPeriod("spent in may", today), {
    kind: "month",
    month: "2026-05",
  });
});

const facts: ReportFacts = {
  period: "FY 2026–27",
  scope: "All properties",
  income: 3_60_000,
  expenses: 45_000,
  profit: 3_15_000,
  billed: 4_00_000,
  collected: 3_60_000,
  collectionRate: 90,
  occupancy: 95,
  units: 4,
  topCategories: [{ category: "Repairs", amount: 30_000 }],
  latePayers: [
    { name: "Ravi Kumar", lateMonths: 3, months: 8, avgDaysLate: 9 },
  ],
  vacancy: [{ unit: "B-2", vacantMonths: 1 }],
  tax: {
    rentReceived: 3_60_000,
    municipalTax: 6_000,
    standardDeduction: 1_06_200,
    taxable: 2_47_800,
  },
  tds: [],
  months: [{ month: "2026-04", income: 45_000, expenses: 5_000 }],
};

test("report templates answer from the numbers", () => {
  assert.equal(
    reportAnswerTemplate(facts, "profit", "en"),
    "FY 2026–27: income ₹3,60,000 less expenses ₹45,000 leaves a profit of ₹3,15,000.",
  );
  assert.match(
    reportAnswerTemplate(facts, "late", "en"),
    /Ravi Kumar \(3 of 8 months\)/,
  );
  assert.match(
    reportAnswerTemplate(facts, "tax", "en"),
    /about ₹2,47,800\. Check with your CA\.$/,
  );
  assert.match(
    reportAnswerTemplate(facts, "expenses", "hi"),
    /Repairs पर: ₹30,000/,
  );
});

test("an AI report answer may only quote numbers from the facts", () => {
  assert.equal(
    acceptReportAnswer("**You earned ₹3,60,000** in FY 2026–27.", facts, "en"),
    "You earned ₹3,60,000 in FY 2026–27.",
  );
  assert.equal(
    acceptReportAnswer("You earned ₹3,70,000 in FY 2026–27.", facts, "en"),
    null,
  );
  assert.equal(
    acceptReportAnswer("See https://example.com for ₹3,60,000.", facts, "en"),
    null,
  );
  assert.equal(acceptReportAnswer("You earned ₹3,60,000.", facts, "hi"), null);
});
