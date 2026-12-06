/** Languages: the t() helper and the Hindi dictionary. */
import { test } from "node:test";
import assert from "node:assert/strict";
import hi from "../../src/i18n/hi.json" with { type: "json" };
import { readdirSync, readFileSync } from "node:fs";
import {
  addDictionary,
  getLocale,
  intlLocale,
  setLocale,
  tr,
} from "../../src/lib/i18n.ts";
import { proofWarningText } from "../../src/lib/proofText.ts";

// The app loads Hindi on demand (main.tsx); here it is added up front.
addDictionary("hi", hi as Record<string, string>);

const placeholders = (s: string) =>
  [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("English is the default and text without a translation falls back to it", () => {
  assert.equal(getLocale(), "en");
  assert.equal(tr("Waiting to sync"), "Waiting to sync");
  assert.equal(
    tr("Not in the dictionary", undefined, "hi"),
    "Not in the dictionary",
  );
});

test("placeholders are filled in, and unknown ones are left as they are", () => {
  assert.equal(
    tr("{n} entries on this phone", { n: 3 }),
    "3 entries on this phone",
  );
  assert.equal(
    tr("{n} entries on this phone", { n: 3 }, "hi"),
    "इस फ़ोन पर 3 एंट्री",
  );
  assert.equal(tr("Hello {name}", {}), "Hello {name}");
});

test("switching language changes tr() and the Intl locale; unknown values are ignored", () => {
  setLocale("hi");
  assert.equal(getLocale(), "hi");
  assert.equal(tr("Send now"), "अभी भेजें");
  assert.equal(intlLocale(), "hi-IN");
  setLocale("fr");
  assert.equal(getLocale(), "hi");
  setLocale("en");
  assert.equal(tr("Send now"), "Send now");
  assert.equal(intlLocale(), "en-IN");
});

test("every Hindi string is filled in and keeps the English placeholders", () => {
  for (const [en, value] of Object.entries(hi as Record<string, string>)) {
    assert.ok(value.trim(), `empty translation for "${en}"`);
    assert.deepEqual(
      placeholders(value),
      placeholders(en),
      `placeholders differ for "${en}"`,
    );
  }
});

test("plain Confirm means confirming a payment; the password field has its own label", () => {
  assert.equal(tr("Confirm", undefined, "hi"), "पुष्टि करें");
  assert.equal(tr("Confirm password", undefined, "hi"), "पासवर्ड दोबारा लिखें");
});

/* Payment proofs: the scan screen shows what the server wrote (match reasons, warnings, notes, errors) through t(). */

const source = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const quoted = (s: string) =>
  [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
const dict = hi as Record<string, string>;
/** The dictionary key `proofWarningText` looks up for a warning (the translator just reports the key). */
const keyOf = (w: string) => proofWarningText(w, (k) => k);

test("warnings with a value in them are translated with the value kept", () => {
  const t = (k: string, vars?: Record<string, string>) => tr(k, vars, "hi");
  assert.equal(
    proofWarningText(
      "This UTR was already used for a payment on 2026-11-02. It may be a duplicate.",
      t,
    ),
    "यह UTR 2026-11-02 के एक भुगतान में पहले ही इस्तेमाल हो चुका है। यह दोहराया हुआ हो सकता है।",
  );
  assert.equal(
    proofWarningText("Paid to ravi@ybl, not your UPI ID asha@oksbi.", t),
    "भुगतान ravi@ybl को हुआ, आपकी UPI ID asha@oksbi को नहीं।",
  );
  assert.equal(
    proofWarningText("₹25,000 is more than the ₹12,500 due now.", t),
    "₹25,000 अभी के ₹12,500 बकाया से ज़्यादा है।",
  );
  assert.equal(
    proofWarningText("This payment is more than 45 days old.", t),
    "यह भुगतान 45 दिन से ज़्यादा पुराना है।",
  );
  assert.equal(
    proofWarningText("Something new from the server.", t),
    "Something new from the server.",
  );
});

test("every match reason and warning the server can send has a Hindi translation", () => {
  const texts: string[] = [];
  for (const m of source("worker/server/domain/proofs.ts").matchAll(
    /\b(?:reasons|w)\.push\(([^;]*)\);/g,
  )) {
    const arg = m[1].trim().replace(/,$/, ""); // formatters add a trailing comma after a multi-line argument
    // A template literal: fill each ${…} with a value shaped like the real one (an amount after ₹, else a UPI ID).
    if (arg.startsWith("`"))
      texts.push(
        arg
          .slice(1, -1)
          .replace(/(₹?)\$\{[^}]*\}/g, (_, r) => (r ? "₹1,000" : "x@y")),
      );
    else texts.push(...quoted(arg));
  }
  assert.ok(
    texts.length >= 12,
    `found only ${texts.length} reasons and warnings`,
  );
  for (const w of texts)
    assert.ok(dict[keyOf(w)], `no Hindi for "${w}" (key "${keyOf(w)}")`);
});

test("the scan notes and errors the server can send have a Hindi translation", () => {
  const routes = source("worker/server/proofRoutes.ts");
  const texts = [
    ...[...routes.matchAll(/\bnote\s*[=:]\s*"([^"]+)"/g)].map((m) => m[1]),
    ...[...routes.matchAll(/\berror:\s*"([^"]+)"/g)].map((m) => m[1]),
    ...[
      ...source("worker/server/domain/proofs.ts").matchAll(
        /\bnote:\s*"([^"]+)"/g,
      ),
    ].map((m) => m[1]),
  ];
  assert.ok(texts.length >= 8, `found only ${texts.length} notes and errors`);
  for (const s of texts) assert.ok(dict[s], `no Hindi for "${s}"`);
});

