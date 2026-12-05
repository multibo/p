/** Quick-search commands (src/lib/smart/intent.ts): "call ravi", "ravi 12k cash", "asha ko yaad". */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  matchPeople,
  parseAmount,
  parseIntent,
} from "../../src/lib/smart/intent.ts";

test("amounts: plain, grouped, rupee sign, thousands and lakhs", () => {
  assert.equal(parseAmount("12000"), 12000);
  assert.equal(parseAmount("12,000"), 12000);
  assert.equal(parseAmount("1,25,000"), 125000);
  assert.equal(parseAmount("₹8500"), 8500);
  assert.equal(parseAmount("12k"), 12000);
  assert.equal(parseAmount("1.5k"), 1500);
  assert.equal(parseAmount("1L"), 100000);
  assert.equal(parseAmount("2lakh"), 200000);
  for (const bad of ["ravi", "0", "-500", "12kk", "", "1e5", "999999999"])
    assert.equal(parseAmount(bad), null, bad);
});

test("English commands in either order", () => {
  assert.deepEqual(parseIntent("call ravi"), {
    verb: "call",
    name: "ravi",
    amount: null,
  });
  assert.deepEqual(parseIntent("Ravi call"), {
    verb: "call",
    name: "ravi",
    amount: null,
  });
  assert.deepEqual(parseIntent("whatsapp Asha Rao"), {
    verb: "whatsapp",
    name: "asha rao",
    amount: null,
  });
  assert.deepEqual(parseIntent("remind asha please"), {
    verb: "remind",
    name: "asha",
    amount: null,
  });
  assert.deepEqual(parseIntent("paid 12000 ravi"), {
    verb: "record",
    name: "ravi",
    amount: 12000,
  });
  assert.deepEqual(parseIntent("received ₹ 9,500 rent from Meera"), {
    verb: "record",
    name: "meera",
    amount: 9500,
  });
  assert.deepEqual(parseIntent("promise ravi"), {
    verb: "promise",
    name: "ravi",
    amount: null,
  });
  assert.deepEqual(parseIntent("later Asha"), {
    verb: "snooze",
    name: "asha",
    amount: null,
  });
});

test("Hindi and Hinglish commands", () => {
  assert.deepEqual(parseIntent("ravi ko call karo"), {
    verb: "call",
    name: "ravi",
    amount: null,
  });
  assert.deepEqual(parseIntent("asha ko yaad dilao"), {
    verb: "remind",
    name: "asha",
    amount: null,
  });
  assert.deepEqual(parseIntent("ravi ka vaada"), {
    verb: "promise",
    name: "ravi",
    amount: null,
  });
  assert.deepEqual(parseIntent("रवि को कॉल करो"), {
    verb: "call",
    name: "रवि",
    amount: null,
  });
  assert.deepEqual(parseIntent("रवि से 12000 मिले"), {
    verb: "record",
    name: "रवि",
    amount: 12000,
  });
  assert.deepEqual(parseIntent("ravi 12k jama"), {
    verb: "record",
    name: "ravi",
    amount: 12000,
  });
});

test("a name with an amount and no verb means a payment came in", () => {
  assert.deepEqual(parseIntent("ravi 12000"), {
    verb: "record",
    name: "ravi",
    amount: 12000,
  });
  // Non-payment verbs never carry an amount.
  assert.deepEqual(parseIntent("call ravi 12000"), {
    verb: "call",
    name: "ravi",
    amount: null,
  });
});

test("anything that is not a command is left to the normal search", () => {
  for (const q of [
    "",
    "ravi",
    "call",
    "call please",
    "12000",
    "green view a-101",
  ])
    assert.equal(parseIntent(q), null, q);
});

test("matchPeople ranks the start of the full name above a later word, above anywhere", () => {
  const people = [
    { fullName: "Asha Ravindran" },
    { fullName: "Ravi Kumar" },
    { fullName: "Suravi Das" },
    { fullName: "Meera & Ravi Iyer" },
    { fullName: "Tenzin Dorjee" },
  ];
  assert.deepEqual(
    matchPeople("ravi", people, 5).map((p) => p.fullName),
    ["Ravi Kumar", "Asha Ravindran", "Meera & Ravi Iyer", "Suravi Das"],
  );
  assert.equal(matchPeople("ravi", people).length, 3, "three by default");
  assert.deepEqual(matchPeople("zzz", people), []);
  assert.deepEqual(
    matchPeople("TEN", people).map((p) => p.fullName),
    ["Tenzin Dorjee"],
  );
});
