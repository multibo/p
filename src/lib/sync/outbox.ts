/*
 * Offline outbox. Meter readings, maintenance requests, request comments, expenses and new tenants entered without
 * a connection are kept on the phone, in IndexedDB, and sent when the connection comes back.
 *
 *  - Every entry carries a random `clientKey`. The server stores it in a unique `client_key` column and answers a
 *    repeat with the row it already saved (worker/server/core/idempotency.ts), so a retry after a lost reply can
 *    never save twice.
 *  - An entry is removed only after the server has acknowledged it. Network and server errors are retried with
 *    backoff. A refusal (400, 403, 409) stops the entry as "needs attention", so the person can fix or discard it.
 *  - Entries belong to the person who made them: only the signed-in person's entries are shown or sent.
 *  - Photos picked offline are stored with the entry and uploaded first during sync. Their keys are saved on the
 *    entry as they upload, so a retry doesn't upload them again.
 *
 * Automatic sync: while the app is open it sends on start, when the connection comes back, when the person returns
 * to the app, and on a backoff timer. When it isn't, the service worker does (public/sw/sync.js): the app registers
 * a Background Sync whenever something is waiting and the app is hidden or offline, so the browser sends it as soon
 * as there is a connection, even after pOS was closed. Installed apps also get a Periodic Background Sync that
 * retries what a busy server turned away. Both sides take the same Web Lock before sending and re-read IndexedDB
 * under it, so an entry is never sent by two of them at once, and open windows reload the outbox when the other
 * side changed it (BroadcastChannel "pos-outbox").
 */
import { useSyncExternalStore } from "react";
import { api, ApiError, invalidate } from "../api";
import { tr } from "../i18n";
import { compressImage, uploadPhoto } from "../photo";

export type OutboxKind =
  "meter" | "request" | "expense" | "tenant" | "comment" | "requestUpdate";
/** queued: waiting for a connection · syncing: being sent · failed: will retry · attention: the server refused it. */
export type OutboxState = "queued" | "syncing" | "failed" | "attention";

export interface OutboxEntry {
  /** The idempotency key sent as `clientKey`; also the IndexedDB key. */
  key: string;
  uid: string;
  kind: OutboxKind;
  path: string;
  body: Record<string, unknown>;
  /** Photos picked offline, not uploaded yet. */
  photos: Blob[];
  /** Keys of photos an earlier attempt already uploaded. */
  photoKeys: string[];
  title: string;
  detail: string;
  createdAt: number;
  attempts: number;
  /** Earliest time (ms) of the next attempt. */
  nextAt: number;
  state: OutboxState;
  error: string;
  /** Machine-readable reason from the server ("unusual", "lower"), when it gave one. */
  code?: string;
}

/** Where each kind is sent. A comment's path names its request, so it is given with the entry (`commentPath`). */
const PATHS: Record<
  Exclude<OutboxKind, "comment" | "requestUpdate">,
  string
> = {
  meter: "/api/meters",
  request: "/api/requests",
  expense: "/api/expenses",
  tenant: "/api/tenants",
};
/** POST path for a comment on request `id`. */
export const commentPath = (id: number | string) =>
  `/api/requests/${id}/comments`;
/**
 * POST path for a status/priority/assignee change on request `id`. Send `baseStatus` (the status on screen when the
 * change was made): if someone else moved the request on meanwhile, the server answers 409 `code: "conflict"` and the
 * entry waits in the outbox as "needs attention" instead of overwriting their change.
 */
export const requestUpdatePath = (id: number | string) =>
  `/api/requests/${id}/update`;
const REFRESH: Record<OutboxKind, string[]> = {
  meter: ["/api/meters", "/api/automations", "/api/ledger", "/api/dashboard"],
  request: ["/api/requests", "/api/dashboard", "/api/tenants"],
  expense: ["/api/expenses", "/api/dashboard"],
  tenant: [
    "/api/tenants",
    "/api/workspace",
    "/api/charges",
    "/api/ledger",
    "/api/dashboard",
    "/api/receipts",
    "/api/reports",
    "/api/automations",
    "/api/reminders",
    "/api/tenancies",
  ],
  comment: ["/api/requests"],
  requestUpdate: ["/api/requests", "/api/dashboard"],
};

function pathFor(input: { kind: OutboxKind; path?: string }): string {
  if (input.kind === "comment") {
    const ok =
      !!input.path && /^\/api\/requests\/\d+\/comments$/.test(input.path);
    if (!ok) throw new Error("outbox: a comment needs its request's path");
    return input.path as string;
  }
  if (input.kind === "requestUpdate") {
    const ok =
      !!input.path && /^\/api\/requests\/\d+\/update$/.test(input.path);
    if (!ok)
      throw new Error("outbox: a request update needs its request's path");
    return input.path as string;
  }
  return PATHS[input.kind];
}

