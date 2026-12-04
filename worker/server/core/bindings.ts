/**
 * Settings. On Vercel every setting is an environment variable (Project Settings → Environment Variables); locally
 * they come from `.env` (scripts/dev-api.mjs loads it). Tests and tools can layer overrides on top with
 * `setBindings({...})`. Read settings with `env("NAME")`, never `process.env` directly.
 */
export interface Bindings {
  [name: string]: unknown;
}

let overrides: Bindings = {};

/** Replaces the overrides (tests). Values here win over the environment. */
export function setBindings(values: Bindings) {
  overrides = { ...values };
}

export function bindings(): Bindings {
  return overrides;
}

function raw(name: string): unknown {
  if (name in overrides) return overrides[name];
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
}

/** True once a setting of that name has a value. */
export function hasBinding(name: string): boolean {
  const v = raw(name);
  return v != null && (typeof v !== "string" || v.trim() !== "");
}

/** Reads a plain-text setting (environment variable or override). Blank counts as unset. */
export function env(name: string): string | undefined {
  const v = raw(name);
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}
