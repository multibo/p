/** Streamed AI scans: reading finished fields out of a JSON reply that is still arriving (shared/smart/partialJson.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { completedFields } from "../../shared/smart/partialJson.ts";

test("a field counts once the comma or closing brace after it has arrived", () => {
  assert.deepEqual(completedFields(""), {});
  assert.deepEqual(completedFields('{"reading": 123'), {});
  assert.deepEqual(completedFields('{"reading": 1234.5,'), { reading: 1234.5 });
  assert.deepEqual(completedFields('{"reading": 1234.5, "confidence": 0.9'), {
    reading: 1234.5,
  });
  assert.deepEqual(
    completedFields('{"reading": 1234.5, "confidence": 0.9, "note": "ok"}'),
    { reading: 1234.5, confidence: 0.9, note: "ok" },
  );
});

test("strings are never cut short, even with commas and braces inside", () => {
  assert.deepEqual(completedFields('{"payerName": "Sharma, R'), {});
  assert.deepEqual(completedFields('{"payerName": "Sharma, R.", "utr": "41'), {
    payerName: "Sharma, R.",
  });
  assert.deepEqual(completedFields('{"note": "a } b", "amount": 5}'), {
    note: "a } b",
    amount: 5,
  });
  assert.deepEqual(completedFields('{"note": "say \\"hi\\"", "x": 1}'), {
    note: 'say "hi"',
    x: 1,
  });
});

test("text before the object (a code fence) is skipped; nested values come whole", () => {
  assert.deepEqual(completedFields('```json\n{"amount": 12000, "paidOn"'), {
    amount: 12000,
  });
  assert.deepEqual(completedFields('{"a": [1, 2'), {});
  assert.deepEqual(completedFields('{"a": [1, 2], "b": {"c": 1}, "d"'), {
    a: [1, 2],
    b: { c: 1 },
  });
});
