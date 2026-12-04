import { env } from "./bindings.ts";
import { toBase64 } from "./storage.ts";

/*
 * AI for the photo readers (meters, bills, payment screenshots) and the assistant, through any OpenAI-compatible
 * chat-completions endpoint. The default is the Vercel AI Gateway (https://ai-gateway.vercel.sh/v1): on Vercel it
 * authenticates with the deployment's OIDC token (VERCEL_OIDC_TOKEN, there automatically) or AI_GATEWAY_API_KEY.
 * AI_BASE_URL and AI_API_KEY point it anywhere else (OpenAI, OpenRouter, a local server). Without any key the photo
 * readers are hidden and people type the numbers; the assistant uses its deterministic answers.
 *
 * Speed: one model for every scanner, a short prompt, `temperature: 0`, a small `max_tokens` (the JSON replies are
 * tiny) and pictures already shrunk on the phone (src/lib/photo.ts `compressForScan`). A reply that takes longer than
 * AI_TIMEOUT_MS is dropped, so people fill the details in themselves instead of watching a spinner.
 *
 * AI_MODEL (or PROOF_AI_MODEL / METER_AI_MODEL / BILL_AI_MODEL) overrides the vision model, ASSISTANT_AI_MODEL the
 * text model.
 */

export const DEFAULT_VISION_MODEL = "google/gemini-2.5-flash";
/** One text model for the assistant: writes Hindi and English well. */
export const DEFAULT_TEXT_MODEL = DEFAULT_VISION_MODEL;

const TIMEOUT_MS = () => {
  const n = Number(env("AI_TIMEOUT_MS"));
  return Number.isFinite(n) && n >= 2_000 ? n : 15_000;
};

function endpoint(): { url: string; key: string } | null {
  const key = env("AI_API_KEY") ?? env("AI_GATEWAY_API_KEY") ?? env("VERCEL_OIDC_TOKEN");
  if (!key) return null;
  const base = (env("AI_BASE_URL") ?? "https://ai-gateway.vercel.sh/v1").replace(/\/+$/, "");
  return { url: `${base}/chat/completions`, key };
}

/** True when an AI endpoint is configured (and AI isn't switched off with AI=off). */
export function aiConfigured(): boolean {
  return !!endpoint() && env("AI") !== "off";
}

async function chat(body: Record<string, unknown>): Promise<string | null> {
  const ep = endpoint();
  if (!ep) throw new Error("AI isn't configured (AI_GATEWAY_API_KEY or AI_API_KEY)");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS());
  try {
    const res = await fetch(ep.url, {
      method: "POST",
      headers: { authorization: `Bearer ${ep.key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`AI request failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content))
      return content.map((p) => (typeof p === "string" ? p : ((p as { text?: string })?.text ?? ""))).join("");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Pulls a JSON object out of a reply (models sometimes wrap it in ```json fences or a sentence). */
function parseJson(text: string | null): unknown {
  if (!text) return null;
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    const m = t.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fall through to the text */
      }
    }
    return t;
  }
}

export interface VisionCall {
  model: string;
  prompt: string;
  bytes: ArrayBuffer;
  mimeType: string;
  /** JSON schema of the reply (structured output). */
  schema: Record<string, unknown>;
  maxTokens: number;
}

/** Runs a vision model on one picture and returns its reply (a parsed object when it is JSON, otherwise text). */
export async function runVision({ model, prompt, bytes, mimeType, schema, maxTokens }: VisionCall): Promise<unknown> {
  const text = await chat({
    model,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:${mimeType};base64,${toBase64(new Uint8Array(bytes))}` } },
        ],
      },
    ],
    max_tokens: maxTokens,
    temperature: 0,
    response_format: { type: "json_schema", json_schema: { name: "reply", schema } },
  });
  return parseJson(text);
}

/* ---- Text (the assistant: worker/server/domain/assistant.ts) ---- */

/** True when the assistant may call the model: AI is configured and ASSISTANT_AI isn't "off". */
export function assistantAiEnabled(): boolean {
  return aiConfigured() && env("ASSISTANT_AI") !== "off";
}

export interface TextCall {
  system: string;
  prompt: string;
  maxTokens: number;
  /** A little variety for drafts; 0 for answers that must stick to the facts. */
  temperature?: number;
}

/**
 * Runs the text model and returns its reply as plain text, or null when AI is off, too slow or fails. Callers always
 * have a deterministic answer ready, so null simply means "use that".
 */
export async function runText({ system, prompt, maxTokens, temperature = 0 }: TextCall): Promise<string | null> {
  if (!assistantAiEnabled()) return null;
  try {
    const text = await chat({
      model: env("ASSISTANT_AI_MODEL") ?? DEFAULT_TEXT_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      max_tokens: maxTokens,
      temperature,
    });
    return text && text.trim() ? text.trim() : null;
  } catch (e) {
    console.error("assistant: AI call failed", e);
    return null;
  }
}
