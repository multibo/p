import { useEffect, useSyncExternalStore, useCallback } from "react";
import { apiUrl } from "./session";
import {
  browserStore,
  clearLaunch,
  isOld,
  readSnapshot,
  SNAPSHOT_KEYS,
  writeData,
} from "./sync/launch";
import type { DocumentModel } from "../../shared/pdf/models";

export class ApiError extends Error {
  /** Machine-readable reason some endpoints add (e.g. "unusual" for a meter reading that needs confirming). */
  code?: string;
  constructor(
    message: string,
    public status: number,
    code?: string,
  ) {
    super(message);
    this.code = code;
  }
}

type Opts = { method?: string; body?: unknown; form?: FormData };

async function raw(path: string, opts: Opts): Promise<Response> {
  const headers: Record<string, string> = { "x-pos-client": "1" };
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const method = opts.method ?? (body ? "POST" : "GET");
  const signal =
    method === "GET" &&
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(15_000)
      : undefined;
  return fetch(apiUrl(path), {
    method,
    headers,
    body,
    credentials: "same-origin",
    signal,
  });
}

/** Signed photo links come back as API paths (`/api/photos/...`); `apiUrl` makes them loadable from the app. */
function absolutePhotoUrls(v: unknown): unknown {
  if (typeof v === "string")
    return v.startsWith("/api/photos/") ? apiUrl(v) : v;
  if (Array.isArray(v)) return v.map(absolutePhotoUrls);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) o[k] = absolutePhotoUrls(o[k]);
  }
  return v;
}

/** Told about every successful change this device makes (src/lib/sync/liveSync.ts uses it to skip its own echo). */
let writeHook: (() => void) | null = null;
export function onApiWrite(fn: (() => void) | null) {
  writeHook = fn;
}

const unreachable = () =>
  new ApiError(
    navigator.onLine
      ? "Couldn't reach pOS. Check your connection."
      : "You're offline.",
    0,
  );
const methodOf = (opts: Opts) =>
  opts.method ?? (opts.body !== undefined || opts.form ? "POST" : "GET");

/** Calls the pOS API. The session cookie goes along automatically (same origin). */
export async function api<T = unknown>(
  path: string,
  opts: Opts = {},
): Promise<T> {
  let res: Response;
  try {
    res = await raw(path, opts);
  } catch {
    throw unreachable();
  }
  return reply<T>(res, methodOf(opts));
}

/** Reads an ordinary (one JSON body) API reply, throwing ApiError for an error status. */
async function reply<T>(res: Response, method: string): Promise<T> {
  const rawText = await res.text().catch(() => "");
  let parsed: unknown = {};
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (res.ok)
        throw new ApiError("Couldn't reach pOS. Check your connection.", 502);
    }
  } else if (res.ok && res.status !== 204 && method === "GET") {
    throw new ApiError("Couldn't reach pOS. Check your connection.", 502);
  }
  const data = absolutePhotoUrls(parsed);
  if (!res.ok) {
    const d = data as { error?: string; code?: string };
    throw new ApiError(d.error ?? "Something went wrong.", res.status, d.code);
  }
  if (method !== "GET") writeHook?.();
  return data as T;
}

/**
 * Like `api`, for the AI scanners' streamed replies (worker/server/core/stream.ts): `onPartial` gets the fields the AI
 * has finished as they arrive, and the promise resolves with the whole reply. A plain JSON answer (AI switched off,
 * over the daily limit, a browser without TextDecoderStream) works too: `onPartial` is simply never called.
 */
