/** On-time streak shown on tenant History and the owner's tenant page (src/lib/streak.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  markOf,
  onTimeStreak,
  settledOn,
  type StreakRow,
} from "../../src/lib/streak.ts";

let id = 0;
/** A month due on the 5th; `paidOn` days are in that month unless a full date is given. */
function row(
  month: string,
  status: string,
  paidOn: (number | string)[] = [],
  extra: Partial<StreakRow> = {},
): StreakRow {
  return {
    id: ++id,
    month,
    dueDate: `${month}-05`,
    status,
    overdue: status === "overdue",
    payments: paidOn.map((d) => ({
      status: "confirmed",
      paidOn:
        typeof d === "number"
          ? `${month}-${String(d).padStart(2, "0")}T10:00:00Z`
          : d,
    })),
    ...extra,
  };
}

test("a paid month is on time when its latest confirmed payment is on or before the due date", () => {
  assert.equal(markOf(row("2026-10", "paid", [5])), "ontime");
  assert.equal(markOf(row("2026-10", "paid", [1, 3])), "ontime");
  assert.equal(markOf(row("2026-10", "paid", [2, 9])), "late");
  // Settled without a recorded payment (e.g. waived): counts as on time.
  assert.equal(markOf(row("2026-10", "paid")), "ontime");
});

test("rejected or pending payments don't settle a month", () => {
  const r = row("2026-10", "paid", [4]);
  r.payments.push({ status: "rejected", paidOn: "2026-10-20" });
  r.payments.push({ status: "pending", paidOn: "2026-10-21" });
  assert.equal(settledOn(r), "2026-10-04");
  assert.equal(markOf(r), "ontime");
});

test("unpaid months are overdue, awaiting confirmation or not due yet", () => {
  assert.equal(markOf(row("2026-10", "overdue")), "overdue");
  assert.equal(markOf(row("2026-10", "partial", [], { overdue: true })), "overdue");
  assert.equal(markOf(row("2026-10", "awaiting")), "awaiting");
  assert.equal(markOf(row("2026-12", "upcoming")), "open");
  assert.equal(markOf(row("2026-12", "due")), "open");
});

test("the streak counts back from the newest settled month and stops at the first late one", () => {
  const s = onTimeStreak([
    row("2026-07", "paid", [3]),
    row("2026-08", "paid", [12]), // late
    row("2026-09", "paid", [4]),
    row("2026-10", "paid", [5]),
    row("2026-11", "paid", [1]),
  ]);
  assert.equal(s.streak, 3);
  assert.equal(s.onTime, 4);
  assert.equal(s.settled, 5);
  assert.deepEqual(
    s.recent.map((x) => x.r.month),
    ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
  );
});

test("months not due yet or awaiting confirmation at the newest end don't break the streak", () => {
  const s = onTimeStreak([
    row("2026-12", "upcoming"),
    row("2026-11", "awaiting"),
    row("2026-10", "paid", [5]),
    row("2026-09", "paid", [2]),
  ]);
  assert.equal(s.streak, 2);
});

test("an overdue month ends the streak, even before older on-time months", () => {
  const s = onTimeStreak([
    row("2026-11", "overdue"),
    row("2026-10", "paid", [1]),
    row("2026-09", "paid", [1]),
  ]);
  assert.equal(s.streak, 0);
  assert.equal(s.onTime, 2);
});

test("only the last twelve months are in the strip, oldest first, and input order doesn't matter", () => {
  const ledger = Array.from({ length: 15 }, (_, i) => {
    const m = `2026-${String((i % 12) + 1).padStart(2, "0")}`;
    return row(i < 12 ? m : m.replace("2026", "2027"), "paid", [1]);
  });
  const s = onTimeStreak(ledger.reverse());
  assert.equal(s.recent.length, 12);
  assert.equal(s.recent[0].r.month, "2026-04");
  assert.equal(s.recent.at(-1)?.r.month, "2027-03");
  assert.equal(s.streak, 15);
});

test("an empty ledger has no streak", () => {
  const s = onTimeStreak([]);
  assert.equal(s.streak, 0);
  assert.equal(s.recent.length, 0);
  assert.equal(s.settled, 0);
});
