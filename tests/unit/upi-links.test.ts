/** UPI deep links and the per-charge "request money" message (src/lib/links.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rentUpiNote,
  upiLink,
  upiRequestText,
} from "../../src/lib/links.ts";

const params = (link: string) =>
  new URLSearchParams(link.slice("upi://pay?".length));

test("a payment link carries payee, rounded amount, note and currency", () => {
  const link = upiLink({
    upiId: " asha@okhdfcbank ",
    name: "Asha Sharma",
    amount: 27500.4,
    note: "Rent Dec 2026 First floor",
  });
  assert.ok(link.startsWith("upi://pay?"));
  assert.ok(!link.includes("+"), "spaces are %20, not +");
  const q = params(link);
  assert.equal(q.get("pa"), "asha@okhdfcbank");
  assert.equal(q.get("pn"), "Asha Sharma");
  assert.equal(q.get("am"), "27500");
  assert.equal(q.get("tn"), "Rent Dec 2026 First floor");
  assert.equal(q.get("cu"), "INR");
});

test("no amount means the payer types it in", () => {
  assert.equal(params(upiLink({ upiId: "a@b", name: "A", amount: 0 })).get("am"), null);
});

test("the rent note matches the Pay sheet's", () => {
  assert.equal(rentUpiNote("2026-12", "G-1"), "Rent Dec 2026 G-1");
  assert.equal(rentUpiNote("2026-12", ""), "Rent Dec 2026");
});

test("a UPI request names the tenant, month and amount and spells out the UPI ID and link", () => {
  const text = upiRequestText(
    {
      tenantName: "Farhan Qureshi",
      month: "2026-12",
      amount: 27500,
      unitLabel: "First floor",
    },
    { name: "Asha Sharma", upiId: "asha@okhdfcbank" },
  );
  const lines = text.split("\n");
  assert.match(lines[0], /^Hi Farhan, /);
  assert.match(lines[0], /First floor, December 2026: ₹27,500\.$/);
  assert.equal(lines[1], "UPI ID: asha@okhdfcbank");
  const link = lines[2].replace(/^Pay: /, "");
  assert.equal(params(link).get("am"), "27500");
  assert.equal(params(link).get("tn"), "Rent Dec 2026 First floor");
  assert.match(lines[3], /– Asha Sharma$/);
});
