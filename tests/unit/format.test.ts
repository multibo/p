import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRentAmount } from "../../src/lib/format.ts";

test("rent amounts accept Indian grouping and optional blanks without hiding invalid input", () => {
  assert.equal(parseRentAmount(" 1,25,000 "), 125000);
  assert.equal(parseRentAmount("1,25,000.00"), 125000);
  assert.equal(parseRentAmount(""), 0);
  assert.equal(parseRentAmount("", 1), null);
  assert.equal(parseRentAmount("0", 1), null);
  // Paise, "10.000" (thousands with a dot) and two amounts in one field are refused, not rounded or merged.
  for (const value of ["12oops", "-", ",", "1e5", "-0.1", "100000001", "1,25,000.50", "10.000", "5000 6000"]) {
    assert.equal(parseRentAmount(value), null, value);
  }
});