/* ---- IndexedDB (with an in-memory fallback for browsers that block it, e.g. some private modes) ---- */

/* Shared with the service worker (public/sw/sync.js): keep the names and the version in step with OUTBOX there. */
const DB_NAME = "pos-outbox";
/** 2 added the "meta" store: who is signed in (the service worker sends only their entries) and notification text. */
const DB_VERSION = 2;
const STORE = "entries";
const META = "meta";
const SYNC_TAG = "pos-outbox";
const PERIODIC_TAG = "pos-outbox-retry";
const LOCK = "pos-outbox-sync";
const CHANNEL = "pos-outbox";

let dbp: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, OutboxEntry>();

function openDb(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE))
          db.createObjectStore(STORE, { keyPath: "key" });
        if (!db.objectStoreNames.contains(META))
          db.createObjectStore(META, { keyPath: "id" });
      };
      req.onsuccess = () => {
        // A newer version of the app (another tab) is upgrading: let it, and reopen on next use.
        req.result.onversionchange = () => {
          req.result.close();
          dbp = null;
        };
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbp;
}

function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        if (!db) return resolve(undefined);
        const t = db.transaction(store, mode);
        const r = run(t.objectStore(store));
        t.oncomplete = () => resolve(r ? r.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

async function dbAll(): Promise<OutboxEntry[]> {
  const db = await openDb();
  if (!db) return [...memory.values()];
  return (
    (await tx<OutboxEntry[]>(
      STORE,
      "readonly",
      (s) => s.getAll() as IDBRequest<OutboxEntry[]>,
    )) ?? []
  );
}
async function dbPut(e: OutboxEntry) {
  if (!(await openDb())) return void memory.set(e.key, e);
  await tx(STORE, "readwrite", (s) => s.put(e));
}
/** Writes a change to an entry only if it is still stored: the service worker may have sent it meanwhile. */
async function dbUpdate(e: OutboxEntry) {
  if (!(await openDb()))
    return void (memory.has(e.key) && memory.set(e.key, e));
  await tx(STORE, "readwrite", (s) => {
    const cur = s.get(e.key);
    cur.onsuccess = () => {
      if (cur.result) s.put(e);
    };
    return undefined;
  });
}
async function dbDelete(key: string) {
  if (!(await openDb())) return void memory.delete(key);
  await tx(STORE, "readwrite", (s) => s.delete(key));
}

/**
 * Tells the service worker whose entries it may send (null after sign-out: it sends nothing), along with the
 * notification texts in the app's language, since the service worker has no dictionary of its own.
 */
async function writeSession(id: string | null) {
  if (!(await openDb())) return;
  const session = {
    id: "session",
    uid: id,
    text: {
      title: "pOS",
      sentOne: tr("Your saved entry was sent"),
      sentMany: tr("{n} saved entries were sent"),
      attention: tr("{n} need your attention"),
    },
  };
  try {
    if (id) await tx(META, "readwrite", (s) => s.put(session));
    else await tx(META, "readwrite", (s) => s.delete("session"));
  } catch (err) {
    console.error("outbox: couldn't save the session", err);
  }
}

/* ---- State on screen ---- */

let uid: string | null = null;
let entries: OutboxEntry[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function setEntries(next: OutboxEntry[]) {
  entries = next.sort((a, b) => a.createdAt - b.createdAt);
  emit();
}

/** The signed-in person's entries, oldest first. */
export function useOutbox(): OutboxEntry[] {
  return useSyncExternalStore(
    subscribe,
    () => entries,
    () => entries,
  );
}

async function save(key: string, patch: Partial<OutboxEntry>) {
  const cur = entries.find((e) => e.key === key);
  if (!cur) return;
  const next = { ...cur, ...patch };
  setEntries(entries.map((e) => (e.key === key ? next : e)));
  await dbUpdate(next).catch((err) =>
    console.error("outbox: couldn't save", err),
  );
}

/**
 * Reloads the signed-in person's entries from IndexedDB, which the service worker or another tab may have changed.
 * Under the sync lock nothing else is sending, so an entry still marked "syncing" was cut off and is due again.
 */
async function reloadFromDb(me: string, underLock: boolean) {
  if (!(await openDb())) return; // in-memory fallback: this page is the only copy
  const all = await dbAll().catch(() => null);
  if (!all || uid !== me) return;
  setEntries(
    all
      .filter((e) => e.uid === me)
      .map((e) =>
        underLock && e.state === "syncing"
          ? { ...e, state: "queued" as const }
          : e,
      ),
  );
}

/* ---- Background sync (service worker) and other windows ---- */

type SyncRegistration = ServiceWorkerRegistration & {
  sync?: { register(tag: string): Promise<void> };
  periodicSync?: {
    register(tag: string, options: { minInterval: number }): Promise<void>;
    unregister(tag: string): Promise<void>;
  };
};

/** The browser can send waiting entries after pOS is closed (Chromium browsers: Chrome, Edge, Samsung Internet). */
export const backgroundSyncSupported =
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "SyncManager" in window;

let swReady: Promise<SyncRegistration> | null = null;
/** "unknown" until this page has registered or removed it: a periodic sync from an earlier visit may still be on. */
let periodic: "on" | "off" | "unknown" = "unknown";

/**
 * Hands waiting entries to the service worker: a one-off Background Sync that fires as soon as there is a connection
 * (even with pOS closed), plus a Periodic Background Sync for installed apps while anything is waiting.
 */
function syncInBackground() {
  if (!backgroundSyncSupported || !uid) return;
  const pending = entries.some((e) => e.state !== "attention");
  if (!pending && periodic === "off") return;
  swReady ??= navigator.serviceWorker.ready as Promise<SyncRegistration>;
  void swReady.then(async (reg) => {
    try {
      if (pending) {
        await reg.sync?.register(SYNC_TAG);
        if (periodic !== "on" && reg.periodicSync) {
          periodic = "on";
          // Chrome only grants this to installed apps and picks the real interval itself (often about a day).
          await reg.periodicSync.register(PERIODIC_TAG, {
            minInterval: 6 * 60 * 60_000,
          });
        }
      } else if (periodic !== "off") {
        periodic = "off";
        await reg.periodicSync?.unregister(PERIODIC_TAG);
      }
    } catch {
      /* not allowed here (e.g. not installed, or the setting is off): the app still sends while it's open */
    }
  });
}

let channel: BroadcastChannel | null = null;

/** Tells other pOS windows that the outbox changed (and how many entries this one just sent). */
function announce(sent = 0) {
  try {
    channel?.postMessage({ type: "changed", sent, from: "tab" });
  } catch {
    /* the channel is closed */
  }
}

function onChannel(ev: MessageEvent) {
  const d = ev.data as { type?: string; sent?: number; from?: string } | null;
  if (d?.type !== "changed" || !uid) return;
  if (running) {
    again = true; // the run in progress re-reads IndexedDB under the lock next time round
    return;
  }
  const me = uid;
  void reloadFromDb(me, false).then(() => {
    if (uid !== me) return;
    if (d.sent) {
      // Sent elsewhere: what's on screen here may be out of date. The toast is for what the service worker sent;
      // the window that sent the rest showed its own.
      invalidate(...new Set(Object.values(REFRESH).flat()));
      if (d.from === "sw") for (const l of sentListeners) l(d.sent);
    }
    schedule();
  });
}

/** Runs `fn` while holding the lock the service worker takes too; browsers without Web Locks just run it. */
async function withLock(fn: () => Promise<number>): Promise<number> {
  return typeof navigator !== "undefined" && navigator.locks
    ? await navigator.locks.request(LOCK, fn)
    : fn();
}

/* ---- Sending ---- */

/** Network trouble, a busy or failing server: worth another try later. */
const retryable = (e: ApiError) =>
  e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500;
/** 5s, 10s, 20s … up to 10 minutes. */
const backoff = (attempts: number) =>
  Math.min(10 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));

const newClientKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

function withPhotos(
  kind: OutboxKind,
  body: Record<string, unknown>,
  keys: string[],
) {
  if (!keys.length) return body;
  if (kind === "request") {
    const had = Array.isArray(body.photoKeys)
      ? (body.photoKeys as string[])
      : [];
    return { ...body, photoKeys: [...had, ...keys].slice(0, 6) };
  }
  if ((kind === "meter" || kind === "comment") && !body.photoKey)
    return { ...body, photoKey: keys[0] };
  return body;
}

let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function schedule() {
  clearTimeout(timer);
  timer = undefined;
  const waits = entries
    .filter((e) => e.state === "failed" || e.state === "queued")
    .map((e) => e.nextAt);
  if (!uid || !waits.length) return;
  const wait = Math.max(1_000, Math.min(...waits) - Date.now());
  timer = setTimeout(() => void syncOutbox(), wait);
}

async function sendOne(e: OutboxEntry): Promise<"sent" | "stop" | "next"> {
  await save(e.key, { state: "syncing", error: "" });
  try {
    let photoKeys = e.photoKeys;
    const left = [...e.photos];
    while (left.length) {
      const blob = left[0];
      try {
        const type = blob.type || "image/jpeg";
        const up = await uploadPhoto(
          new File([blob], type === "image/png" ? "photo.png" : "photo.jpg", {
            type,
          }),
        );
        photoKeys = [...photoKeys, up.key];
      } catch (err) {
        // A photo the server refuses (wrong type, too big) is left out rather than holding up the entry.
        if (!(err instanceof ApiError) || retryable(err) || err.status === 401)
          throw err;
      }
      left.shift();
      await save(e.key, { photos: [...left], photoKeys });
    }
    await api(e.path, {
      body: { ...withPhotos(e.kind, e.body, photoKeys), clientKey: e.key },
    });
    entries = entries.filter((x) => x.key !== e.key);
    emit();
    await dbDelete(e.key).catch((err) =>
      console.error("outbox: couldn't remove", err),
    );
    invalidate(...(REFRESH[e.kind] ?? []));
    return "sent";
  } catch (err) {
    const ae =
      err instanceof ApiError ? err : new ApiError("Something went wrong.", 0);
    if (ae.status === 401) {
      await save(e.key, {
        state: "failed",
        nextAt: Date.now() + backoff(e.attempts + 1),
        error: "Sign in again to send this.",
      });
      return "stop";
    }
    if (retryable(ae)) {
      const attempts = e.attempts + 1;
      await save(e.key, {
        state: "failed",
        attempts,
        nextAt: Date.now() + backoff(attempts),
        error: ae.message,
      });
      // No connection at all: the rest would fail the same way, so wait for the next chance.
      return ae.status === 0 ? "stop" : "next";
    }
    await save(e.key, {
      state: "attention",
      error: ae.message,
      code: ae.code,
      attempts: e.attempts + 1,
    });
    return "next";
  }
}

/** Sends every entry that is due. Safe to call any time; overlapping calls run one after another. */
async function syncOutbox(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  if (!uid) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    // The browser wakes the service worker when the connection is back, even if pOS is closed by then.
    syncInBackground();
    return;
  }
  running = true;
  let sent = 0;
  try {
    const me = uid;
    sent = await withLock(async () => {
      // The service worker or another tab may have sent or changed entries since this page last looked.
      await reloadFromDb(me, true);
      let n = 0;
      const due = entries.filter(
        (e) => e.state !== "attention" && e.nextAt <= Date.now(),
      );
      for (const e of due) {
        if (uid !== me) break; // signed out meanwhile
        const r = await sendOne(e);
        if (r === "sent") n++;
        if (r === "stop") break;
      }
      return n;
    });
  } catch (err) {
    console.error("outbox: sync failed", err);
  } finally {
    running = false;
    if (sent) {
      for (const l of sentListeners) l(sent);
      announce(sent);
    }
    if (again) {
      again = false;
      void syncOutbox();
    } else {
      schedule();
      // Hidden or offline, this page's timer may never fire again, so the browser takes over. With nothing left
      // waiting, the same call stops the periodic sync.
      const away = document.visibilityState === "hidden" || !navigator.onLine;
      if (away || !entries.some((e) => e.state !== "attention"))
        syncInBackground();
    }
  }
}

