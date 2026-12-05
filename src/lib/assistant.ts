/**
 * The pOS assistant (AI Gateway on the server, worker/server/domain/assistant.ts). Every answer comes with `source`:
 * "ai" text is a draft to check before sending; "template" text was written by pOS from the numbers alone.
 * When AI is off, slow or over its daily allowance, the server answers from the templates, so these calls
 * only fail for the usual reasons (offline, signed out, not found).
 */
import { api } from "./api";
import { getLocale } from "./i18n";

/** WhatsApp links: use `whatsappLink` from ./links. */

export type AssistantSource = "ai" | "template";
export type ReminderTone = "friendly" | "firm";
export type AssistantLang = "en" | "hi";

export interface ReminderDraft {
  text: string;
  source: AssistantSource;
  /** The template version, to fall back to if the person prefers it. */
  template: string;
  /** Tenant's phone, for the WhatsApp link. */
  phone: string;
}
export interface RequestSummaryReply {
  summary: string;
  next: string;
  source: AssistantSource;
}
export interface ReportAnswerReply {
  answer: string;
  source: AssistantSource;
  topic: string;
  period: string;
  /** Where the full numbers are (e.g. "/more/reports?fy=2026"). */
  link: string;
}

const lang = (l?: AssistantLang): AssistantLang =>
  l ?? (getLocale() === "hi" ? "hi" : "en");

export const assistantStatus = () => api<{ ai: boolean }>("/api/assistant");

export const draftReminder = (
  chargeId: number,
  opts: { tone: ReminderTone; lang?: AssistantLang; ai?: boolean },
) =>
  api<ReminderDraft>("/api/assistant/reminder", {
    body: {
      chargeId,
      tone: opts.tone,
      lang: lang(opts.lang),
      ai: opts.ai ?? true,
    },
  });

export const summarizeRequest = (
  requestId: number,
  opts: { lang?: AssistantLang; ai?: boolean } = {},
) =>
  api<RequestSummaryReply>(`/api/assistant/request/${requestId}`, {
    body: { lang: lang(opts.lang), ai: opts.ai ?? true },
  });

export const askReports = (
  question: string,
  opts: { lang?: AssistantLang; propertyId?: number; ai?: boolean } = {},
) =>
  api<ReportAnswerReply>("/api/assistant/ask", {
    body: {
      question,
      lang: lang(opts.lang),
      propertyId: opts.propertyId,
      ai: opts.ai ?? true,
    },
  });
