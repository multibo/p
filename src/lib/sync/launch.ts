/*
 * Launch cache: what the last session leaves behind so the next launch can paint at once and refresh in the
 * background (stale-while-revalidate), instead of showing the logo while the network answers.
 *
 * Only the signed-in person's own screens are kept, tagged with their user id, and signing out wipes everything.
 * This file has no imports on purpose: the tests run it directly.
 *
 * The copy is kept as long as a sign-in lasts (30 days, renewed whenever the app is used: SESSION_DAYS in
 * worker/server/core/auth.ts). After a few days away the person is usually still signed in, so the app opens
 * straight into their last screens and refreshes them; screens painted from an old copy say so while fresh numbers
 * load (OLD_AFTER_MS). If the sign-in has ended or belongs to someone else, /api/me says so and auth.tsx goes back
 * to the sign-in screen, as before.
 */

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage that never throws (private mode, blocked storage, a full quota). */
export const browserStore: Store = {
  getItem(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage blocked or full: the next launch simply loads from the network */
    }
  },
  removeItem(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* nothing to clear */
    }
  },
};

const ME_KEY = "pos.launch.me.v1";
const DATA_KEY = "pos.launch.data.v1";
const PERSIST_KEY = "pos.launch.persist.v1";
/**
 * A remembered session older than this is ignored: the sign-in itself has run out by then (sessions last 30 days
 * from the last use), so there is nothing to open into.
 */
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Screens painted from a copy older than this show that they are refreshing, so nobody acts on old numbers. */
export const OLD_AFTER_MS = 60 * 60 * 1000;
/** How long to wait before asking again for persistent storage after the browser said no (see keepStorage). */
export const PERSIST_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
/** localStorage is synchronous, so a snapshot bigger than this is skipped rather than slowing launch down. */
export const MAX_CHARS = 400_000;

/** GET endpoints worth painting from the last session: each role's first screens and what their tab badges need. */
export const SNAPSHOT_KEYS: ReadonlySet<string> = new Set([
  "/api/dashboard",
  "/api/ledger",
  "/api/tenants",
  "/api/requests",
  "/api/workspace",
  "/api/tenant/home",
  "/api/reminders",
  // The meter and expense screens, so staff can open them and save entries to the offline outbox with no signal.
  "/api/meters",
  "/api/expenses",
]);

/** Remembered only when they fit: a snapshot that would be too big drops these before giving up on the rest. */
const OPTIONAL_SNAPSHOT_KEYS: ReadonlySet<string> = new Set([
  "/api/meters",
  "/api/expenses",
]);

interface Stamped<T> {
  at: number;
  uid: string;
  value: T;
}

function read<T>(store: Store, key: string, now: number): Stamped<T> | null {
  const raw = store.getItem(key);
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw) as Partial<Stamped<T>> | null;
    if (
      !rec ||
      typeof rec.at !== "number" ||
      typeof rec.uid !== "string" ||
      rec.value == null
    )
      return null;
    if (now - rec.at > MAX_AGE_MS) return null;
    return rec as Stamped<T>;
  } catch {
    return null;
  }
}

/** The account details remembered from the last successful sign-in, or null when there are none worth trusting. */
export function readMe<T extends { user: { id: string } }>(
  store: Store,
  now = Date.now(),
): T | null {
  const rec = read<T>(store, ME_KEY, now);
  if (!rec || rec.value.user?.id !== rec.uid) return null;
  return rec.value;
}

export function writeMe<T extends { user: { id: string } }>(
  store: Store,
  me: T,
  now = Date.now(),
) {
  store.setItem(
    ME_KEY,
    JSON.stringify({ at: now, uid: me.user.id, value: me }),
  );
}

/** What a launch can paint from: each remembered reply and when it was fetched from the server. */
export interface Snapshot {
  data: Record<string, unknown>;
  /** When each reply in `data` was fetched (not when the snapshot was last written). */
  times: Record<string, number>;
}

/**
 * Remembered API replies for this person, limited to the known endpoints and to replies younger than MAX_AGE_MS.
 * Null for anyone else, or when nothing worth painting is left.
 */