const sentListeners = new Set<(n: number) => void>();
/** Called with the number of entries sent after a sync that sent at least one. */
export function onOutboxSent(l: (n: number) => void) {
  sentListeners.add(l);
  return () => sentListeners.delete(l);
}

/* ---- Start, stop, queue ---- */

const kick = () => void syncOutbox();
/** Back online: whatever was waiting out a backoff is worth trying straight away. */
const onOnline = () => void retryAll();
const onVisible = () => {
  if (document.visibilityState === "visible") kick();
  else {
    // Leaving the app (switching away, locking the phone, closing it): hand what's waiting to the browser, and keep
    // the notification texts in the language chosen meanwhile.
    if (uid) void writeSession(uid);
    syncInBackground();
  }
};
/** Back from the back/forward cache: timers didn't run while the page was frozen. */
const onPageShow = (e: PageTransitionEvent) => {
  if (e.persisted) kick();
};

/** Loads the signed-in person's entries and starts syncing them (on start, when back online, on return to the app). */
export async function startOutbox(userId: string) {
  if (uid === userId) return;
  uid = userId;
  void writeSession(userId);
  const all = await dbAll().catch(() => [] as OutboxEntry[]);
  if (uid !== userId) return;
  // An entry left "syncing" by a closed app is simply due again.
  setEntries(
    all
      .filter((e) => e.uid === userId)
      .map((e) =>
        e.state === "syncing" ? { ...e, state: "queued" as const } : e,
      ),
  );
  addEventListener("online", onOnline);
  addEventListener("pageshow", onPageShow);
  document.addEventListener("visibilitychange", onVisible);
  if (typeof BroadcastChannel !== "undefined" && !channel) {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = onChannel;
  }
  kick();
}

