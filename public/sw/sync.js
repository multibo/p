/*
 * Background sync for the offline outbox. The generated service worker (vite-plugin-pwa / Workbox) loads this file
 * with importScripts, next to public/sw/push.js.
 *
 * The app keeps meter readings, requests and expenses saved without a connection in IndexedDB (src/lib/sync/outbox.ts)
 * and sends them while it is open. This file sends them when it isn't: the app registers a one-off Background Sync
 * ("pos-outbox") whenever something is waiting, and the browser wakes this worker as soon as there is a connection,
 * even after pOS was closed. Installed apps also get a Periodic Background Sync ("pos-outbox-retry") that retries
 * entries a busy server turned away. Browsers without either API simply rely on the app, as before.
 *
 * The rules match src/lib/sync/outbox.ts, so an entry behaves the same whichever side sends it:
 *  - Only the signed-in person's entries are sent (the app keeps their id in the "meta" store and clears it on
 *    sign-out), and the session cookie goes along as for any same-origin request.
 *  - The app and this worker never send at the same time: both take the "pos-outbox-sync" Web Lock first.
 *  - Every entry carries its idempotency key (`clientKey`), so a retry after a lost reply never saves twice.
 *  - Network trouble or a busy server: tried again later. A refusal (400, 403, 409): "needs attention" in the app.
 *  - After a run, open pOS windows are told to reload the outbox (BroadcastChannel "pos-outbox"). With no window on
 *    screen, a notification says what was sent or needs attention, if the person allowed notifications.
 */
/* eslint-disable no-restricted-globals */

const OUTBOX = {
  db: "pos-outbox",
  version: 2,
  syncTag: "pos-outbox",
  periodicTag: "pos-outbox-retry",
  lock: "pos-outbox-sync",
  channel: "pos-outbox",
};

function outboxDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OUTBOX.db, OUTBOX.version);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("entries"))
        db.createObjectStore("entries", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta"))
        db.createObjectStore("meta", { keyPath: "id" });
    };
    req.onsuccess = () => {
      // The app opening a newer version must never be blocked by this worker.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("outbox database blocked"));
  });
}

function outboxTx(db, store, mode, run) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = run(t.objectStore(store), t);
    t.oncomplete = () => resolve(r && "result" in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Updates an entry only if it is still there (the app may have discarded it meanwhile). */
function outboxUpdate(db, entry) {
  return outboxTx(db, "entries", "readwrite", (s) => {
    const get = s.get(entry.key);
    get.onsuccess = () => {
      if (get.result) s.put(entry);
    };
    return null;
  });
}

const outboxRetryable = (status) =>
  status === 0 || status === 408 || status === 429 || status >= 500;
/** 5s, 10s, 20s … up to 10 minutes (same as the app). */
const outboxBackoff = (attempts) =>
  Math.min(10 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));

function outboxWithPhotos(kind, body, keys) {
  if (!keys.length) return body;
  if (kind === "request") {
    const had = Array.isArray(body.photoKeys) ? body.photoKeys : [];
    return { ...body, photoKeys: [...had, ...keys].slice(0, 6) };
  }
  if ((kind === "meter" || kind === "comment") && !body.photoKey)
    return { ...body, photoKey: keys[0] };
  return body;
}

/** A POST to the pOS API. Never throws: no connection comes back as status 0. */
async function outboxPost(path, body) {
  const headers = { "x-pos-client": "1" };
  if (!(body instanceof FormData)) headers["content-type"] = "application/json";
  try {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  } catch {
    return { status: 0, ok: false, data: { error: "You're offline." } };
  }
}

