/*
 * The pOS assistant's deterministic half: what it says when AI is off, slow or gives a reply that doesn't
 * hold up, and the checks that decide whether an AI reply holds up. Pure functions (no DOM, no storage, no imports
 * from src/ or worker/), shared by the server (worker/server/domain/assistant.ts) and unit-tested on their own.
 *
 *   Reminder drafts     WhatsApp rent reminders in English or Hindi, friendly or firm, before or after the due date.
 *   Request summaries   Where a maintenance request stands and the next step, from its status and updates.
 *   Report answers      A plain answer to "how much did I spend on repairs this year?" from the report's numbers.
 *
 * AI replies are accepted only when every rupee amount in them is one the facts contain, so the model can phrase an
 * answer but never invent a number.
 */

export type Lang = "en" | "hi";
export type Tone = "friendly" | "firm";

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
/** ₹12,500 with lakh grouping (the same as the app's `rupees`). */
export const rupees = (n: number) => `₹${inr.format(Math.round(n ?? 0))}`;
export const firstName = (n: string) =>
  (n || "").trim().split(/[\s&]/)[0] ?? "";

const MONTHS_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTHS_HI = [
  "जनवरी",
  "फ़रवरी",
  "मार्च",
  "अप्रैल",
  "मई",
  "जून",
  "जुलाई",
  "अगस्त",
  "सितंबर",
  "अक्टूबर",
  "नवंबर",
  "दिसंबर",
];
/** "November 2026" / "नवंबर 2026" for YYYY-MM. */
export function monthText(m: string, lang: Lang = "en") {
  const i = Number(m.slice(5, 7)) - 1;
  return `${(lang === "hi" ? MONTHS_HI : MONTHS_EN)[i] ?? ""} ${m.slice(0, 4)}`.trim();
}
/** "5 Nov" / "5 नवंबर" for YYYY-MM-DD. */
export function dayText(d: string, lang: Lang = "en") {
  const i = Number(d.slice(5, 7)) - 1;
  const day = Number(d.slice(8, 10));
  return lang === "hi"
    ? `${day} ${MONTHS_HI[i] ?? ""}`
    : `${day} ${(MONTHS_EN[i] ?? "").slice(0, 3)}`;
}

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/* ---------------------------------------------------------------------------------------------------------------- */
/* Reminder drafts                                                                                                  */
/* ---------------------------------------------------------------------------------------------------------------- */

export interface ReminderFacts {
  tenantName: string;
  unitLabel: string;
  /** YYYY-MM */
  month: string;
  balance: number;
  /** YYYY-MM-DD */
  dueDate: string;
  today: string;
  owner: string;
  /** The owner's UPI ID, when set: the message can name it. */
  upiId?: string;
}

export type ReminderStage = "upcoming" | "today" | "overdue";
export function reminderStage(
  f: Pick<ReminderFacts, "dueDate" | "today">,
): ReminderStage {
  const d = daysBetween(f.today, f.dueDate);
  return d > 0 ? "upcoming" : d === 0 ? "today" : "overdue";
}

