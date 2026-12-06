/**
 * Data-validation rules shared by the API (worker/) and the app (src/): one definition of a phone number, UPI ID,
 * UTR, amount, id, date bound, email and password, so the form and the server can never disagree.
 *
 * Pure functions with no imports, safe in the browser, the service worker and Node. Every message is a fixed
 * English sentence (no values inside), so the app can translate it with t() (src/i18n/hi.json).
 */

/* ---------- digits and text ---------- */

/** First code point of each run of decimal digits 0–9 people type in India (and full-width digits from some keyboards). */
const DIGIT_ZEROS = [
  0x0660, 0x06f0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66,
  0x0ce6, 0x0d66, 0xff10,
];
const NON_ASCII_DIGIT =
  /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF\u0B66-\u0B6F\u0BE6-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F\uFF10-\uFF19]/g;

/** Devanagari (९८७६), other Indian-script and full-width digits become 0–9. */
export function asciiDigits(s: string): string {
  return s.replace(NON_ASCII_DIGIT, (ch) => {
    const c = ch.charCodeAt(0);
    for (const z of DIGIT_ZEROS) if (c >= z && c <= z + 9) return String(c - z);
    return ch;
  });
}

/**
 * Characters that are invisible and only cause trouble: zero-width space, word joiner and friends, the byte-order
 * mark, soft hyphen and bidirectional controls. Zero-width joiner and non-joiner are kept in stored text: Hindi,
 * Malayalam and emoji need them to render.
 */
const INVISIBLE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0]/g;
/** Control characters other than tab and newline. NUL can't be stored in Postgres text at all (it was a 500). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/** Drops unpaired surrogates (half an emoji, e.g. from cutting a string in the wrong place). */
function wellFormed(s: string): string {
  if (!/[\uD800-\uDFFF]/.test(s)) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        out += s[i] + s[i + 1];
        i++;
      }
    } else if (c < 0xdc00 || c > 0xdfff) out += s[i];
  }
  return out;
}

/** Cuts `s` to at most `max` UTF-16 units without splitting an emoji or other character in two. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = s.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out.trimEnd();
}

/**
 * Text as it should be stored: Unicode NFC, Windows line breaks as \n, without control or invisible characters or
 * broken emoji, trimmed, and cut to `max` at a character boundary. Line breaks and tabs are kept (notes,
 * descriptions); use `cleanLine` for one-line fields.
 */
export function cleanText(v: unknown, max = 500): string {
  if (typeof v !== "string") return "";
  const s = wellFormed(v.normalize("NFC"))
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL, "")
    .replace(INVISIBLE, "");
  return clip(s.trim(), max);
}

/** A one-line field (names, labels, titles): `cleanText` with every run of spaces, tabs or line breaks made one space. */
export function cleanLine(v: unknown, max = 200): string {
  if (typeof v !== "string") return "";
  return clip(cleanText(v, v.length).replace(/\s+/g, " "), max);
}

/** Text with something visible in it (not only spaces or invisible characters). */
export const hasText = (v: unknown, max = 500) => cleanText(v, max) !== "";

/** Joiners and other marks that are fine to store but must not make two names look different when compared. */
const JOINERS = /[\u200C\u200D]/g;

/**
 * How two property names are compared: case, extra spaces and invisible characters don't count, so "Lakshmi Nilaya",
 * "  LAKSHMI   NILAYA " and "Lakshmi Nil\u200Baya" are the same property.
 */