/**
 * Stops syncing and hides the entries. They stay on the phone until that person signs in again. `forget` (signed
 * out, or someone else signed in) also stops the service worker sending them; leave it off when the account merely
 * couldn't be loaded, so entries still go out in the background.
 */
export function stopOutbox(forget = true) {
  uid = null;
  clearTimeout(timer);
  timer = undefined;
  removeEventListener("online", onOnline);
  removeEventListener("pageshow", onPageShow);
  document.removeEventListener("visibilitychange", onVisible);
  channel?.close();
  channel = null;
  if (forget) void writeSession(null);
  setEntries([]);
}

interface QueueInput {
  kind: OutboxKind;
  /** Only for a comment (`commentPath(requestId)`) or a request update (`requestUpdatePath(requestId)`). */
  path?: string;
  body: Record<string, unknown>;
  title: string;
  detail: string;
  /** Photos that couldn't be uploaded yet (picked offline). */
  photos?: (Blob | File)[];
  /** Reuse a key already sent once (a request that may have reached the server before the connection dropped). */
  key?: string;
}

async function enqueue(input: QueueInput): Promise<OutboxEntry> {
  if (!uid) throw new ApiError("Sign in again to save this.", 401);
  const photos = await Promise.all(
    (input.photos ?? []).map((p) =>
      p instanceof File ? compressImage(p).catch(() => p) : Promise.resolve(p),
    ),
  );
  const e: OutboxEntry = {
    key: input.key ?? newClientKey(),
    uid,
    kind: input.kind,
    path: pathFor(input),
    body: input.body,
    photos,
    photoKeys: [],
    title: input.title,
    detail: input.detail,
    createdAt: Date.now(),
    attempts: 0,
    nextAt: Date.now() + 2_000,
    state: "queued",
    error: "",
  };
  await dbPut(e);
  setEntries([...entries, e]);
  schedule();
  announce();
  // Registered right away: the person may close the app before the connection comes back.
  syncInBackground();
  return e;
}

