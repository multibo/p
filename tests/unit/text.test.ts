/**
 * Text hygiene. Everything stored as text goes through one cleaner
 * (shared/validate.ts `cleanText` / `cleanLine`): no NUL (Postgres refuses it, so it must never reach a query), no other
 * control or invisible characters, no half emoji, cut to length at a character boundary. Hindi and emoji keep the
 * joiners they need. Text the AI reads from a photo is cleaned the same way before anyone sees or saves it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clip,
  cleanLine,
  cleanText,
  hasText,
  nameKey,
  unitKey,
} from "../../shared/validate.ts";
import { parseProof } from "../../worker/server/domain/proofs.ts";
import { parseBill } from "../../worker/server/domain/bills.ts";

test("NUL and other control characters are removed; tabs and line breaks are kept", () => {
  assert.equal(cleanText("Ravi\u0000 Kumar"), "Ravi Kumar");
  assert.equal(cleanText("a\u0007b\u001Bc\u007Fd\u0085e"), "abcde");
  assert.equal(cleanText("line one\r\nline two\rline three"), "line one\nline two\nline three");
  assert.equal(cleanText("col\tcol"), "col\tcol");
});

test("zero-width, bidi and other invisible characters are removed, but Hindi and emoji joiners stay", () => {
  assert.equal(cleanText("Lak\u200Bshmi\uFEFF"), "Lakshmi");
  assert.equal(cleanText("\u202Etxt.exe"), "txt.exe");
  assert.equal(cleanText("soft\u00ADhyphen"), "softhyphen");
  const hindi = "क्\u200Dष";
  assert.equal(cleanText(hindi), hindi);
  const family = "👨\u200D👩\u200D👧";
  assert.equal(cleanText(family), family);
});

test("text that is only spaces or invisible characters counts as empty", () => {
  assert.equal(cleanText("  \u200B \uFEFF "), "");
  assert.equal(hasText("\u200B\u200B"), false);
  assert.equal(hasText(" a "), true);
  assert.equal(cleanText(42), "");
  assert.equal(cleanText(null), "");
  assert.equal(cleanText({ toString: () => "x" }), "");
});

test("cutting to length never splits an emoji, and broken emoji are dropped", () => {
  assert.equal(clip("😀😀", 3), "😀");
  assert.equal(clip("abc", 5), "abc");
  assert.equal(cleanText(`${"a".repeat(9)}😀`, 10), "a".repeat(9));
  assert.equal(cleanText("half \uD83D emoji"), "half  emoji");
  assert.equal(cleanText("tail \uDE00"), "tail");
  assert.equal(cleanText("x".repeat(600)).length, 500, "the default limit is 500");
});

test("one-line fields have every run of spaces, tabs or line breaks made one space", () => {
  assert.equal(cleanLine("  Asha \n\t Verma  "), "Asha Verma");
  assert.equal(cleanLine("G -\u200B 1"), "G - 1");
  assert.equal(cleanLine("x".repeat(300)).length, 200, "the default limit is 200");
});

test("text is stored in one Unicode form, so the same name is the same text", () => {
  const composed = "Café";
  const decomposed = "Cafe\u0301";
  assert.equal(cleanText(decomposed), composed);
  assert.equal(nameKey(decomposed), nameKey(composed));
});

test("names and unit labels are compared without case, spacing, dashes or invisible characters", () => {
  assert.equal(nameKey("  LAKSHMI   NILAYA "), nameKey("Lakshmi Nilaya"));
  assert.equal(nameKey("Lakshmi Nil\u200Baya"), nameKey("Lakshmi Nilaya"));
  assert.notEqual(nameKey("Lakshmi Nilaya II"), nameKey("Lakshmi Nilaya"));
  for (const label of ["g1", "G 1", "G–1", "G_1", " g-1 ", "G\u200B-1"])
    assert.equal(unitKey(label), unitKey("G-1"), JSON.stringify(label));
  assert.notEqual(unitKey("G-10"), unitKey("G-1"));
});

test("text read from a payment screenshot is cleaned before it is shown or saved", () => {
  const g = parseProof({
    amount: 12500,
    payerName: "Ravi\u0000 Kumar\u200B",
    payeeName: "  Asha\n\nVerma ",
    app: "Google\u0007 Pay",
    note: `${"a".repeat(119)}😀`,
  });
  assert.equal(g.payerName, "Ravi Kumar");
  assert.equal(g.payeeName, "Asha Verma");
  assert.equal(g.app, "Google Pay");
  assert.equal(g.note, "a".repeat(119), "cut without leaving half an emoji");
});

test("text read from a bill photo is cleaned before it is shown or saved", () => {
  const b = parseBill({ amount: 500, vendor: "BESCOM\u0000\uFEFF", note: "tap\u200B repair" });
  assert.equal(b.vendor, "BESCOM");
  assert.equal(b.note, "tap repair");
});
