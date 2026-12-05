/** Rent calendar date maths and keyboard moves (src/lib/calendar.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dayForKey,
  weekAhead,
  daysIn,
  firstWeekday,
  monthCells,
  shiftDay,
  shiftDayByMonths,
  shiftMonth,
} from "../../src/lib/calendar.ts";

test("months shift across year ends in both directions", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-06", 0), "2026-06");
  assert.equal(shiftMonth("2026-06", -18), "2024-12");
});

test("days in a month include leap Februaries", () => {
  assert.equal(daysIn("2026-01"), 31);
  assert.equal(daysIn("2026-02"), 28);
  assert.equal(daysIn("2028-02"), 29);
  assert.equal(daysIn("2026-11"), 30);
});

test("weeks start on Sunday", () => {
  assert.equal(firstWeekday("2026-11"), 0); // 1 Nov 2026 is a Sunday
  assert.equal(firstWeekday("2026-12"), 2); // 1 Dec 2026 is a Tuesday
});

test("the grid pads to whole weeks with blanks before the 1st and after the last day", () => {
  const dec = monthCells("2026-12");
  assert.equal(dec.length % 7, 0);
  assert.deepEqual(dec.slice(0, 3), [null, null, "2026-12-01"]);
  assert.equal(dec.filter(Boolean).length, 31);
  assert.equal(dec.at(-1), null); // 31 Dec is a Thursday
  const nov = monthCells("2026-11");
  assert.equal(nov[0], "2026-11-01");
  assert.equal(nov.length, 35);
  // February 2026 starts on a Sunday and has 28 days: exactly four rows, no blanks.
  assert.equal(monthCells("2026-02").length, 28);
  assert.ok(monthCells("2026-02").every(Boolean));
});

test("days shift across month and year edges", () => {
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDay("2026-12-05", -7), "2026-11-28");
});

test("moving by months keeps the day number, clamped to the shorter month", () => {
  assert.equal(shiftDayByMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(shiftDayByMonths("2028-01-31", 1), "2028-02-29");
  assert.equal(shiftDayByMonths("2026-03-15", -1), "2026-02-15");
  assert.equal(shiftDayByMonths("2026-12-10", 12), "2027-12-10");
});

test("keys move the selected day like a wall calendar", () => {
  const d = "2026-12-09"; // a Wednesday
  assert.equal(dayForKey(d, "ArrowLeft"), "2026-12-08");
  assert.equal(dayForKey(d, "ArrowRight"), "2026-12-10");
  assert.equal(dayForKey(d, "ArrowUp"), "2026-12-02");
  assert.equal(dayForKey(d, "ArrowDown"), "2026-12-16");
  assert.equal(dayForKey(d, "Home"), "2026-12-06"); // Sunday
  assert.equal(dayForKey(d, "End"), "2026-12-12"); // Saturday
  assert.equal(dayForKey(d, "PageUp"), "2026-11-09");
  assert.equal(dayForKey(d, "PageDown"), "2027-01-09");
  assert.equal(dayForKey(d, "PageUp", true), "2025-12-09");
  assert.equal(dayForKey(d, "PageDown", true), "2027-12-09");
  assert.equal(dayForKey(d, "Enter"), null);
  assert.equal(dayForKey(d, "a"), null);
});

test("arrow keys turn the page at the edges of the month", () => {
  assert.equal(dayForKey("2026-12-01", "ArrowLeft"), "2026-11-30");
  assert.equal(dayForKey("2026-12-29", "ArrowDown"), "2027-01-05");
});

test("the week ahead starts today, places charges on their due day and promises on their promise day", () => {
  const row = (
    id: number,
    dueDate: string,
    status: string,
    balance: number,
    promiseOn: string | null = null,
  ) => ({
    id,
    dueDate,
    status,
    amount: 10000,
    balance,
    followUp: promiseOn ? { promiseOn } : null,
  });
  const week = weekAhead(
    [
      row(1, "2026-12-05", "due", 10000),
      row(2, "2026-12-05", "overdue", 4000),
      row(3, "2026-12-09", "upcoming", 10000),
      row(4, "2026-11-05", "overdue", 6000, "2026-12-07"),
      row(5, "2026-12-11", "paid", 0),
      row(6, "2026-12-15", "upcoming", 10000), // past the week
      row(7, "2026-11-05", "paid", 0, "2026-12-06"), // paid since: the promise no longer counts
      row(8, "2026-12-08", "due", 5000, "2026-12-08"), // promised for its own due day: counted once
    ],
    "2026-12-05",
  );
  assert.equal(week.length, 7);
  assert.equal(week[0].day, "2026-12-05");
  assert.equal(week[6].day, "2026-12-11");
  assert.deepEqual(week[0].due.map((r) => r.id), [2, 1]); // loudest first
  assert.equal(week[0].top, "overdue");
  assert.equal(week[0].amount, 14000);
  assert.equal(week[1].promised.length, 0);
  assert.deepEqual(week[2].promised.map((r) => r.id), [4]);
  assert.equal(week[2].amount, 6000);
  assert.equal(week[3].amount, 5000);
  assert.equal(week[6].top, "paid");
  assert.equal(week[6].amount, 0);
  // Crosses month and year ends.
  assert.equal(weekAhead([], "2026-12-29").at(-1)?.day, "2027-01-04");
});
