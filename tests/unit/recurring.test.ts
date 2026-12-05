/** Recurring expenses: which periods are due, the step for each frequency, month-end dates and the per-run limit. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  duePeriods,
  FREQUENCIES,
} from "../../worker/server/domain/billingRules.ts";

test("the supported frequencies", () => {
  assert.deepEqual(
    [...FREQUENCIES],
    ["monthly", "quarterly", "half_yearly", "yearly"],
  );
});

test("nothing is due before the next date", () => {
  assert.deepEqual(duePeriods("2026-12-01", "monthly", "2026-11-30"), {
    dates: [],
    next: "2026-12-01",
  });
});

test("an expense is due on its next date and moves on a month", () => {
  assert.deepEqual(duePeriods("2026-11-30", "monthly", "2026-11-30"), {
    dates: ["2026-11-30"],
    next: "2026-12-30",
  });
});

test("missed months are caught up in order", () => {
  assert.deepEqual(duePeriods("2026-09-15", "monthly", "2026-11-30"), {
    dates: ["2026-09-15", "2026-10-15", "2026-11-15"],
    next: "2026-12-15",
  });
});

test("quarterly, half-yearly and yearly expenses step 3, 6 and 12 months, across year ends", () => {
  assert.equal(
    duePeriods("2026-11-10", "quarterly", "2026-11-30").next,
    "2027-02-10",
  );
  assert.equal(
    duePeriods("2026-11-10", "half_yearly", "2026-11-30").next,
    "2027-05-10",
  );
  assert.equal(
    duePeriods("2026-11-10", "yearly", "2026-11-30").next,
    "2027-11-10",
  );
  assert.deepEqual(duePeriods("2026-01-10", "quarterly", "2026-11-30").dates, [
    "2026-01-10",
    "2026-04-10",
    "2026-07-10",
    "2026-10-10",
  ]);
});

test("a bill on the 31st lands on the last day of short months and goes back to the 31st", () => {
  assert.deepEqual(duePeriods("2027-01-31", "monthly", "2027-04-30"), {
    dates: ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"],
    next: "2027-05-31",
  });
});

test("the anchor day survives a rule whose next date is already in a short month", () => {
  // Set up on the 31st, next due 28 February: March is the 31st again.
  assert.deepEqual(duePeriods("2027-02-28", "monthly", "2027-03-31", 31), {
    dates: ["2027-02-28", "2027-03-31"],
    next: "2027-04-30",
  });
  // With no anchor the 28th is the day.
  assert.equal(
    duePeriods("2027-02-28", "monthly", "2027-03-31").next,
    "2027-04-28",
  );
});

test("leap years: 29 February when the year has it", () => {
  assert.equal(
    duePeriods("2028-01-31", "monthly", "2028-01-31").next,
    "2028-02-29",
  );
  assert.deepEqual(duePeriods("2028-02-29", "yearly", "2032-03-01", 29).dates, [
    "2028-02-29",
    "2029-02-28",
    "2030-02-28",
    "2031-02-28",
    "2032-02-29",
  ]);
});

test("an old start date catches up at most 12 periods in one run", () => {
  const { dates, next } = duePeriods("2025-01-01", "monthly", "2026-11-30");
  assert.equal(dates.length, 12);
  assert.equal(dates[11], "2025-12-01");
  assert.equal(next, "2026-01-01");
});

test("the per-run limit can be set", () => {
  assert.deepEqual(duePeriods("2026-01-05", "monthly", "2026-11-30", 5, 2), {
    dates: ["2026-01-05", "2026-02-05"],
    next: "2026-03-05",
  });
});
