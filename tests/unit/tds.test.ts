/** TDS on rent under section 194-IB (worker/server/domain/billing.ts `tds194IB`). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  tds194IB,
  TDS_194IB_RATE,
  TDS_194IB_RATE_NO_PAN,
} from "../../worker/server/domain/billing.ts";

/** Rent of `rent` for each month from `from` to `to` (YYYY-MM). */
function months(from: string, to: string, rent: number) {
  const out: { month: string; rent: number }[] = [];
  let [y, m] = from.split("-").map(Number);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, "0")}`;
    if (month > to) break;
    out.push({ month, rent });
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

test("rates", () => {
  assert.equal(TDS_194IB_RATE, 0.02);
  assert.equal(TDS_194IB_RATE_NO_PAN, 0.2);
});

test("rent over ₹50,000 a month: 2% of the year's rent, deducted in March, Form 26QC 30 days later", () => {
  const r = tds194IB({
    months: months("2026-04", "2027-03", 60_000),
    fy: 2026,
    landlordHasPan: true,
  });
  assert.deepEqual(r, {
    applies: true,
    rentForYear: 7_20_000,
    rate: 0.02,
    tds: 14_400,
    deductIn: "2027-03",
    form26qcBy: "2027-04-30",
  });
});

test("rent of ₹50,000 or less never needs TDS", () => {
  const r = tds194IB({
    months: months("2026-04", "2027-03", 50_000),
    fy: 2026,
    landlordHasPan: true,
  });
  assert.equal(r.applies, false);
  assert.equal(r.tds, 0);
  assert.equal(r.rentForYear, 6_00_000);
});

test("one month over the threshold is enough", () => {
  const list = months("2026-04", "2027-03", 40_000);
  list[11] = { month: "2027-03", rent: 55_000 };
  const r = tds194IB({ months: list, fy: 2026, landlordHasPan: true });
  assert.equal(r.applies, true);
  assert.equal(r.tds, Math.round((40_000 * 11 + 55_000) * 0.02));
});

test("no PAN: 20%, but never more than the last month's rent", () => {
  const r = tds194IB({
    months: months("2026-04", "2027-03", 60_000),
    fy: 2026,
    landlordHasPan: false,
  });
  assert.equal(r.rate, 0.2);
  assert.equal(r.tds, 60_000);
});

test("a tenancy ending mid-year deducts in its last month", () => {
  const r = tds194IB({
    months: months("2026-04", "2026-09", 60_000),
    endMonth: "2026-09",
    fy: 2026,
    landlordHasPan: true,
  });
  assert.equal(r.deductIn, "2026-09");
  assert.equal(r.rentForYear, 3_60_000);
  assert.equal(r.tds, 7_200);
  assert.equal(r.form26qcBy, "2026-10-30");
});

test("months outside the financial year and unbilled months are ignored", () => {
  const r = tds194IB({
    months: [
      ...months("2026-01", "2026-03", 90_000),
      ...months("2026-04", "2026-06", 0),
    ],
    fy: 2026,
    landlordHasPan: true,
  });
  assert.equal(r.applies, false);
  assert.equal(r.rentForYear, 0);
  assert.equal(r.tds, 0);
});