/** The reminder pOS writes itself, in English or Hindi. Always correct, never needs the network. */
export function reminderTemplate(
  f: ReminderFacts,
  lang: Lang,
  tone: Tone,
): string {
  const name = firstName(f.tenantName) || (lang === "hi" ? "" : "there");
  const stage = reminderStage(f);
  const late = Math.max(0, daysBetween(f.dueDate, f.today));
  const amount = rupees(f.balance);
  const sign = f.owner ? ` – ${f.owner}` : "";
  if (lang === "hi") {
    const hello = name ? `नमस्ते ${name} जी` : "नमस्ते";
    const what = `${f.unitLabel} का ${monthText(f.month, "hi")} का किराया (${amount})`;
    const pay = f.upiId
      ? `आप ${f.upiId} पर UPI से या pOS ऐप से भुगतान करके "मैंने भुगतान कर दिया" पर टैप कर सकते हैं।`
      : `आप pOS ऐप से UPI द्वारा भुगतान करके "मैंने भुगतान कर दिया" पर टैप कर सकते हैं।`;
    if (stage === "upcoming")
      return `${hello}, एक छोटी सी सूचना: ${what} ${dayText(f.dueDate, "hi")} को देय है। ${pay} धन्यवाद!${sign}`;
    if (stage === "today")
      return `${hello}, ${what} आज देय है। ${pay} धन्यवाद!${sign}`;
    if (tone === "firm")
      return `${hello}, ${what} अब ${late} दिन से बकाया है (देय तिथि ${dayText(f.dueDate, "hi")})। कृपया आज ही भुगतान करें। ${pay}${sign}`;
    return `${hello}, याद दिला रहे हैं कि ${what} ${dayText(f.dueDate, "hi")} को देय था। ${pay} धन्यवाद!${sign}`;
  }
  const what = `rent for ${f.unitLabel} for ${monthText(f.month)} (${amount})`;
  const pay = f.upiId
    ? `You can pay by UPI to ${f.upiId} or from the pOS app and tap "I have paid".`
    : `You can pay by UPI from the pOS app and tap "I have paid".`;
  if (stage === "upcoming")
    return `Hi ${name}, a quick heads-up that ${what} is due on ${dayText(f.dueDate)}. ${pay} Thank you!${sign}`;
  if (stage === "today")
    return `Hi ${name}, a quick reminder that ${what} is due today. ${pay} Thank you!${sign}`;
  if (tone === "firm")
    return `Hi ${name}, ${what} is now ${late} ${late === 1 ? "day" : "days"} overdue (it was due on ${dayText(f.dueDate)}). Please pay today. ${pay}${sign}`;
  return `Hi ${name}, a gentle reminder that ${what} was due on ${dayText(f.dueDate)}. ${pay} Thank you!${sign}`;
}

/** What the model is told for a reminder: the facts, the language and the tone, and the rules. */
export function reminderPrompt(f: ReminderFacts, lang: Lang, tone: Tone) {
  const stage = reminderStage(f);
  const late = Math.max(0, daysBetween(f.dueDate, f.today));
  const system =
    "You write short WhatsApp messages from an Indian landlord to a tenant about rent. Reply with the message only: " +
    "no quotes, no greeting line breaks, no links, no emojis, at most 60 words. Never change an amount or a date. " +
    "Be polite and human; a firm message is clear and direct, never rude or threatening.";
  const facts = [
    `Tenant first name: ${firstName(f.tenantName)}`,
    `Home: ${f.unitLabel}`,
    `Rent month: ${monthText(f.month)}`,
    `Amount due: ${rupees(f.balance)}`,
    `Due date: ${dayText(f.dueDate)}`,
    stage === "upcoming"
      ? `Status: due in ${daysBetween(f.today, f.dueDate)} days`
      : stage === "today"
        ? "Status: due today"
        : `Status: ${late} days overdue`,
    f.upiId ? `Landlord UPI ID: ${f.upiId}` : "",
    "How to pay: by UPI from the pOS app, then tap “I have paid”.",
    `Sign off with: ${f.owner || "the landlord"}`,
  ].filter(Boolean);
  const prompt =
    `${facts.join("\n")}\n\nWrite the message in ${lang === "hi" ? "Hindi (Devanagari script; keep names, the home and ₹ amounts as given)" : "English"}. ` +
    `Tone: ${tone === "firm" && stage === "overdue" ? "firm" : "friendly"}.`;
  return { system, prompt };
}

/** Rupee amounts in a text, as numbers ("₹12,000" and "Rs 12000" both read as 12000). */
export function amountsIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?:₹|rs\.?|inr)\s*([\d][\d,]*(?:\.\d+)?)/gi))
    out.push(Math.round(Number(m[1].replace(/,/g, ""))));
  return out;
}
const DEVANAGARI = /[ऀ-ॿ]/;

/** Cleans an AI draft and decides whether it can be offered. Returns null when the template must be used instead. */
export function acceptReminder(
  raw: string | null,
  f: ReminderFacts,
  lang: Lang,
): string | null {
  if (!raw) return null;
  let s = raw
    .replace(/^\s*(message|draft|संदेश)\s*[:：]\s*/i, "")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/\s+\n/g, "\n")
    .trim();
  if (s.length < 30 || s.length > 700) return null;
  if (/https?:|www\.|<\/?[a-z]/i.test(s)) return null;
  if (lang === "hi" && !DEVANAGARI.test(s)) return null;
  if (lang === "en" && DEVANAGARI.test(s)) return null;
  const amounts = amountsIn(s);
  // The amount due must be in the message, and no other amount may appear.
  if (!amounts.includes(Math.round(f.balance))) return null;
  if (amounts.some((a) => a !== Math.round(f.balance))) return null;
  if (f.owner && !s.includes(f.owner) && !s.includes(firstName(f.owner)))
    s = `${s} – ${f.owner}`;
  return s;
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Request summaries                                                                                                */
/* ---------------------------------------------------------------------------------------------------------------- */

