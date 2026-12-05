/*
 * Smart insights for owner Home. The rules live in shared/smart/insights.ts, so the phone (offline, from the cached
 * ledger) and the server (GET /api/insights, the daily cycle's push alerts) always agree. This module pins the row
 * type to the app's `LedgerRow` and adds the per-device "hide this card" list.
 */
import type { LedgerRow } from "../types";
import {
  buildInsights as build,
  type Insight as SharedInsight,
} from "../../../shared/smart/insights.ts";

export {
  daysBetween,
  daysLate,
  ordinal,
  prevMonth,
  tenantHistory,
  type History,
  type InsightKind,
  type Vars,
} from "../../../shared/smart/insights.ts";

export type Insight = SharedInsight<LedgerRow>;

export function buildInsights(
  rows: LedgerRow[],
  month: string,
  today: string,
  limit = 4,
): Insight[] {
  return build(rows, month, today, limit);
}

/* Hidden cards, per device. */
const HIDDEN_KEY = "pos.insights.hidden";
export function hiddenInsights(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]");
    return new Set(
      Array.isArray(v) ? v.filter((x) => typeof x === "string") : [],
    );
  } catch {
    return new Set();
  }
}
export function hideInsight(id: string) {
  try {
    const list = [...hiddenInsights(), id].slice(-60);
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(list));
  } catch {
    /* storage blocked: hidden for this visit only */
  }
}
