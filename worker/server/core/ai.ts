import { env } from "./bindings.ts";
import { toBase64 } from "./storage.ts";
import { completedFields } from "../../../shared/smart/partialJson.ts";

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
 * Thinking: Gemini 2.5 Flash "thinks" before answering unless told not to, which adds seconds and spends the small
 * `max_tokens` budget before the JSON is written. On the AI Gateway every call asks for no reasoning
 * (`reasoning: { enabled: false }`). AI_REASONING=on leaves the model's default; with AI_BASE_URL set the field is only
 * sent when AI_REASONING=off, since other endpoints may not know it. A 400 reply to a call that carried it is retried
 * once without it.
 *
 * Streaming: a scanner that passes `onText` gets the reply as it is written (`stream: true`, server-sent events), so
 * the routes can send finished fields to the phone before the whole reply is in (core/stream.ts).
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
  const key =
    env("AI_API_KEY") ?? env("AI_GATEWAY_API_KEY") ?? env("VERCEL_OIDC_TOKEN");
  if (!key) return null;
  const base = (
    env("AI_BASE_URL") ?? "https://ai-gateway.vercel.sh/v1"
  ).replace(/\/+$/, "");
  return { url: `${base}/chat/completions`, key };
}

/** True when an AI endpoint is configured (and AI isn't switched off with AI=off). */
export function aiConfigured(): boolean {
  return !!endpoint() && env("AI") !== "off";
}

/** True when calls ask the model not to think first (see "Thinking" above). */
export function reasoningOff(): boolean {
  const v = env("AI_REASONING")?.toLowerCase();
  if (v === "off") return true;
  if (v === "on") return false;
  return !env("AI_BASE_URL");
}

/** Text of a message `content` (a string, or an array of parts). */
function contentText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((p) =>
        typeof p === "string" ? p : ((p as { text?: string })?.text ?? ""),
      )
      .join("");
  return null;
}

/** Reads a server-sent-events completion, calling `onText` with the reply so far after each piece. */
async function readStream(
  res: Response,
  onText: (soFar: string) => void,
): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let text = "";
  const line = (l: string) => {
    if (!l.startsWith("data:")) return;
    const data = l.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let chunk: { choices?: { delta?: { content?: unknown } }[] };
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    const piece = contentText(chunk.choices?.[0]?.delta?.content);
    if (!piece) return;
    text += piece;
    onText(text);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      line(buf.slice(0, nl).replace(/\r$/, ""));
      buf = buf.slice(nl + 1);
    }
  }
  if (buf) line(buf);
  return text;
}

async function chat(
  body: Record<string, unknown>,
  onText?: (soFar: string) => void,
): Promise<string | null> {
  const ep = endpoint();
  if (!ep)
    throw new Error("AI isn't configured (AI_GATEWAY_API_KEY or AI_API_KEY)");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS());
  const send = (b: Record<string, unknown>) =>
    fetch(ep.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ep.key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(b),
      signal: ctrl.signal,
    });
  try {
    const full = {
      ...body,
      ...(onText ? { stream: true } : {}),
      ...(reasoningOff() ? { reasoning: { enabled: false } } : {}),
    };
    let res = await send(full);
    // A model or endpoint that can't switch reasoning off: once more with the model's default.
    if (res.status === 400 && "reasoning" in full) {
      const { reasoning: _r, ...rest } = full;
      await res.body?.cancel().catch(() => {});
      res = await send(rest);
    }
    if (!res.ok)
      throw new Error(
        `AI request failed: ${res.status} ${(await res.text()).slice(0, 200)}`,
      );
    if (onText && (res.headers.get("content-type") ?? "").includes("event-stream"))
      return await readStream(res, onText);
    const data = (await res.json()) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const text = contentText(data.choices?.[0]?.message?.content);
    if (text && onText) onText(text);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turns the reply-so-far into checked partial results for a scanner: the finished fields of the JSON (`completedFields`)
 * go through the scanner's own `clean`, and only the `keys` the model has already written are passed to `emit`, each
 * time one of them changes.
 */
export function partialReader<T extends object>(
  emit: (partial: Partial<T>) => void,
  clean: (raw: Record<string, unknown>) => T,
  keys: (keyof T & string)[],
): (soFar: string) => void {
  let last = "{}";
  return (soFar) => {
    const raw = completedFields(soFar);
    const present = keys.filter((k) => k in raw);
    if (!present.length) return;
    const cleaned = clean(raw);
    const out: Partial<T> = {};
    for (const k of present) out[k] = cleaned[k];
    const json = JSON.stringify(out);
    if (json === last) return;
    last = json;
    emit(out);
  };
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
  /** Streams the reply: called with the text so far after each piece (see `partialReader`). */
  onText?: (soFar: string) => void;
}

/** Runs a vision model on one picture and returns its reply (a parsed object when it is JSON, otherwise text). */
export async function runVision({
  model,
  prompt,
  bytes,
  mimeType,
  schema,
  maxTokens,
  onText,
}: VisionCall): Promise<unknown> {
  const text = await chat(
    {
    model,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          {
            type: "image_url",
            image_url: {
              url: `data:${mimeType};base64,${toBase64(new Uint8Array(bytes))}`,
            },
          },
        ],
      },
    ],
    max_tokens: maxTokens,
    temperature: 0,
    response_format: {
      type: "json_schema",
      json_schema: { name: "reply", schema },
    },
    },
    onText,
  );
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
export async function runText({
  system,
  prompt,
  maxTokens,
  temperature = 0,
}: TextCall): Promise<string | null> {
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
