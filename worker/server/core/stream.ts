import type { Context } from "hono";
import type { Env } from "./auth.ts";

/*
 * Streamed replies for the AI scanners (`POST /api/payments/scan`, `/api/meters/scan`, `/api/expenses/scan`).
 *
 * With `?stream=1` the reply is newline-delimited JSON (`application/x-ndjson`), one object per line:
 *
 *   {"partial": {"amount": 12000}}       fields the AI has finished writing, as they arrive (any number of lines)
 *   {"done": {...}}                      the whole reply: exactly the body the plain JSON response would have had
 *   {"error": "…", "status": 404}        instead of `done`, when something fails after the stream has started
 *
 * so the phone can fill the form in while the model is still writing (src/lib/api.ts `apiStream`). Without the flag
 * the same route answers with one JSON body, as before. Checks that can fail early (sign-in, upload size, rate limits)
 * still answer with an ordinary error status before any streaming starts.
 */

/** Called with the checked fields finished so far (see `partialReader` in core/ai.ts). */
export type Emit = (partial: object) => void;
export interface Outcome {
  body: unknown;
  /** HTTP status of the plain reply (200 when left out). */
  status?: number;
}

export const wantsStream = (c: Context<Env>) => c.req.query("stream") === "1";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=UTF-8" },
  });
}

/**
 * Runs a scan and answers with its outcome: one JSON body, or (when the phone asked for `?stream=1`) a stream of the
 * partial fields `run` emits, followed by the outcome. `emit` is undefined when nothing streams, so scanners can skip
 * the work of reading partial replies.
 */
export async function scanReply(
  c: Context<Env>,
  run: (emit: Emit | undefined) => Promise<Outcome>,
): Promise<Response> {
  if (!wantsStream(c)) {
    const out = await run(undefined);
    return json(out.body, out.status);
  }
  const enc = new TextEncoder();
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const line = (o: unknown) => {
        if (closed) return;
        try {
          ctrl.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
        } catch {
          closed = true; // the phone went away; the scan still finishes and saves the photo
        }
      };
      run((partial) => line({ partial }))
        .then((out) => {
          const status = out.status ?? 200;
          if (status >= 400) {
            const err = (out.body as { error?: unknown } | null)?.error;
            line({
              error: typeof err === "string" ? err : "Something went wrong.",
              status,
            });
          } else line({ done: out.body });
        })
        .catch((e) => {
          console.error("streamed scan failed", e);
          line({ error: "Something went wrong.", status: 500 });
        })
        .finally(() => {
          if (closed) return;
          closed = true;
          try {
            ctrl.close();
          } catch {
            /* already closed */
          }
        });
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson; charset=UTF-8",
      "cache-control": "no-store",
      // Proxies must pass each line on as it is written, not hold the reply back until the end.
      "x-accel-buffering": "no",
    },
  });
}
