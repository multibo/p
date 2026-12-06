/**
 * Amounts. One strict reading of a rupee amount (shared/validate.ts `parseAmount`), shared by every form and the API:
 * the ways people really write money are accepted, and likely mistakes ("10.000", "5000 6000", "1e5") are refused
 * with a message instead of being guessed.
 * The same strictness covers whole numbers that aren't money (`parseWhole`) and meter readings (`parseReading`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AMOUNT_INVALID,
  AMOUNT_ONE,
  AMOUNT_THOUSANDS,
  AMOUNT_TOO_LARGE,
  AMOUNT_TOO_SMALL,
  AMOUNT_WHOLE,
  parseAmount,
  parseReading,
  parseWhole,
  unusualRent,
} from "../../shared/validate.ts";

const value = (input: unknown, opts?: Parameters<typeof parseAmount>[1]) => {
  const r = parseAmount(input, opts);
  assert.ok(r.ok, `${JSON.stringify(input)} should be accepted, got ${JSON.stringify(r)}`);
  return r.value;
};
const error = (input: unknown, opts?: Parameters<typeof parseAmount>[1]) => {
  const r = parseAmount(input, opts);
  assert.ok(!r.ok, `${JSON.stringify(input)} should be refused, got ${JSON.stringify(r)}`);
  return r.error;
};

test("amounts written the way people write them are read as whole rupees", () => {
  const cases: [string, number][] = [
    ["12500", 12500],
    ["12,500", 12500],
    ["1,25,000", 125000],
    ["125,000", 125000],
    ["₹12,500", 12500],
    ["₹ 12,500", 12500],
    ["Rs. 12500", 12500],
    ["Rs 12,500 /-", 12500],
    ["INR 12500", 12500],
    ["12500 rupees", 12500],
    ["12500.00", 12500],
    ["  12500  ", 12500],
    ["१२५००", 12500],
    ["१२,५००", 12500],
    ["１２５００", 12500],
    ["12\u200B500", 12500],
  ];
  for (const [input, expected] of cases)
    assert.equal(value(input), expected, JSON.stringify(input));
});

test("numbers from a calculation are accepted when they are whole", () => {
  assert.equal(value(12500), 12500);
  assert.equal(value(12500.0000000001), 12500, "float noise is still a whole number");
  assert.equal(error(12500.5), AMOUNT_WHOLE);
  assert.equal(error(Number.NaN), AMOUNT_INVALID);
  assert.equal(error(Number.POSITIVE_INFINITY), AMOUNT_INVALID);
});

test("thousands written with a dot are refused, not read as a small amount", () => {
  assert.equal(error("10.000"), AMOUNT_THOUSANDS);
  assert.equal(error("1.25.000"), AMOUNT_THOUSANDS);
  assert.equal(error("10.000.000"), AMOUNT_THOUSANDS);
});

test("two amounts in one field are refused, not run together", () => {
  assert.equal(error("5000 6000"), AMOUNT_ONE);
  assert.equal(error("5,000 6,000"), AMOUNT_ONE);
  assert.equal(error("5000 .50"), AMOUNT_ONE);
});

test("number formats nobody uses for money are refused", () => {
  for (const input of ["1e5", "1E5", "0x1F4", "0b101", "Infinity", "-500", "+500", "12,5", "1,2", "abc", "₹", "5k"])
    assert.equal(error(input), AMOUNT_INVALID, JSON.stringify(input));
  assert.equal(error(true), AMOUNT_INVALID);
  assert.equal(error({ amount: 5 }), AMOUNT_INVALID);
});

test("paise are refused instead of being rounded away", () => {
  assert.equal(error("12500.50"), AMOUNT_WHOLE);
  assert.equal(error("12500.5"), AMOUNT_WHOLE);
  assert.equal(value("12500.0"), 12500);
});

test("zero, blank and the upper limit", () => {
  assert.equal(error("0"), AMOUNT_TOO_SMALL);
  assert.equal(value("0", { min: 0 }), 0);
  assert.equal(error(""), AMOUNT_INVALID);
  assert.equal(error("   "), AMOUNT_INVALID);
  assert.equal(error(null), AMOUNT_INVALID);
  assert.equal(error(undefined), AMOUNT_INVALID);
  assert.equal(value("", { blank: 0 }), 0, "an optional deposit left blank is 0");
  assert.equal(value(null, { blank: 0 }), 0);
  assert.equal(value("100000000"), 100_000_000);
  assert.equal(error("100000001"), AMOUNT_TOO_LARGE);
  assert.equal(error("99999999999999999999"), AMOUNT_TOO_LARGE);
  assert.equal(error("600", { max: 500 }), AMOUNT_TOO_LARGE);
});

test("whole numbers that aren't money use the same strict reading", () => {
  assert.equal(parseWhole("5", 1, 28), 5);
  assert.equal(parseWhole(5, 1, 28), 5);
  assert.equal(parseWhole("0", 0, 10), 0);
  assert.equal(parseWhole("29", 1, 28), null);
  assert.equal(parseWhole("0", 1, 28), null);
  assert.equal(parseWhole("5.5", 1, 28), null);
  assert.equal(parseWhole("1e1", 1, 28), null);
  assert.equal(parseWhole("0x5", 1, 28), null);
  assert.equal(parseWhole("1 2", 1, 28), null);
  assert.equal(parseWhole("", 1, 28), null);
});

test("meter readings allow decimals but refuse the same mistakes as amounts", () => {
  const ok: [unknown, number][] = [
    ["12345", 12345],
    ["12,345", 12345],
    ["12345.6", 12345.6],
    ["12345.65", 12345.65],
    [" 12345 ", 12345],
    ["१२३४५", 12345],
    [1234, 1234],
    [1234.5, 1234.5],
    [0, 0],
    ["0", 0],
  ];
  for (const [input, expected] of ok)
    assert.equal(parseReading(input), expected, JSON.stringify(input));
  for (const input of ["", "1e5", "0x1F4", "5000 6000", "10.000", "-5", "12.3.4", "abc", "1,000,000,001", null, undefined, -1, Number.NaN, 2e9])
    assert.equal(parseReading(input), null, JSON.stringify(input));
});

test("an unusual rent or deposit is flagged for a second look", () => {
  assert.equal(unusualRent(400, 0), "rent_low");
  assert.equal(unusualRent(2_000_000, 0), "rent_high");
  assert.equal(unusualRent(10_000, 300_000), "deposit_high");
  assert.equal(unusualRent(10_000, 240_000), null, "24 months' rent is fine");
  assert.equal(unusualRent(12_500, 50_000), null);
  assert.equal(unusualRent(0, 5_000), null, "no rent yet is not a warning");
});
