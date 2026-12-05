/** Late fees: reading the stored config, the grace period, flat / percent / per-day fees, the cap and waivers. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  feesToAdd,
  graceEnd,
  lateFeeConfig,
} from "../../worker/server/domain/billingRules.ts";

// Rent of ₹15,000 due on 5 November; with the default 5-day grace period the last fee-free day is 10 November.
const charge = {
  amount: 15000,
  extra: 0,
  fees: 0,
  rentPart: null,
  dueDate: "2026-11-05",
};
const flat = lateFeeConfig({ graceDays: 5, mode: 0, amount: 500 });
const perDay = lateFeeConfig({ graceDays: 5, mode: 2, amount: 50 });

test("an empty config uses the defaults the Automations screen shows", () => {
  assert.deepEqual(lateFeeConfig({}), {
    graceDays: 5,
    mode: 0,
    amount: 500,
    cap: 0,
  });
});

test("a missing, null or blank grace period means the default 5 days, not zero", () => {
  for (const graceDays of [undefined, null, "", "  "]) {
    assert.equal(
      lateFeeConfig({ graceDays }).graceDays,
      5,
      `graceDays: ${JSON.stringify(graceDays)}`,
    );
  }
  // So no fee the day after rent is due.
  assert.deepEqual(
    feesToAdd(
      charge,
      [],
      lateFeeConfig({ graceDays: null, mode: 0, amount: 500 }),
      "2026-11-06",
    ),
    [],
  );
});

test("an explicit zero-day grace period is kept", () => {
  const cfg = lateFeeConfig({ graceDays: 0, amount: 500 });
  assert.equal(cfg.graceDays, 0);
  assert.deepEqual(feesToAdd(charge, [], cfg, "2026-11-06"), [
    { period: "once", amount: 500 },
  ]);
});

test("stored values are rounded and kept in range, and junk falls back to the default", () => {
  assert.equal(lateFeeConfig({ graceDays: 99 }).graceDays, 60);
  assert.equal(lateFeeConfig({ graceDays: -3 }).graceDays, 0);
  assert.equal(lateFeeConfig({ graceDays: "7" }).graceDays, 7);
  assert.equal(lateFeeConfig({ graceDays: 2.6 }).graceDays, 3);
  assert.equal(lateFeeConfig({ graceDays: "abc" }).graceDays, 5);
  assert.equal(lateFeeConfig({ mode: "x" }).mode, 0);
  assert.equal(lateFeeConfig({ cap: -100 }).cap, 0);
  assert.equal(lateFeeConfig({ amount: 5_000_000 }).amount, 100_000);
});

test("a percent fee defaults to 2% and can't exceed 100%", () => {
  assert.equal(lateFeeConfig({ mode: 1 }).amount, 2);
  assert.equal(lateFeeConfig({ mode: 1, amount: 250 }).amount, 100);
});

test("the grace period ends graceDays after the due date", () => {
  assert.equal(graceEnd("2026-11-05", 5), "2026-11-10");
  assert.equal(graceEnd("2026-11-28", 5), "2026-12-03");
  assert.equal(graceEnd("2026-11-05", 0), "2026-11-05");
});

test("no fee until the grace period is over, then a flat fee once", () => {
  assert.deepEqual(feesToAdd(charge, [], flat, "2026-11-05"), []);
  assert.deepEqual(feesToAdd(charge, [], flat, "2026-11-10"), []);
  assert.deepEqual(feesToAdd(charge, [], flat, "2026-11-11"), [
    { period: "once", amount: 500 },
  ]);
  // Already charged: nothing more.
  assert.deepEqual(
    feesToAdd(
      charge,
      [{ period: "once", amount: 500, waived: false }],
      flat,
      "2026-11-20",
    ),
    [],
  );
});

test("a percent fee is worked out on the rent part only", () => {
  const cfg = lateFeeConfig({ graceDays: 5, mode: 1, amount: 2 });
  // ₹16,500 = ₹15,000 rent + ₹1,000 electricity + ₹500 earlier fee.
  const withBills = { ...charge, amount: 16500, extra: 1000, fees: 500 };
  assert.deepEqual(feesToAdd(withBills, [], cfg, "2026-11-11"), [
    { period: "once", amount: 300 },
  ]);
  // Pro-rated first month.
  assert.deepEqual(
    feesToAdd({ ...withBills, rentPart: 7500 }, [], cfg, "2026-11-11"),
    [{ period: "once", amount: 150 }],
  );
});

test("a per-day fee adds one row per late day and skips days already charged", () => {
  assert.deepEqual(feesToAdd(charge, [], perDay, "2026-11-13"), [
    { period: "2026-11-11", amount: 50 },
    { period: "2026-11-12", amount: 50 },
    { period: "2026-11-13", amount: 50 },
  ]);
  const existing = [
    { period: "2026-11-11", amount: 50, waived: false },
    { period: "2026-11-12", amount: 50, waived: false },
  ];
  assert.deepEqual(feesToAdd(charge, existing, perDay, "2026-11-13"), [
    { period: "2026-11-13", amount: 50 },
  ]);
});

test("a per-day fee catches up at most 31 days in one run", () => {
  const rows = feesToAdd(charge, [], perDay, "2027-03-01");
  assert.equal(rows.length, 31);
  assert.equal(rows[0].period, "2026-11-11");
  assert.equal(rows[30].period, "2026-12-11");
});

test("the cap limits the total, counting waived and earlier fees", () => {
  const capped = lateFeeConfig({ graceDays: 5, mode: 2, amount: 50, cap: 120 });
  assert.deepEqual(feesToAdd(charge, [], capped, "2026-11-20"), [
    { period: "2026-11-11", amount: 50 },
    { period: "2026-11-12", amount: 50 },
    { period: "2026-11-13", amount: 20 },
  ]);
  const full = [{ period: "once", amount: 120, waived: false }];
  assert.deepEqual(
    feesToAdd(
      charge,
      full,
      lateFeeConfig({ graceDays: 5, amount: 500, cap: 120 }),
      "2026-11-20",
    ),
    [],
  );
});

test("once any fee on a month is waived, or the amount is zero, no more fees are added", () => {
  const waived = [{ period: "2026-11-11", amount: 50, waived: true }];
  assert.deepEqual(feesToAdd(charge, waived, perDay, "2026-11-20"), []);
  assert.deepEqual(
    feesToAdd(
      charge,
      [],
      lateFeeConfig({ graceDays: 5, amount: 0 }),
      "2026-11-20",
    ),
    [],
  );
});
