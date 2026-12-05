/**
 * Reads the finished fields of a JSON object that is still being written, e.g. a model reply arriving token by token:
 *
 *   completedFields('{"reading": 1234.5, "confidence": 0.9')  →  { reading: 1234.5 }
 *
 * A field counts once the comma or closing brace after its value has arrived, so a number is never cut short
 * ("12" of "12345") and a string is never half a word. Only top-level fields are returned; a nested object or array
 * is returned whole once it is finished. Anything before the first `{` (a ```json fence, a sentence) is skipped.
 * Dependency-free: used by the server (worker/server/core/ai.ts) and unit-tested directly.
 */
export function completedFields(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const start = text.indexOf("{");
  if (start < 0) return out;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let from = start + 1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        take(text.slice(from, i), out);
        break;
      }
    } else if (ch === "," && depth === 1) {
      take(text.slice(from, i), out);
      from = i + 1;
    }
  }
  return out;
}

/** Adds one `"key": value` pair to `out` when it parses. */
function take(pair: string, out: Record<string, unknown>) {
  if (!pair.trim()) return;
  try {
    const one = JSON.parse(`{${pair}}`) as Record<string, unknown>;
    for (const k of Object.keys(one)) out[k] = one[k];
  } catch {
    /* not a complete pair */
  }
}