export async function apiStream<T = unknown>(
  path: string,
  opts: Opts,
  onPartial: (partial: Record<string, unknown>) => void,
): Promise<T> {
  if (typeof TextDecoderStream === "undefined") return api<T>(path, opts);
  const method = methodOf(opts);
  let res: Response;
  try {
    res = await raw(`${path}${path.includes("?") ? "&" : "?"}stream=1`, opts);
  } catch {
    throw unreachable();
  }
  if (
    !res.ok ||
    !res.body ||
    !(res.headers.get("content-type") ?? "").includes("ndjson")
  )
    return reply<T>(res, method);
  let end: { done?: unknown; error?: unknown; status?: unknown } | null = null;
  const line = (l: string) => {
    if (!l.trim()) return;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(l) as Record<string, unknown>;
    } catch {
      return;
    }
    if (o.partial && typeof o.partial === "object") {
      try {
        onPartial(absolutePhotoUrls(o.partial) as Record<string, unknown>);
      } catch (e) {
        console.error(e); // a screen's preview must never break the scan itself
      }
    } else if ("done" in o || "error" in o) end = o;
  };
  try {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += value;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        line(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    line(buf);
  } catch {
    throw unreachable();
  }
  const out = end as { done?: unknown; error?: unknown; status?: unknown } | null;
  if (!out) throw unreachable();
  if ("error" in out && !("done" in out))
    throw new ApiError(
      typeof out.error === "string" ? out.error : "Something went wrong.",
      typeof out.status === "number" ? out.status : 500,
    );
  if (method !== "GET") writeHook?.();
  return absolutePhotoUrls(out.done) as T;
}

/* ---- A tiny stale-while-revalidate cache (keeps the bundle small vs. a query library) ---- */

interface Entry {
  data?: unknown;
  error?: ApiError;
  at: number;
  inflight?: Promise<void>;
  dirty?: boolean;
  /** When `data` was fetched from the server (for a reply restored from the last session, when that was). */
  fetchedAt?: number;
  /** `data` came from the last session's snapshot and hasn't been refreshed yet. */
  restored?: boolean;
}
const cache = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const STALE_MS = 20_000;
/** Bumped by clearCache(): replies that were still in flight for the previous person are dropped. */
let epoch = 0;

function emit(key: string) {
  listeners.get(key)?.forEach((l) => l());
}

/* Who wants to know whether old remembered numbers are on screen (useOldSnapshot). */
const freshListeners = new Set<() => void>();
function emitFresh() {
  freshListeners.forEach((l) => l());
}
function load(key: string) {
  const e = cache.get(key) ?? { at: 0 };
  if (e.inflight) return e.inflight;
  const mine = epoch;
  e.dirty = false;
  e.inflight = api(key)
    .then((d) => {
      if (mine === epoch) {
        e.data = d;
        e.error = undefined;
        e.at = Date.now();
        e.fetchedAt = e.at;
        e.restored = undefined;
      }
    })
    .catch((err: ApiError) => {
      if (mine === epoch) {
        e.error = err;
        e.at = Date.now();
      }
    })
    .finally(() => {
      e.inflight = undefined;
      if (mine !== epoch) return; // signed out meanwhile: don't put the old person's data back in the cache
      // Something changed while this request was running, so its answer may already be out of date.
      const stale = !!e.dirty;
      if (stale) e.at = 0;
      cache.set(key, { ...e, dirty: false });
      emit(key);
      emitFresh();
      if (SNAPSHOT_KEYS.has(key)) scheduleSnapshot();
      if (stale && listeners.get(key)?.size) void load(key);
    });
  cache.set(key, e);
  if (e.restored) emitFresh();
  return e.inflight;
}

export function useApi<T>(key: string | null) {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (!key) return () => {};
      let set = listeners.get(key);
      if (!set) listeners.set(key, (set = new Set()));
      set.add(cb);
      // What is on screen changed, so maybe whether old remembered numbers are showing.
      if (cache.get(key)?.restored) queueMicrotask(emitFresh);
      return () => {
        set!.delete(cb);
        if (cache.get(key)?.restored) queueMicrotask(emitFresh);
      };
    },
    [key],
  );
  const entry = useSyncExternalStore(subscribe, () =>
    key ? cache.get(key) : undefined,
  );
  useEffect(() => {
    if (!key) return;
    const e = cache.get(key);
    if (!e || Date.now() - e.at > STALE_MS) load(key);
  }, [key]);
  const reload = useCallback(
    () => (key ? load(key) : Promise.resolve()),
    [key],
  );
  return {
    data: entry?.data as T | undefined,
    error: entry?.data === undefined ? entry?.error : undefined,
    loading: !!key && entry?.data === undefined && !entry?.error,
    reload,
  };
}