/** Sends one entry. "sent", "next" (try the next one), "stop" (no point trying the rest now) or "retry". */
async function outboxSendOne(db, entry) {
  let e = { ...entry, state: "syncing", error: "" };
  await outboxUpdate(db, e);
  let photoKeys = e.photoKeys || [];
  const left = [...(e.photos || [])];
  let failure = null;

  while (left.length) {
    const blob = left[0];
    const type = blob.type || "image/jpeg";
    const form = new FormData();
    form.append(
      "file",
      new File([blob], type === "image/png" ? "photo.png" : "photo.jpg", {
        type,
      }),
    );
    const up = await outboxPost("/api/photos", form);
    if (up.ok && up.data && up.data.key)
      photoKeys = [...photoKeys, up.data.key];
    else if (outboxRetryable(up.status) || up.status === 401) {
      failure = up;
      break;
    }
    // A photo the server refuses (wrong type, too big) is left out rather than holding up the entry.
    left.shift();
    e = { ...e, photos: [...left], photoKeys };
    await outboxUpdate(db, e);
  }

  const res =
    failure ||
    (await outboxPost(e.path, {
      ...outboxWithPhotos(e.kind, e.body, photoKeys),
      clientKey: e.key,
    }));
  if (res.ok) {
    await outboxTx(db, "entries", "readwrite", (s) => s.delete(e.key));
    return "sent";
  }
  const message = (res.data && res.data.error) || "Something went wrong.";
  if (res.status === 401) {
    await outboxUpdate(db, {
      ...e,
      state: "failed",
      nextAt: Date.now() + outboxBackoff(e.attempts + 1),
      error: "Sign in again to send this.",
    });
    return "stop";
  }
  if (outboxRetryable(res.status)) {
    const attempts = e.attempts + 1;
    await outboxUpdate(db, {
      ...e,
      state: "failed",
      attempts,
      nextAt: Date.now() + outboxBackoff(attempts),
      error: message,
    });
    return res.status === 0 ? "stop" : "retry";
  }
  await outboxUpdate(db, {
    ...e,
    state: "attention",
    error: message,
    code: res.data && res.data.code,
    attempts: e.attempts + 1,
  });
  return "attention";
}

/** Sends everything that is waiting. Resolves to what happened; never sends for anyone but the signed-in person. */
async function outboxRun() {
  const db = await outboxDb();
  try {
    const meta = await outboxTx(db, "meta", "readonly", (s) =>
      s.get("session"),
    );
    if (!meta || !meta.uid)
      return { sent: 0, attention: 0, pending: 0, meta: null };
    const all = await outboxTx(db, "entries", "readonly", (s) => s.getAll());
    const mine = (all || []).filter(
      (e) => e.uid === meta.uid && e.state !== "attention",
    );
    mine.sort((a, b) => a.createdAt - b.createdAt);
    let sent = 0;
    let attention = 0;
    let pending = 0;
    let stopped = false;
    for (const e of mine) {
      if (stopped) {
        pending++;
        continue;
      }
      const r = await outboxSendOne(db, e);
      if (r === "sent") sent++;
      else if (r === "attention") attention++;
      else {
        pending++;
        if (r === "stop") stopped = true;
      }
    }
    return { sent, attention, pending, meta };
  } finally {
    db.close();
  }
}

async function outboxNotify({ sent, attention, meta }) {
  if (!meta || (!sent && !attention)) return;
  if (
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  )
    return;
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  // Someone looking at pOS already sees the toast or the outbox screen.
  if (windows.some((c) => c.visibilityState === "visible")) return;
  const text = meta.text || {};
  const fill = (s, n) => String(s || "").replace("{n}", String(n));
  const body = attention
    ? fill(text.attention || "{n} need your attention", attention)
    : sent === 1
      ? text.sentOne || "Your saved entry was sent"
      : fill(text.sentMany || "{n} saved entries were sent", sent);
  await self.registration.showNotification(text.title || "pOS", {
    body,
    tag: "pos-outbox",
    icon: "/icons/icon-192.png",
    badge: "/icons/monochrome-512.png",
    data: { url: attention ? "/outbox" : "/" },
  });
}

/**
 * One background run, under the lock the app also takes. Rejects when entries are still waiting on a busy server,
 * which asks the browser to fire the sync again later (it backs off by itself), unless this is its last attempt.
 */
async function outboxSync(lastChance) {
  const result = self.navigator.locks
    ? await self.navigator.locks.request(OUTBOX.lock, outboxRun)
    : await outboxRun();
  try {
    const ch = new BroadcastChannel(OUTBOX.channel);
    ch.postMessage({ type: "changed", sent: result.sent, from: "sw" });
    ch.close();
  } catch {
    /* no open window to tell */
  }
  await outboxNotify(result).catch(() => {});
  if (result.pending && !lastChance)
    throw new Error(`${result.pending} outbox entries still waiting`);
}

self.addEventListener("sync", (event) => {
  if (event.tag === OUTBOX.syncTag)
    event.waitUntil(outboxSync(event.lastChance));
});

self.addEventListener("periodicsync", (event) => {
  if (event.tag === OUTBOX.periodicTag)
    event.waitUntil(outboxSync(true).catch(() => {}));
});
