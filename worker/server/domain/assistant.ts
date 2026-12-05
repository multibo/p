/*
 * The pOS assistant (a text model through the AI Gateway, core/ai.ts). Three jobs, each with an answer that never needs
 * the model (shared/assistant.ts), so the owner always gets something useful and correct:
 *
 *   reminderDraft    A WhatsApp rent reminder in English or Hindi, friendly or firm.
 *   requestSummary   Where a maintenance request stands and the next step.
 *   reportAnswer     A plain answer to a question about income, expenses, occupancy, late payers or tax.
 *
 * The model only phrases: its reply is used when it passes the checks in shared/assistant.ts (the right language, no
 * links, and no rupee amount that isn't in the facts). Otherwise, or when AI is off (ASSISTANT_AI=off, no
 * AI key), slow (AI_TIMEOUT_MS) or over the daily allowance per workspace, the template answer is returned. Every
 * reply says which one it is (`source`), so the screen can label AI text as a draft to check.
 */
import { eq } from "drizzle-orm";
import { db, profiles } from "../../db/index.ts";
import { assistantAiEnabled, runText } from "../core/ai.ts";
import { rateLimit } from "../core/rateLimit.ts";
import { addMonths, monthOf, todayIST } from "../core/util.ts";
import { ensureCharges, loadLedger, loadWorkspace } from "./data.ts";
import { buildReport } from "./reports.ts";
import {
  acceptReminder,
  acceptReportAnswer,
  acceptRequestSummary,
  reminderPrompt,
  reminderTemplate,
  reportAnswerTemplate,
  reportPeriod,
  reportPrompt,
  reportTopic,
  requestPrompt,
  requestSummaryTemplate,
  type Lang,
  type ReminderFacts,
  type ReportFacts,
  type RequestFacts,
  type Tone,
} from "../../../shared/assistant.ts";

export type Source = "ai" | "template";

/** AI calls per workspace per day; past it the assistant still answers, from the templates. */
const DAILY_AI_CALLS = 150;

export const cleanLang = (v: unknown): Lang => (v === "hi" ? "hi" : "en");
export const cleanTone = (v: unknown): Tone =>
  v === "firm" ? "firm" : "friendly";

/** True when this workspace may make one more AI call today (counts the call). */
async function aiAllowed(ownerId: string): Promise<boolean> {
  if (!assistantAiEnabled()) return false;
  try {
    return await rateLimit(
      `assistant:${ownerId}`,
      DAILY_AI_CALLS,
      24 * 60 * 60_000,
    );
  } catch {
    return true;
  }
}

export function assistantStatus() {
  return { ai: assistantAiEnabled() };
}

/* ---- Reminders ---- */

export async function reminderDraft(
  ownerId: string,
  chargeId: number,
  opts: { lang: Lang; tone: Tone; ai: boolean },
): Promise<{
  text: string;
  source: Source;
  template: string;
  phone: string;
} | null> {
  const ws = await loadWorkspace(ownerId);
  await ensureCharges(ownerId, ws);
  const [row] = (await loadLedger(ws)).filter((r) => r.id === chargeId);
  if (!row) return null;
  const [owner] = await db
    .select({ fullName: profiles.fullName, upiId: profiles.upiId })
    .from(profiles)
    .where(eq(profiles.id, ownerId));
  const facts: ReminderFacts = {
    tenantName: row.tenantName,
    unitLabel: row.unitLabel,
    month: row.month,
    balance: row.balance > 0 ? row.balance : row.amount,
    dueDate: row.dueDate,
    today: todayIST(),
    owner: owner?.fullName ?? "",
    upiId: owner?.upiId || undefined,
  };
  const template = reminderTemplate(facts, opts.lang, opts.tone);
  if (opts.ai && (await aiAllowed(ownerId))) {
    const { system, prompt } = reminderPrompt(facts, opts.lang, opts.tone);
    const text = acceptReminder(
      await runText({ system, prompt, maxTokens: 220, temperature: 0.6 }),
      facts,
      opts.lang,
    );
    if (text) return { text, source: "ai", template, phone: row.tenantPhone };
  }
  return {
    text: template,
    source: "template",
    template,
    phone: row.tenantPhone,
  };
}

/* ---- Maintenance requests ---- */

export async function requestSummary(
  ownerId: string,
  facts: RequestFacts,
  opts: { lang: Lang; ai: boolean },
): Promise<{ summary: string; next: string; source: Source }> {
  const fallback = requestSummaryTemplate(facts, opts.lang);
  // A request with nothing but a title has nothing for a model to add.
  const worthAsking =
    facts.description.trim().length > 40 || facts.comments.length >= 2;
  if (opts.ai && worthAsking && (await aiAllowed(ownerId))) {
    const { system, prompt } = requestPrompt(facts, opts.lang);
    const got = acceptRequestSummary(
      await runText({ system, prompt, maxTokens: 260 }),
      opts.lang,
    );
    if (got) return { ...got, source: "ai" };
  }
  return { ...fallback, source: "template" };
}

