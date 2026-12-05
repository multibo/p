import type { Hono } from "hono";
import { actorOf, roles, type Env } from "./core/auth.ts";
import { body } from "./core/http.ts";
import { cleanInt, cleanStr } from "./core/util.ts";
import { rateLimit } from "./core/rateLimit.ts";
import { workspaceInsights } from "./domain/insights.ts";
import {
  assistantStatus,
  cleanLang,
  cleanTone,
  reminderDraft,
  reportAnswer,
} from "./domain/assistant.ts";

/*
 * Smart insights and the pOS assistant (AI Gateway, core/ai.ts). The request summary route lives next to the other request routes
 * in routes.ts, because it needs the same access check.
 *
 *   GET  /api/insights               owner   cached insight cards (?fresh=1 recomputes)
 *   GET  /api/assistant              owner, staff   { ai } — whether AI is on
 *   POST /api/assistant/reminder     owner   { chargeId, lang, tone, ai? } → { text, source, template, phone }
 *   POST /api/assistant/ask          owner   { question, lang, ai?, propertyId? } → { answer, source, topic, period, link }
 *
 * Every assistant answer has a template fallback, so these never fail because the model is off or slow.
 */

/** Assistant requests per person per minute (each may call the model once). */
const PER_MINUTE = 20;

export async function assistantThrottle(userId: string): Promise<boolean> {
  try {
    return await rateLimit(`assistant-req:${userId}`, PER_MINUTE, 60_000);
  } catch {
    return true;
  }
}
export const SLOW_DOWN =
  "Too many assistant requests. Wait a minute and try again.";

export function registerSmartRoutes(api: Hono<Env>) {
  api.get("/insights", roles("owner"), async (c) => {
    const a = actorOf(c);
    const fresh = c.req.query("fresh") === "1";
    return c.json(await workspaceInsights(a.ownerId, { fresh }), 200, {
      "cache-control": "private, no-store",
    });
  });

  api.get("/assistant", roles("owner", "staff"), (c) =>
    c.json(assistantStatus()),
  );

  api.post("/assistant/reminder", roles("owner"), async (c) => {
    const a = actorOf(c);
    const b = await body(c);
    const chargeId = cleanInt(b.chargeId, 1, Number.MAX_SAFE_INTEGER);
    if (chargeId === null)
      return c.json({ error: "Choose a rent charge." }, 400);
    if (!(await assistantThrottle(a.id)))
      return c.json({ error: SLOW_DOWN }, 429);
    const r = await reminderDraft(a.ownerId, chargeId, {
      lang: cleanLang(b.lang),
      tone: cleanTone(b.tone),
      ai: b.ai !== false,
    });
    if (!r) return c.json({ error: "Charge not found." }, 404);
    return c.json(r);
  });

  api.post("/assistant/ask", roles("owner"), async (c) => {
    const a = actorOf(c);
    const b = await body(c);
    const question = cleanStr(b.question, 300);
    if (question.length < 3)
      return c.json(
        { error: "Type a question about your rent, expenses or tax." },
        400,
      );
    if (!(await assistantThrottle(a.id)))
      return c.json({ error: SLOW_DOWN }, 429);
    const propertyId =
      cleanInt(b.propertyId, 1, Number.MAX_SAFE_INTEGER) ?? undefined;
    return c.json(
      await reportAnswer(a.ownerId, question, {
        lang: cleanLang(b.lang),
        ai: b.ai !== false,
        propertyId,
      }),
    );
  });
}