export interface RequestFacts {
  title: string;
  description: string;
  status: "open" | "in_progress" | "done" | string;
  priority: "low" | "medium" | "high" | string;
  /** YYYY-MM-DD */
  createdOn: string;
  /** YYYY-MM-DD of the last change or update. */
  updatedOn: string;
  today: string;
  unitLabel: string;
  propertyName: string;
  raisedByName: string;
  assignedName: string;
  comments: { authorName: string; body: string; on: string }[];
}

export interface RequestSummary {
  summary: string;
  next: string;
}

const clip = (s: string, n: number) => {
  const t = (s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** Status changes are saved as updates too ("Marked done."); a summary skips them when quoting the latest update. */
const isStatusNote = (b: string) =>
  /^(Reopened|Marked in progress|Marked done)\.$/.test(b.trim());

export function requestSummaryTemplate(
  r: RequestFacts,
  lang: Lang,
): RequestSummary {
  const age = Math.max(0, daysBetween(r.createdOn, r.today));
  const quiet = Math.max(0, daysBetween(r.updatedOn, r.today));
  const notes = r.comments.filter((c) => !isStatusNote(c.body));
  const last = notes.at(-1);
  const who = firstName(r.assignedName);
  const where = [r.unitLabel, r.propertyName].filter(Boolean).join(", ");
  if (lang === "hi") {
    const st =
      r.status === "done"
        ? "पूरा हो चुका है"
        : r.status === "in_progress"
          ? "पर काम चल रहा है"
          : "अभी खुला है";
    const parts = [
      `${where}: “${clip(r.title, 60)}” ${st}${r.priority === "high" ? " (बहुत ज़रूरी)" : ""}।`,
      `${age === 0 ? "आज" : `${age} दिन पहले`} ${r.raisedByName || "किसी ने"} ने बताया${who ? `, ${who} देख रहे हैं` : r.status === "done" ? "" : ", अभी किसी को नहीं सौंपा गया"}।`,
      last
        ? `आख़िरी अपडेट (${last.authorName || "टीम"}): “${clip(last.body, 110)}”`
        : notes.length
          ? ""
          : "अभी कोई अपडेट नहीं।",
    ].filter(Boolean);
    const next =
      r.status === "done"
        ? "कुछ बाकी नहीं। अगर समस्या लौटे तो दोबारा खोलें।"
        : !who
          ? r.priority === "high"
            ? "बहुत ज़रूरी है: आज ही किसी स्टाफ़ को सौंपें।"
            : "किसी स्टाफ़ को सौंपें ताकि काम शुरू हो।"
          : r.status === "open"
            ? `${who} से काम शुरू करने को कहें।`
            : quiet >= 3
              ? `${quiet} दिन से कोई अपडेट नहीं। ${who} से हाल पूछें।`
              : "काम चल रहा है। पूरा होने पर “हो गया” पर टैप करें।";
    return { summary: parts.join(" "), next };
  }
  const st =
    r.status === "done"
      ? "is done"
      : r.status === "in_progress"
        ? "is in progress"
        : "is open";
  const parts = [
    `${where}: “${clip(r.title, 60)}” ${st}${r.priority === "high" ? " (urgent)" : ""}.`,
    `Reported ${age === 0 ? "today" : age === 1 ? "yesterday" : `${age} days ago`} by ${r.raisedByName || "someone"}${who ? `, with ${who}` : r.status === "done" ? "" : ", not assigned yet"}.`,
    last
      ? `Latest update from ${last.authorName || "the team"}: “${clip(last.body, 110)}”`
      : "No updates yet.",
  ];
  const next =
    r.status === "done"
      ? "Nothing left to do. Reopen it if the problem comes back."
      : !who
        ? r.priority === "high"
          ? "Urgent: assign it to a staff member today."
          : "Assign it to a staff member so work can start."
        : r.status === "open"
          ? `Ask ${who} to start work.`
          : quiet >= 3
            ? `No update for ${quiet} days. Check in with ${who}.`
            : "Work is under way. Mark it done when it's fixed.";
  return { summary: parts.join(" "), next };
}

export function requestPrompt(r: RequestFacts, lang: Lang) {
  const system =
    "You summarise maintenance requests for an Indian landlord. Use only the facts given. Reply as JSON: " +
    '{"summary": "...", "next": "..."}. summary: at most 2 short sentences on what is wrong and where it stands. ' +
    "next: one short sentence with the next step. No names or facts that aren't given.";
  const lines = [
    `Title: ${r.title}`,
    r.description ? `Description: ${clip(r.description, 600)}` : "",
    `Home: ${[r.unitLabel, r.propertyName].filter(Boolean).join(", ")}`,
    `Status: ${r.status}; priority: ${r.priority}`,
    `Reported on ${r.createdOn} by ${r.raisedByName || "someone"}; today is ${r.today}; last change ${r.updatedOn}`,
    `Assigned to: ${r.assignedName || "nobody"}`,
    "Updates, oldest first:",
    ...r.comments
      .slice(-12)
      .map(
        (c) => `- ${c.on} ${c.authorName || "someone"}: ${clip(c.body, 240)}`,
      ),
  ].filter(Boolean);
  return {
    system,
    prompt: `${lines.join("\n")}\n\nWrite it in ${lang === "hi" ? "Hindi (Devanagari script)" : "English"}.`,
  };
}

/** Reads `{summary, next}` from a model reply (JSON, possibly wrapped in a code fence). */
export function acceptRequestSummary(
  raw: string | null,
  lang: Lang,
): RequestSummary | null {
  if (!raw) return null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let v: unknown;
  try {
    v = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const o = v as { summary?: unknown; next?: unknown };
  if (typeof o.summary !== "string" || typeof o.next !== "string") return null;
  const summary = clip(o.summary, 400);
  const next = clip(o.next, 200);
  if (summary.length < 10 || !next) return null;
  if (/https?:|<\/?[a-z]/i.test(summary + next)) return null;
  if (lang === "hi" && !DEVANAGARI.test(summary)) return null;
  return { summary, next };
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Report questions                                                                                                 */
/* ---------------------------------------------------------------------------------------------------------------- */

export type ReportTopic =
  "income" | "expenses" | "profit" | "occupancy" | "late" | "tax" | "overview";

/** Which numbers a question is about. English, Hinglish and Hindi words all count. */
export function reportTopic(q: string): ReportTopic {
  const s = q.toLowerCase();
  const has = (re: RegExp) => re.test(s);
  if (has(/\b(tax\w*|tds|194|hra|itr)\b|टैक्स|आयकर/)) return "tax";
  if (
    has(/\b(late|overdue|default|defaulter|pending|owe|owes|due)\b|देर|बकाया|लेट/)
  )
    return "late";
  if (has(/\b(vacan|empty|occup|unlet)\w*|खाली/)) return "occupancy";
  if (has(/\b(profit|net|margin|bacha|bachat|munafa)\b|मुनाफ़ा|मुनाफा|बचत|लाभ/))
    return "profit";
  if (
    has(
      /\b(spen[dt]|spending|expense|expenses|cost|costs|repair|repairs|kharch|kharcha)\b|खर्च/,
    )
  )
    return "expenses";
  if (
    has(
      /\b(income|earn|earned|earning|received|collect|collected|collection|rent in|kamai)\b|कमाई|आय|मिला|वसूल/,
    )
  )
    return "income";
  return "overview";
}

/** The window a question asks about: the current FY, last month, a named month, or the last 12 months. */
export type ReportPeriod =
  | { kind: "fy" }
  | { kind: "lastMonth" }
  | { kind: "month"; month: string }
  | { kind: "year" };

export function reportPeriod(q: string, today: string): ReportPeriod {
  const s = q.toLowerCase();
  if (/\b(fy|financial year|this year|is saal)\b|वित्त|इस साल/.test(s))
    return { kind: "fy" };
  if (/\blast month\b|\bpichhle mahine\b|पिछले महीने/.test(s))
    return { kind: "lastMonth" };
  // "may" is also a verb, so May counts only after "in", "for", "of" or "during".
  const i = MONTHS_EN.findIndex((m) =>
    m === "May"
      ? /\b(in|for|of|during) may\b/.test(s)
      : new RegExp(
          `\\b(${m.toLowerCase()}|${m.slice(0, 3).toLowerCase()})\\b`,
        ).test(s),
  );
  const j = MONTHS_HI.findIndex((m) => s.includes(m));
  const k = i >= 0 ? i : j;
  if (k >= 0) {
    const y = Number(today.slice(0, 4));
    const mm = String(k + 1).padStart(2, "0");
    // The most recent such month that isn't in the future.
    const month =
      `${y}-${mm}` <= today.slice(0, 7) ? `${y}-${mm}` : `${y - 1}-${mm}`;
    return { kind: "month", month };
  }
  return { kind: "year" };
}

export interface ReportFacts {
  /** "FY 2026–27", "November 2026", "Last 12 months" */
  period: string;
  scope: string;
  income: number;
  expenses: number;
  profit: number;
  billed: number;
  collected: number;
  /** Whole percent. */
  collectionRate: number;
  occupancy: number;
  units: number;
  topCategories: { category: string; amount: number }[];
  latePayers: {
    name: string;
    lateMonths: number;
    months: number;
    avgDaysLate: number;
  }[];
  vacancy: { unit: string; vacantMonths: number }[];
  tax: {
    rentReceived: number;
    municipalTax: number;
    standardDeduction: number;
    taxable: number;
  };
  tds: { name: string; monthlyRent: number; tds: number }[];
  /** The months in the window, oldest first. */
  months: { month: string; income: number; expenses: number }[];
}

/** Every number an answer may quote: all numbers in the facts, plus the years named in them. */
export function allowedNumbers(f: ReportFacts): Set<number> {
  const out = new Set<number>();
  const walk = (v: unknown) => {
    if (typeof v === "number") out.add(Math.round(v));
    else if (typeof v === "string")
      for (const m of v.matchAll(/\d{4}/g)) out.add(Number(m[0]));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(f);
  // Rules an answer may mention: section 194-IB, its ₹50,000 a month threshold, the ₹1 lakh HRA PAN limit.
  for (const n of [194, 50_000, 1_00_000]) out.add(n);
  return out;
}

/** Numbers of 100 and more in a text (amounts and years; small counts and percentages aren't checked). */
export function bigNumbersIn(text: string): number[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)]
    .map((m) => Math.round(Number(m[0].replace(/,/g, ""))))
    .filter((n) => Number.isFinite(n) && n >= 100);
}

export function reportAnswerTemplate(
  f: ReportFacts,
  topic: ReportTopic,
  lang: Lang,
): string {
  const p = f.period;
  const r = rupees;
  if (lang === "hi") {
    switch (topic) {
      case "income":
        return `${p} में आपको किराये के ${r(f.income)} मिले। बिल किए गए ${r(f.billed)} में से ${r(f.collected)} वसूल हुए (${f.collectionRate}%)।`;
      case "expenses": {
        const top = f.topCategories[0];
        return `${p} में खर्च ${r(f.expenses)} रहा।${top ? ` सबसे ज़्यादा ${top.category} पर: ${r(top.amount)}।` : ""}`;
      }
      case "profit":
        return `${p} में आय ${r(f.income)}, खर्च ${r(f.expenses)}, यानी मुनाफ़ा ${r(f.profit)}।`;
      case "occupancy": {
        const v = f.vacancy[0];
        return `${p} में ${f.units} यूनिट भरे रहने की दर ${f.occupancy}% रही।${v ? ` ${v.unit} सबसे ज़्यादा खाली रहा: ${v.vacantMonths} महीने।` : " कोई यूनिट खाली नहीं रहा।"}`;
      }
      case "late": {
        if (!f.latePayers.length)
          return `${p} में किसी किरायेदार ने देर से भुगतान नहीं किया।`;
        const l = f.latePayers
          .slice(0, 3)
          .map((x) => `${x.name} (${x.months} में से ${x.lateMonths} महीने)`);
        return `${p} में देर से भुगतान: ${l.join(", ")}।`;
      }
      case "tax":
        return `${p} में मिला किराया ${r(f.tax.rentReceived)}, नगर निगम कर ${r(f.tax.municipalTax)}, 30% मानक कटौती ${r(f.tax.standardDeduction)}, कर योग्य आय लगभग ${r(f.tax.taxable)}।${f.tds.length ? ` ${f.tds.length} किरायेदार 194-IB के तहत TDS काटेंगे: कुल ${r(f.tds.reduce((s, x) => s + x.tds, 0))}।` : ""} अपने CA से पुष्टि करें।`;
      default:
        return `${p}: आय ${r(f.income)}, खर्च ${r(f.expenses)}, मुनाफ़ा ${r(f.profit)}। वसूली ${f.collectionRate}%, भराव ${f.occupancy}%।`;
    }
  }
  switch (topic) {
    case "income":
      return `${p}: you received ${r(f.income)} in rent. Of ${r(f.billed)} billed, ${r(f.collected)} came in (${f.collectionRate}%).`;
    case "expenses": {
      const top = f.topCategories[0];
      return `${p}: you spent ${r(f.expenses)}.${top ? ` The biggest share was ${top.category}: ${r(top.amount)}.` : ""}`;
    }
    case "profit":
      return `${p}: income ${r(f.income)} less expenses ${r(f.expenses)} leaves a profit of ${r(f.profit)}.`;
    case "occupancy": {
      const v = f.vacancy[0];
      return `${p}: your ${f.units} ${f.units === 1 ? "unit was" : "units were"} ${f.occupancy}% occupied.${v ? ` ${v.unit} was empty longest: ${v.vacantMonths} ${v.vacantMonths === 1 ? "month" : "months"}.` : " No unit stood empty."}`;
    }
    case "late": {
      if (!f.latePayers.length) return `${p}: nobody paid late.`;
      const l = f.latePayers
        .slice(0, 3)
        .map((x) => `${x.name} (${x.lateMonths} of ${x.months} months)`);
      return `${p}: late payers were ${l.join(", ")}.`;
    }
    case "tax":
      return `${p}: rent received ${r(f.tax.rentReceived)}, municipal tax ${r(f.tax.municipalTax)}, 30% standard deduction ${r(f.tax.standardDeduction)}, so taxable income from house property is about ${r(f.tax.taxable)}.${f.tds.length ? ` ${f.tds.length} ${f.tds.length === 1 ? "tenant pays" : "tenants pay"} over ₹50,000 a month and should deduct TDS under 194-IB: ${r(f.tds.reduce((s, x) => s + x.tds, 0))} in all.` : ""} Check with your CA.`;
    default:
      return `${p}: income ${r(f.income)}, expenses ${r(f.expenses)}, profit ${r(f.profit)}. ${f.collectionRate}% of billed rent collected, ${f.occupancy}% occupancy.`;
  }
}

export function reportPrompt(question: string, f: ReportFacts, lang: Lang) {
  const system =
    "You are the assistant in pOS, a rent app for Indian landlords. Answer the landlord's question using ONLY the " +
    "JSON facts. All money is in rupees: write it as ₹ with Indian digit grouping (₹1,25,000), exactly as in the " +
    "facts; never calculate new totals. If the facts don't answer the question, say what you can tell from them. " +
    "At most 3 short sentences, plain text, no lists or markdown. For tax, add that a CA should confirm.";
  return {
    system,
    prompt:
      `Facts: ${JSON.stringify(f)}\n\nQuestion: ${clip(question, 300)}\n\n` +
      `Answer in ${lang === "hi" ? "Hindi (Devanagari script)" : "English"}.`,
  };
}

/** An AI answer is used only if every amount and year in it appears in the facts. */
export function acceptReportAnswer(
  raw: string | null,
  f: ReportFacts,
  lang: Lang,
): string | null {
  if (!raw) return null;
  const s = raw
    .replace(/\*\*|__|^#+\s*/gm, "")
    .replace(/^\s*(answer|उत्तर)\s*[:：]\s*/i, "")
    .trim();
  if (s.length < 10 || s.length > 800) return null;
  if (/https?:|<\/?[a-z]/i.test(s)) return null;
  if (lang === "hi" && !DEVANAGARI.test(s)) return null;
  const ok = allowedNumbers(f);
  if (bigNumbersIn(s).some((n) => !ok.has(n))) return null;
  return s;
}