/* ---- Report questions ---- */

export async function reportAnswer(
  ownerId: string,
  question: string,
  opts: { lang: Lang; ai: boolean; propertyId?: number },
): Promise<{
  answer: string;
  source: Source;
  topic: string;
  period: string;
  link: string;
}> {
  const today = todayIST();
  const per = reportPeriod(question, today);
  const cur = monthOf(today);
  const fyNow =
    Number(cur.slice(5, 7)) >= 4
      ? Number(cur.slice(0, 4))
      : Number(cur.slice(0, 4)) - 1;
  // A named month further back than a year widens the window to reach it (up to two years).
  const back =
    per.kind === "month"
      ? (Number(cur.slice(0, 4)) - Number(per.month.slice(0, 4))) * 12 +
        Number(cur.slice(5, 7)) -
        Number(per.month.slice(5, 7)) +
        1
      : 12;
  const span = Math.min(24, Math.max(12, back));
  const r = await buildReport(
    ownerId,
    per.kind === "fy" ? { fy: fyNow } : { span },
    opts.propertyId,
  );
  const months =
    per.kind === "lastMonth"
      ? r.months.filter((m) => m.month === addMonths(cur, -1))
      : per.kind === "month"
        ? r.months.filter((m) => m.month === per.month)
        : r.months;
  const one = per.kind === "lastMonth" || per.kind === "month";
  const sum = (k: "income" | "expenses" | "billed" | "collectedOnBill") =>
    months.reduce((s, m) => s + m[k], 0);
  const income = one ? sum("income") : r.totals.income;
  const expenses = one ? sum("expenses") : r.totals.expenses;
  const billed = one ? sum("billed") : r.totals.billed;
  const collected = one ? sum("collectedOnBill") : r.totals.collected;
  const unitMonths = months.reduce((s, m) => s + m.units, 0);
  const occ = months.reduce((s, m) => s + m.occupied, 0);
  const MONTHS =
    "January February March April May June July August September October November December".split(
      " ",
    );
  const monthName = (m: string) =>
    `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
  const period = one
    ? months[0]
      ? monthName(months[0].month)
      : per.kind === "month"
        ? monthName(per.month)
        : monthName(addMonths(cur, -1))
    : per.kind === "fy"
      ? r.label
      : "The last 12 months";
  const scope = opts.propertyId
    ? (r.properties.find((p) => p.id === opts.propertyId)?.name ?? "")
    : "All properties";
  const facts: ReportFacts = {
    period,
    scope,
    income,
    expenses,
    profit: income - expenses,
    billed,
    collected,
    collectionRate: billed ? Math.round((collected / billed) * 100) : 100,
    occupancy: unitMonths ? Math.round((occ / unitMonths) * 100) : 0,
    units: r.totals.units,
    // Categories, late payers and vacancy are for the whole window (the report doesn't split them by month).
    topCategories: r.categories.slice(0, 5),
    latePayers: r.latePayers.slice(0, 5).map((p) => ({
      name: p.tenantName,
      lateMonths: p.lateMonths,
      months: p.months,
      avgDaysLate: p.avgDaysLate,
    })),
    vacancy: r.vacancy
      .slice(0, 5)
      .map((v) => ({ unit: v.unitLabel, vacantMonths: v.vacantMonths })),
    tax: {
      rentReceived: r.tax.rentReceived,
      municipalTax: r.tax.municipalTax,
      standardDeduction: r.tax.standardDeduction,
      taxable: r.tax.taxable,
    },
    tds: r.tds.tenants.map((x) => ({
      name: x.tenantName,
      monthlyRent: x.monthlyRent,
      tds: x.tds,
    })),
    months: months.map((m) => ({
      month: m.month,
      income: m.income,
      expenses: m.expenses,
    })),
  };
  const topic = reportTopic(question);
  const link = `/more/reports${per.kind === "fy" ? `?fy=${fyNow}` : ""}`;
  if (opts.ai && (await aiAllowed(ownerId))) {
    const { system, prompt } = reportPrompt(question, facts, opts.lang);
    const answer = acceptReportAnswer(
      await runText({ system, prompt, maxTokens: 260 }),
      facts,
      opts.lang,
    );
    if (answer) return { answer, source: "ai", topic, period, link };
  }
  return {
    answer: reportAnswerTemplate(facts, topic, opts.lang),
    source: "template",
    topic,
    period,
    link,
  };
}
