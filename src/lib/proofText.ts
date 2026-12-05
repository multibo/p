/*
 * Payment-proof warnings in the person's language. Kept free of imports so the unit tests (tests/unit/i18n.test.ts) can
 * load it in Node.
 */

/**
 * The scan warnings that carry a value (a date, a UPI ID, an amount) as dictionary keys with placeholders, so they
 * translate like every other sentence. The patterns mirror `proofWarnings` in worker/server/domain/proofs.ts; any
 * other warning is a fixed sentence and is looked up as it is.
 */
const WARNING_PATTERNS: [RegExp, string, string[]][] = [
  [
    /^This UTR was already used for a payment on (.+)\. It may be a duplicate\.$/,
    "This UTR was already used for a payment on {date}. It may be a duplicate.",
    ["date"],
  ],
  [
    /^Paid to (\S+), not your UPI ID (\S+)\.$/,
    "Paid to {payee}, not your UPI ID {upi}.",
    ["payee", "upi"],
  ],
  [
    /^(₹[\d,]+) is more than the (₹[\d,]+) due now\.$/,
    "{amount} is more than the {due} due now.",
    ["amount", "due"],
  ],
];

/** One server warning (from `POST /api/payments/scan`) as translated text. */
export function proofWarningText(
  w: string,
  t: (text: string, vars?: Record<string, string>) => string,
): string {
  for (const [re, key, names] of WARNING_PATTERNS) {
    const m = re.exec(w);
    if (m)
      return t(key, Object.fromEntries(names.map((n, i) => [n, m[i + 1]])));
  }
  return t(w);
}