export function nameKey(v: string): string {
  return asciiDigits(cleanLine(v, 400).normalize("NFKC"))
    .replace(JOINERS, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * How two unit labels are compared: as `nameKey`, and spaces, hyphens, dashes and underscores don't count either, so
 * "G-1", "g1", "G 1", "G–1" and "G_1" are the same unit (but "G-10" is not).
 */
export function unitKey(v: string): string {
  return nameKey(v).replace(/[\s\-_\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "");
}

/* ---------- ids ---------- */

const MAX_ID = 2_147_483_647;

/**
 * A row id from a URL or body: a whole number from 1 to 2,147,483,647 (Postgres `integer`). Anything else is 0,
 * which matches no row, so a bad id is "not found" instead of a database error.
 */
export function idParam(v: unknown): number {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && /^\s*\d{1,10}\s*$/.test(v)
        ? Number(v)
        : NaN;
  return Number.isInteger(n) && n >= 1 && n <= MAX_ID ? n : 0;
}

/* ---------- amounts ---------- */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export const AMOUNT_INVALID = "Enter the amount in numbers, like 12,500.";
export const AMOUNT_ONE = "Enter one amount.";
export const AMOUNT_WHOLE = "Enter the amount in whole rupees.";
export const AMOUNT_THOUSANDS = "Use commas for thousands, like 10,000.";
export const AMOUNT_TOO_SMALL = "Enter an amount above zero.";
export const AMOUNT_TOO_LARGE = "That amount is too large. Check the number.";

/**
 * A rupee amount as people type it: "12500", "12,500", "1,25,000", "₹ 12,500", "Rs. 12500", "12500.00", "१२५००". Whole
 * rupees only. Refused instead of guessed: "10.000" (thousands with a dot), "5000 6000" (two amounts), "1e5" and
 * "0x1F4" (not how anyone writes money), "12500.50" (paise), and anything outside `min`..`max`.
 * Blank is `blank` when given (e.g. 0 for an optional deposit), otherwise an error.
 */
export function parseAmount(
  input: unknown,
  opts: { min?: number; max?: number; blank?: number } = {},
): Parsed<number> {
  const min = opts.min ?? 1;
  const max = opts.max ?? 100_000_000;
  const range = (n: number): Parsed<number> =>
    n < min
      ? { ok: false, error: min > 0 ? AMOUNT_TOO_SMALL : AMOUNT_INVALID }
      : n > max
        ? { ok: false, error: AMOUNT_TOO_LARGE }
        : { ok: true, value: n };
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return { ok: false, error: AMOUNT_INVALID };
    // Tiny float noise (12500.000000001 from a calculation) is still a whole number.
    const r = Math.round(input);
    if (Math.abs(input - r) > 1e-6) return { ok: false, error: AMOUNT_WHOLE };
    return range(r === 0 ? 0 : r);
  }
  if (input === null || input === undefined) {
    return opts.blank !== undefined
      ? { ok: true, value: opts.blank }
      : { ok: false, error: AMOUNT_INVALID };
  }
  if (typeof input !== "string") return { ok: false, error: AMOUNT_INVALID };
  let s = asciiDigits(cleanLine(input, 60).normalize("NFKC"));
  if (!s)
    return opts.blank !== undefined
      ? { ok: true, value: opts.blank }
      : { ok: false, error: AMOUNT_INVALID };
  s = s
    .replace(/^(?:₹|rs\.?|inr)\s*/i, "")
    .replace(/\s*(?:\/-|rs\.?|inr|rupees?)$/i, "")
    .trim();
  if (/[^\d,.\s]/.test(s)) return { ok: false, error: AMOUNT_INVALID };
  // "5000 6000" is two amounts, not 50006000.
  if (/\d\s+[\d,.]|[\d,.]\s+\d/.test(s)) return { ok: false, error: AMOUNT_ONE };
  const compact = s.replace(/\s/g, "");
  // Groups of 2 or 3 digits after commas: Indian 1,25,000 or international 125,000.
  const m = /^(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d+))?$/.exec(compact);
  if (!m)
    return {
      ok: false,
      error:
        (compact.match(/\./g) ?? []).length > 1 ? AMOUNT_THOUSANDS : AMOUNT_INVALID,
    };
  const [, whole, frac] = m;
  if (frac !== undefined) {
    if (frac.length === 3) return { ok: false, error: AMOUNT_THOUSANDS };
    if (!/^0+$/.test(frac)) return { ok: false, error: AMOUNT_WHOLE };
  }
  const n = Number(whole.replace(/,/g, ""));
  if (!Number.isSafeInteger(n)) return { ok: false, error: AMOUNT_TOO_LARGE };
  return range(n);
}

/**
 * A whole number that isn't money (a due day, a number of months, a percent): the same strict reading as
 * `parseAmount` (no "1e5", "0x1F", "5 6" or decimals), and null when it isn't one or falls outside `min`..`max`.
 */
export function parseWhole(v: unknown, min: number, max: number): number | null {
  const r = parseAmount(v, { min, max });
  return r.ok ? r.value : null;
}

export const READING_INVALID = "Enter the number shown on the meter.";

/**
 * A meter reading as people type or the scanner reads it: "12345", "12,345", "12345.6", "१२३४५", or a number. Up to 2
 * decimals, from 0 to 1,000,000,000. Refused instead of guessed, as with amounts: "1e5", "0x1F4", "5000 6000" (two
 * numbers, not 50006000), "10.000" (thousands with a dot) and negative numbers. Null when it isn't one.
 */
export function parseReading(v: unknown): number | null {
  if (typeof v === "number")
    return Number.isFinite(v) && v >= 0 && v <= 1e9 ? v : null;
  if (typeof v !== "string") return null;
  const s = asciiDigits(cleanLine(v, 40).normalize("NFKC"));
  if (/\d\s+[\d,.]|[\d,.]\s+\d/.test(s)) return null;
  const m = /^(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?$/.exec(s.replace(/\s/g, ""));
  if (!m) return null;
  const n = Number(`${m[1].replace(/,/g, "")}${m[2] ? `.${m[2]}` : ""}`);
  return Number.isFinite(n) && n <= 1e9 ? n : null;
}

/** Rent or deposit that is far outside what this unit or tenancy usually takes: worth a second look, not an error. */
export function unusualRent(
  rent: number,
  deposit: number,
): "rent_low" | "rent_high" | "deposit_high" | null {
  if (rent > 0 && rent < 500) return "rent_low";
  if (rent > 1_000_000) return "rent_high";
  if (rent > 0 && deposit > rent * 24) return "deposit_high";
  return null;
}

/** What the app says about an unusual rent or deposit before the owner saves it anyway (a second tap). */
export const UNUSUAL_RENT: Record<NonNullable<ReturnType<typeof unusualRent>>, string> = {
  rent_low:
    "That rent is under ₹500 a month. Check the number, then tap again to save it.",
  rent_high:
    "That rent is over ₹10,00,000 a month. Check the number, then tap again to save it.",
  deposit_high:
    "That deposit is more than 24 months' rent. Check the number, then tap again to save it.",
};

/* ---------- phone numbers ---------- */

export const PHONE_ONE = "Enter one mobile number.";
export const PHONE_INVALID = "Enter a valid mobile number, like 98765 43210.";

/**
 * A phone number as it is stored: an Indian mobile as +91 and 10 digits ("+919876543210") however it was typed
 * (98765 43210, 098765-43210, +91 98765 43210, 91 9876543210, 0091…, ९८७६५४३२१०), or a foreign number in E.164
 * ("+14155552671"). Blank stays blank. Two numbers in one field, an extension or a note ("(office)") is refused.
 */
export function normalizePhone(v: unknown): Parsed<string> {
  if (v === null || v === undefined) return { ok: true, value: "" };
  if (typeof v !== "string") return { ok: false, error: PHONE_INVALID };
  const raw = asciiDigits(v.normalize("NFKC")).replace(INVISIBLE, "").trim();
  if (!raw) return { ok: true, value: "" };
  // More than one number, or a number with an extension.
  if (
    /[\n\r\/,;|&]/.test(raw) ||
    /\b(?:or|and|ext|extn)\b/i.test(raw) ||
    /(?:^|[^a-z])x\.?\s*\d/i.test(raw)
  )
    return { ok: false, error: PHONE_ONE };
  if (/[^\d\s+().\-]/.test(raw)) return { ok: false, error: PHONE_INVALID };
  const plus = (raw.match(/\+/g) ?? []).length;
  if (plus > 1 || (plus === 1 && !raw.startsWith("+")))
    return { ok: false, error: PHONE_INVALID };
  const d = raw.replace(/\D/g, "");
  if (d.length >= 20) return { ok: false, error: PHONE_ONE };
  let national: string | null = null;
  if (plus) {
    if (d.startsWith("91")) national = d.slice(2);
    else
      return /^[1-9]\d{7,14}$/.test(d)
        ? { ok: true, value: `+${d}` }
        : { ok: false, error: PHONE_INVALID };
  } else if (d.length === 10) national = d;
  else if (d.length === 11 && d.startsWith("0")) national = d.slice(1);
  else if (d.length === 12 && d.startsWith("91")) national = d.slice(2);
  else if (d.length === 14 && d.startsWith("0091")) national = d.slice(4);
  return national && /^[6-9]\d{9}$/.test(national)
    ? { ok: true, value: `+91${national}` }
    : { ok: false, error: PHONE_INVALID };
}

/**
 * A stored phone number in E.164 ("+919876543210"), tolerant of every shape a number may be stored in (restored backups and manual edits keep it as typed:
 * 9876543210, 09876543210, 919876543210, +91+919876543210, 0091 …, Devanagari digits). Null when it isn't a number.
 */
export function phoneE164(stored: string | null | undefined): string | null {
  const raw = asciiDigits(stored ?? "");
  let d = raw.replace(/\D/g, "");
  if (!d) return null;
  for (let i = 0; i < 4 && d.length > 10; i++) {
    if (d.startsWith("00")) d = d.slice(2);
    else if (d.startsWith("91") && d.length >= 12) d = d.slice(2);
    else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    else break;
  }
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  return raw.includes("+") && /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
}

/* ---------- UPI ID and UTR ---------- */

export const UPI_INVALID = "Enter a UPI ID like name@bank.";

/** A UPI ID (VPA): trimmed, lower case, `name@bank` with no spaces or other characters that could break a link. */
export function normalizeUpiId(v: unknown): Parsed<string> {
  if (v === null || v === undefined) return { ok: true, value: "" };
  if (typeof v !== "string") return { ok: false, error: UPI_INVALID };
  const s = cleanText(v, 120).toLowerCase();
  if (!s) return { ok: true, value: "" };
  return /^[a-z0-9._-]{2,64}@[a-z][a-z0-9._-]{1,63}$/.test(s)
    ? { ok: true, value: s }
    : { ok: false, error: UPI_INVALID };
}

/** The UPI ID as it goes into a upi:// link, for rows saved before UPI IDs were checked (spaces, capitals). */
export const upiForLink = (v: string | null | undefined) =>
  (v ?? "").replace(/\s/g, "").toLowerCase();

export const UTR_INVALID =
  "Enter the UTR or reference number from the payment (6 to 35 letters and digits).";

/**
 * A UTR / UPI reference as it is stored and compared: capitals, without spaces, hyphens, dots or slashes
 * ("upi-4329 1887 7120" → "UPI432918877120"). 6 to 35 letters and digits; blank stays blank.
 */
export function normalizeUtr(v: unknown): Parsed<string> {
  if (v === null || v === undefined) return { ok: true, value: "" };
  if (typeof v !== "string") return { ok: false, error: UTR_INVALID };
  const s = asciiDigits(v.normalize("NFKC")).replace(INVISIBLE, "").trim();
  if (!s) return { ok: true, value: "" };
  const t = s.replace(/[\s\-_./:#\u2010-\u2015]/g, "").toUpperCase();
  return /^[A-Z0-9]{6,35}$/.test(t)
    ? { ok: true, value: t }
    : { ok: false, error: UTR_INVALID };
}

/** The owner typed a UTR that another payment already used (409 `duplicate_utr`, with that payment's `paidOn`). */
export const UTR_USED =
  "This UTR was already used for another payment. Check it isn't the same payment, then save again to record it.";

/** The SQL that compares a stored UTR the way `normalizeUtr` writes it (rows from a restored backup or a manual edit may have spaces and lower case). */
export const UTR_SQL_KEY = (column: string) =>
  `upper(regexp_replace(${column}, '[^A-Za-z0-9]', '', 'g'))`;

/* ---------- dates ---------- */

/** A real calendar date in YYYY-MM-DD (not 2026-02-30), or null. */
export function isoDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v
    ? v
    : null;
}
/** A month in YYYY-MM, or null. */
export const isoMonth = (v: unknown): string | null =>
  typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null;

/** `date` moved by whole years, keeping month and day (compared as text, so 29 Feb needs no special case). */
export const plusYears = (date: string, years: number) =>
  `${String(Number(date.slice(0, 4)) + years).padStart(4, "0")}${date.slice(4)}`;
/** `date` moved by whole months, the day clamped to the month's length. */
export function plusMonths(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + months;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  const dd = Math.min(Number(date.slice(8, 10)), last);
  return `${yy}-${String(mm + 1).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}
export const plusDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** No date in pOS is earlier than this: older ones are typos (1950, 0026). */
export const EARLIEST_DATE = "2000-01-01";

export const START_TOO_EARLY = "Choose a start date in 2000 or later.";
export const START_TOO_LATE = "The start date can't be more than 18 months ahead.";
export const END_BEFORE_START = "The end date must be after the start date.";
export const END_TOO_LATE = "The end date can't be more than 10 years after the start.";

/** Problems with a tenancy's start and end dates, or null. Old start dates are fine: billing goes back 24 months at most. */
export function tenancyDatesProblem(
  startDate: string,
  endDate: string | null,
  today: string,
): string | null {
  if (startDate < EARLIEST_DATE) return START_TOO_EARLY;
  if (startDate > plusMonths(today, 18)) return START_TOO_LATE;
  if (endDate && endDate < startDate) return END_BEFORE_START;
  if (endDate && endDate > plusYears(startDate, 10)) return END_TOO_LATE;
  return null;
}

export const PAID_IN_FUTURE = "The payment date can't be in the future.";
export const PAID_TOO_EARLY =
  "The payment date can't be more than a month before the tenancy started.";
export const DATE_TOO_EARLY = "Choose a date in 2000 or later.";

/** Problems with a payment's date, or null: not in the future, and at most 31 days before the tenancy began (an advance). */
export function paymentDateProblem(
  paidOn: string,
  tenancyStart: string | null,
  today: string,
): string | null {
  if (paidOn > today) return PAID_IN_FUTURE;
  if (paidOn < EARLIEST_DATE) return DATE_TOO_EARLY;
  if (tenancyStart && paidOn < plusDays(tenancyStart, -31)) return PAID_TOO_EARLY;
  return null;
}

export const EXPENSE_IN_FUTURE = "The expense date can't be in the future.";
export const EXPENSE_TOO_OLD = "Choose a date within the last 5 years.";

export function expenseDateProblem(date: string, today: string): string | null {
  if (date > today) return EXPENSE_IN_FUTURE;
  if (date < plusYears(today, -5)) return EXPENSE_TOO_OLD;
  return null;
}

export const READING_IN_FUTURE = "The reading date can't be in the future.";

export function readingDateProblem(date: string, today: string): string | null {
  if (date > today) return READING_IN_FUTURE;
  if (date < EARLIEST_DATE) return DATE_TOO_EARLY;
  return null;
}

export const NEXT_DATE_TOO_LATE = "Choose a date within the next 2 years.";

/* ---------- email and password ---------- */

export const EMAIL_INVALID = "Enter a valid email address.";
export const EMAIL_INVALID_OPTIONAL = "Enter a valid email address, or leave it blank.";

/**
 * An email address as it is stored: trimmed, lower case, plain ASCII `name@domain.tld` of at most 254 characters.
 * Never cut short (a cut address is someone else's), and invisible characters are refused, not removed, because
 * the sign-in key is salted with the address exactly as typed.
 */
export function normalizeEmail(v: unknown): Parsed<string> {
  if (typeof v !== "string") return { ok: false, error: EMAIL_INVALID };
  const s = v.trim().toLowerCase();
  if (s.length > 254) return { ok: false, error: EMAIL_INVALID };
  const at = s.lastIndexOf("@");
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const ok =
    at > 0 &&
    local.length <= 64 &&
    /^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*$/.test(local) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(domain);
  return ok ? { ok: true, value: s } : { ok: false, error: EMAIL_INVALID };
}

/** An optional email (a tenant's): blank is fine, anything else must be a valid address. */
export function normalizeOptionalEmail(v: unknown): Parsed<string> {
  if (v === null || v === undefined) return { ok: true, value: "" };
  if (typeof v === "string" && !v.trim()) return { ok: true, value: "" };
  const r = normalizeEmail(v);
  return r.ok ? r : { ok: false, error: EMAIL_INVALID_OPTIONAL };
}

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 256;
export const PASSWORD_SHORT = "Use a password with at least 8 characters.";
export const PASSWORD_LONG = "Use a password of at most 256 characters.";
export const PASSWORD_BLANK = "A password can't be only spaces.";

/**
 * Why a new password can't be used, or null. Length is counted in characters (an emoji is one, not two), and a
 * password longer than 256 is refused rather than silently cut.
 */
export function passwordProblem(password: string): string | null {
  const n = [...password].length;
  if (n < MIN_PASSWORD) return PASSWORD_SHORT;
  if (n > MAX_PASSWORD) return PASSWORD_LONG;
  if (!password.trim()) return PASSWORD_BLANK;
  return null;
}