type SendResult<T> = { queued: false; data: T } | { queued: true };

/**
 * Sends a new meter reading, request, comment, expense or tenant now, or keeps it in the outbox when there's no
 * connection.
 * A refusal from the server (a wrong number, a missing field) is thrown as usual, so the form can show it.
 */
export async function sendOrQueue<T>(
  input: QueueInput,
): Promise<SendResult<T>> {
  const key = input.key ?? newClientKey();
  const offline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  if (!offline && !input.photos?.length) {
    try {
      return {
        queued: false,
        data: await api<T>(pathFor(input), {
          body: { ...input.body, clientKey: key },
        }),
      };
    } catch (e) {
      if (!(e instanceof ApiError) || !retryable(e)) throw e;
      // It may have reached the server: the same key makes the later retry return that row instead of a new one.
    }
  }
  await enqueue({ ...input, key });
  return { queued: true };
}

/* ---- Actions from the outbox screen ---- */

/** Tries an entry again now, optionally changing what is sent (e.g. confirming an unusual meter reading). */
export async function retryEntry(
  key: string,
  bodyPatch?: Record<string, unknown>,
) {
  const cur = entries.find((e) => e.key === key);
  if (!cur) return;
  await save(key, {
    state: "queued",
    nextAt: 0,
    error: "",
    code: undefined,
    body: bodyPatch ? { ...cur.body, ...bodyPatch } : cur.body,
  });
  await syncOutbox();
}

/** Deletes an entry from the phone without sending it. */
export async function discardEntry(key: string) {
  entries = entries.filter((e) => e.key !== key);
  emit();
  await dbDelete(key);
  schedule();
  announce();
  syncInBackground();
}

/** Tries everything that isn't waiting on the person, now. */
export async function retryAll() {
  const keys = entries
    .filter((e) => e.state === "failed" || e.state === "queued")
    .map((e) => e.key);
  for (const key of keys) await save(key, { nextAt: 0 });
  await syncOutbox();
}