export function readSnapshot(
  store: Store,
  uid: string,
  now = Date.now(),
): Snapshot | null {
  const rec = read<Record<string, unknown>>(store, DATA_KEY, now);
  if (!rec || rec.uid !== uid || typeof rec.value !== "object") return null;
  const stored = (rec as { times?: unknown }).times;
  const times =
    stored && typeof stored === "object"
      ? (stored as Record<string, unknown>)
      : {};
  const out: Snapshot = { data: {}, times: {} };
  for (const key of SNAPSHOT_KEYS) {
    if (rec.value[key] === undefined) continue;
    // A record written before per-reply times existed counts every reply as fetched when it was saved.
    const t = typeof times[key] === "number" ? (times[key] as number) : rec.at;
    if (now - t > MAX_AGE_MS) continue;
    out.data[key] = rec.value[key];
    out.times[key] = Math.min(t, now);
  }
  return Object.keys(out.data).length ? out : null;
}

/** Remembered API replies for this person, limited to the known endpoints. Empty for anyone else. */
export function readData(
  store: Store,
  uid: string,
  now = Date.now(),
): Record<string, unknown> {
  return readSnapshot(store, uid, now)?.data ?? {};
}

/** True when a reply fetched at `at` is old enough that the screen showing it should say it is refreshing. */
export function isOld(at: number, now = Date.now()): boolean {
  return now - at > OLD_AFTER_MS;
}

/**
 * Saves the known endpoints from `data`. `times` says when each reply was fetched (default: now), so a reply that
 * was restored and never refreshed keeps its real age. Returns false (and forgets the old snapshot) when it would
 * be too big.
 */
export function writeData(
  store: Store,
  uid: string,
  data: Record<string, unknown>,
  now = Date.now(),
  times: Record<string, number> = {},
): boolean {
  const value: Record<string, unknown> = {};
  const at: Record<string, number> = {};
  for (const key of SNAPSHOT_KEYS) {
    if (data[key] === undefined) continue;
    value[key] = data[key];
    at[key] = times[key] ?? now;
  }
  let json = JSON.stringify({ at: now, uid, value, times: at });
  if (json.length > MAX_CHARS) {
    for (const key of OPTIONAL_SNAPSHOT_KEYS) {
      delete value[key];
      delete at[key];
    }
    json = JSON.stringify({ at: now, uid, value, times: at });
  }
  if (json.length > MAX_CHARS) {
    store.removeItem(DATA_KEY);
    return false;
  }
  store.setItem(DATA_KEY, json);
  return true;
}

/** Forgets everything (sign-out, a different person, an expired session). */
export function clearLaunch(store: Store) {
  store.removeItem(ME_KEY);
  store.removeItem(DATA_KEY);
}

/** The parts of the browser's StorageManager that keepStorage uses (navigator.storage). */
export interface PersistApi {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
}

/**
 * Asks the browser to keep this app's storage (the offline files, the remembered session and the offline outbox)
 * instead of clearing it when the phone runs low on space or the app goes unused for a while. Chrome and Safari
 * decide by themselves without asking (installed apps are usually granted); Firefox can show a prompt, so outside
 * the installed app a refusal is respected for PERSIST_RETRY_MS. Resolves true when storage is persistent.
 */
export async function keepStorage(
  storage: PersistApi | undefined,
  store: Store,
  installed: boolean,
  now = Date.now(),
): Promise<boolean> {
  if (!storage?.persist) return false;
  try {
    if (await storage.persisted?.()) return true;
    const last = Number(store.getItem(PERSIST_KEY));
    if (!installed && last && now - last < PERSIST_RETRY_MS) return false;
    store.setItem(PERSIST_KEY, String(now));
    return (await storage.persist()) === true;
  } catch {
    return false;
  }
}

/**
 * True when this page load carries an auth link (a password reset, or an older email link). Those must take the
 * normal path, so a remembered session never shows through while the link is handled.
 */
export function hasAuthParams(hash: string, search: string): boolean {
  return /[#?&](reset|access_token|refresh_token|code|error|error_description|type)=/.test(
    `${hash}${search}`,
  );
}