/** Marks cached entries stale and refetches the ones on screen. */
export function invalidate(...prefixes: string[]) {
  for (const key of cache.keys()) {
    if (prefixes.some((p) => key.startsWith(p))) {
      const e = cache.get(key)!;
      e.at = 0;
      if (e.inflight)
        e.dirty = true; // the request already running started before this change
      else if (listeners.get(key)?.size) load(key);
    }
  }
}
/** Marks everything stale and refetches what is on screen (live sync: something changed elsewhere). */
export function invalidateAll() {
  invalidate("/");
}
/**
 * Pull-to-refresh (lib/ui/pull.ts): marks everything stale, refetches what is on screen and resolves once those
 * answers are in, so the spinner stays exactly as long as the refresh takes.
 */
export function refreshOnScreen(): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const [key, e] of cache) {
    e.at = 0;
    if (!listeners.get(key)?.size) continue;
    if (e.inflight) {
      e.dirty = true;
      pending.push(e.inflight);
    } else pending.push(load(key) ?? Promise.resolve());
  }
  return Promise.all(pending).then(() => undefined);
}
export function clearCache() {
  cache.clear();
  epoch++;
  // Forget what was remembered for launch too: it belongs to the person who just left.
  snapUser = null;
  clearTimeout(snapTimer);
  snapTimer = undefined;
  clearLaunch(browserStore);
  emitFresh();
}
export function prefetch(key: string) {
  const e = cache.get(key);
  if (!e || Date.now() - e.at > STALE_MS) load(key);
}

/* ---- Last-session snapshot (see launch.ts): first screens paint from it while fresh data loads ---- */

let snapUser: string | null = null;
let snapTimer: ReturnType<typeof setTimeout> | undefined;

function saveSnapshot() {
  snapTimer = undefined;
  if (!snapUser) return;
  const data: Record<string, unknown> = {};
  const times: Record<string, number> = {};
  for (const [key, e] of cache) {
    if (!SNAPSHOT_KEYS.has(key) || e.data === undefined) continue;
    data[key] = e.data;
    // A reply restored at launch and not refreshed since keeps its real age, so it can't pass for fresh next time.
    if (e.fetchedAt) times[key] = e.fetchedAt;
  }
  writeData(browserStore, snapUser, data, Date.now(), times);
}
function scheduleSnapshot() {
  if (snapUser && snapTimer === undefined)
    snapTimer = setTimeout(saveSnapshot, 500);
}
/** Writes any pending snapshot now; the phone can freeze or close the app without warning. */
function flushSnapshot() {
  if (snapTimer === undefined) return;
  clearTimeout(snapTimer);
  saveSnapshot();
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushSnapshot();
    else revalidateOnScreen(false);
  });
  addEventListener("pagehide", flushSnapshot);
  // Back from the back/forward cache, or back online: screens refresh by themselves instead of showing old data
  // (or an "offline" error) until the person pulls or navigates.
  addEventListener("pageshow", (e) => {
    if (e.persisted) revalidateOnScreen(false);
  });
  addEventListener("online", () => revalidateOnScreen(true));
}

/**
 * Refetches what is on screen. `all`: everything (the connection just came back, so errors are worth retrying);
 * otherwise only what went stale while the app was in the background. Requests already running are reused.
 */
function revalidateOnScreen(all: boolean) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  for (const [key, e] of cache) {
    if (!listeners.get(key)?.size) continue;
    if (all || Date.now() - e.at > STALE_MS) void load(key);
  }
}

/**
 * Fills the cache from the last session's snapshot for this person and starts remembering new replies. Restored
 * entries count as stale (`at: 0`), so every screen shows them instantly and still refetches.
 */
export function restoreSnapshot(uid: string) {
  snapUser = uid;
  const snap = readSnapshot(browserStore, uid);
  if (!snap) return;
  let added = false;
  for (const [key, data] of Object.entries(snap.data)) {
    if (cache.has(key)) continue;
    cache.set(key, { data, at: 0, fetchedAt: snap.times[key], restored: true });
    added = true;
  }
  if (added) emitFresh();
}