/*
 * Every fixed error the server can send reaches the screen through t() (src/lib/api.ts), so each needs Hindi. Found
 * the way a reader finds them: `error: "…"` literals, `return "…"` from the *Problem() helpers, messages given to
 * an Error class, and the message constants in shared/validate.ts (plus any constant passed as `error:`). Messages
 * built from a template literal carry a value and can't be looked up as a whole, so they aren't covered here.
 */
test("every fixed error message the server can send has a Hindi translation", () => {
  // Only reachable by scripts and operators (the cron endpoint and the CSRF guard), never by the app's own screens.
  const OPS_ONLY = new Set(["Forbidden", "Unknown workspace", "Missing client header."]);
  const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
  const files = [
    ...readdirSync(new URL("../../worker/", import.meta.url), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => `worker/${f}`),
    "shared/validate.ts",
  ];
  const constants = new Map<string, string>();
  const texts = new Map<string, string>();
  for (const f of files)
    for (const m of source(f).matchAll(new RegExp(String.raw`\bconst\s+([A-Z][A-Z0-9_]+)\s*=\s*${STR}\s*;`, "g")))
      constants.set(m[1], m[2]);
  // A message is a sentence: a capital first, ending in a full stop, question mark or exclamation.
  const sentence = (s: string) => /^[A-Z]/.test(s) && /[.?!]$/.test(s);
  for (const f of files) {
    const s = source(f);
    for (const re of [
      new RegExp(String.raw`\berror:\s*\(?\s*${STR}`, "g"),
      new RegExp(String.raw`\bnew\s+[A-Z]\w*Error\(\s*${STR}`, "g"),
      new RegExp(String.raw`\breturn\s+"([A-Z][^"\\]{8,}[.?!])"\s*;`, "g"),
    ])
      for (const m of s.matchAll(re)) texts.set(m[1], f);
    for (const m of s.matchAll(/\berror:\s*([A-Z][A-Z0-9_]+)\b/g)) {
      const v = constants.get(m[1]);
      if (v) texts.set(v, `${f} (${m[1]})`);
    }
    if (f === "shared/validate.ts")
      for (const m of s.matchAll(new RegExp(String.raw`\bconst\s+([A-Z][A-Z0-9_]+)\s*=\s*${STR}\s*;`, "g")))
        if (sentence(m[2])) texts.set(m[2], `${f} (${m[1]})`);
  }
  assert.ok(texts.size >= 150, `found only ${texts.size} server messages`);
  const missing = [...texts]
    .filter(([s]) => !OPS_ONLY.has(s) && !dict[s])
    .map(([s, where]) => `${where}: "${s}"`);
  assert.deepEqual(missing, [], `no Hindi for ${missing.length} server messages`);
});