/**
 * The oldest fetch time among replies on screen that came from an old snapshot (launch.ts OLD_AFTER_MS) and haven't
 * been refreshed yet; 0 when everything on screen is current.
 */
function oldestOnScreen(): number {
  let oldest = 0;
  const now = Date.now();
  for (const [key, e] of cache) {
    if (
      !e.restored ||
      !e.fetchedAt ||
      !listeners.get(key)?.size ||
      !isOld(e.fetchedAt, now)
    )
      continue;
    if (!oldest || e.fetchedAt < oldest) oldest = e.fetchedAt;
  }
  return oldest;
}
/** True when every old reply on screen has stopped trying for now (offline, or the server answered with an error). */
function oldRefreshFailed(): boolean {
  let any = false;
  const now = Date.now();
  for (const [key, e] of cache) {
    if (
      !e.restored ||
      !e.fetchedAt ||
      !listeners.get(key)?.size ||
      !isOld(e.fetchedAt, now)
    )
      continue;
    if (e.inflight || !e.error) return false;
    any = true;
  }
  return any;
}
const subscribeFresh = (cb: () => void) => {
  freshListeners.add(cb);
  return () => {
    freshListeners.delete(cb);
  };
};

/**
 * Whether screens are showing old numbers from the last session (after a few days away, say) while fresh ones load:
 * `since` is when the oldest of them was fetched, `failed` that the refresh couldn't get through for now. Null once
 * everything on screen is current.
 */
export function useOldSnapshot(): { since: number; failed: boolean } | null {
  const since = useSyncExternalStore(subscribeFresh, oldestOnScreen, () => 0);
  const failed = useSyncExternalStore(
    subscribeFresh,
    oldRefreshFailed,
    () => false,
  );
  return since ? { since, failed } : null;
}

/** Wakes the API function while the app is still starting. `/api/health` needs no sign-in. */
export function warmApi() {
  fetch(apiUrl("/api/health"), {
    credentials: "omit",
    cache: "no-store",
  }).catch(() => {
    /* only a head start: the real requests report their own errors */
  });
}

/* ---- PDFs (receipts, agreements, reports) ---- */

/**
 * `path` is a document data route (`….json`). The API sends the document's data and the PDF is drawn here, in the
 * browser (see src/lib/share/pdf.ts), which keeps pdf-lib out of the serverless function and requests fast.
 */
async function fetchFile(path: string): Promise<Blob> {
  const model = await api<DocumentModel>(path);
  try {
    const { renderPdf } = await import("./share/pdf");
    return await renderPdf(model);
  } catch (e) {
    console.error("PDF drawing failed", e);
    throw new ApiError(
      navigator.onLine
        ? "Couldn't prepare the PDF. Try again."
        : "You're offline.",
      0,
    );
  }
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Shares a PDF through the phone's share sheet (WhatsApp, Mail, Files…) where supported,
 * otherwise downloads it. Returns "shared", "downloaded" or "cancelled".
 */
export async function sharePdf(
  path: string,
  filename: string,
  title: string,
): Promise<"shared" | "downloaded" | "cancelled"> {
  const blob = await fetchFile(path);
  const file = new File([blob], filename, { type: "application/pdf" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancelled";
    }
  }
  saveBlob(blob, filename);
  return "downloaded";
}

export async function downloadPdf(path: string, filename: string) {
  saveBlob(await fetchFile(path), filename);
}

/**
 * Opens a PDF in a new tab. The file is fetched first and shown from a blob URL, so an expired session shows a
 * message in the app instead of a JSON error page in a new tab. Pass a tab opened synchronously in
 * the click handler (`window.open("", "_blank")`), because browsers block tabs opened after an await. Without one
 * (pop-ups blocked), the PDF is downloaded instead.
 */
export async function openPdf(
  path: string,
  filename: string,
  tab: Window | null,
): Promise<"opened" | "downloaded"> {
  let blob: Blob;
  try {
    blob = await fetchFile(path);
  } catch (e) {
    tab?.close();
    throw e;
  }
  if (!tab || tab.closed) {
    saveBlob(blob, filename);
    return "downloaded";
  }
  const url = URL.createObjectURL(blob);
  tab.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "opened";
}
