/**
 * Live sync: keeps every open screen up to date without pull-to-refresh.
 *
 * Every successful change on the server bumps the workspace's counter (`sync_stamps`, worker/server/routes.ts), and
 * the daily rent cycle bumps it too. While pOS is on screen and online, this polls `GET /api/sync` (one indexed read,
 * a few bytes) and, when the number moved, refetches what is on screen. So when a tenant taps "I have paid", the
 * owner's Home shows it within seconds, and when the owner confirms, the tenant's screen turns green by itself.
 *
 * Polling slows down when nothing changes for a while, pauses while the app is hidden, and runs again immediately
 * when the person comes back. Several windows share one poller through a BroadcastChannel.
 */
import { api, invalidateAll, onApiWrite } from "../api";

const FAST_MS = 8_000;
const SLOW_MS = 30_000;
const IDLE_AFTER_MS = 2 * 60_000;

let version: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let lastChange = Date.now();
let channel: BroadcastChannel | null = null;
/** When this device last saved something. Its own bump comes back on the next poll and needs no second refetch. */
let ownWriteAt = 0;
const OWN_ECHO_MS = 6_000;
const listeners = new Set<() => void>();

/** Called when another device changed something (screens may show a subtle "updated" hint). */
export function onLiveChange(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function changed(fromHere: boolean) {
  lastChange = Date.now();
  invalidateAll();
  listeners.forEach((l) => l());
  if (fromHere) channel?.postMessage({ v: version });
}

async function tick() {
  timer = undefined;
  if (!running) return;
  if (document.visibilityState === "visible" && navigator.onLine !== false) {
    try {
      const r = await api<{ v: number }>("/api/sync");
      if (version !== null && r.v !== version) {
        const echo = Date.now() - ownWriteAt < OWN_ECHO_MS && r.v - version === 1;
        version = r.v;
        if (echo) {
          lastChange = Date.now();
          channel?.postMessage({ v: version });
        } else changed(true);
      } else version = r.v;
    } catch {
      /* offline or signed out: try again on the next tick */
    }
  }
  schedule();
}

function schedule(ms?: number) {
  if (!running) return;
  clearTimeout(timer);
  const idle = Date.now() - lastChange > IDLE_AFTER_MS;
  timer = setTimeout(tick, ms ?? (idle ? SLOW_MS : FAST_MS));
}

const onVisible = () => {
  if (document.visibilityState === "visible") schedule(300);
};
const onOnline = () => schedule(300);

/** Starts polling for the signed-in person. Safe to call more than once. */
export function startLiveSync() {
  if (running || typeof document === "undefined") return;
  running = true;
  version = null;
  lastChange = Date.now();
  document.addEventListener("visibilitychange", onVisible);
  addEventListener("online", onOnline);
  onApiWrite(nudgeLiveSync);
  try {
    channel = new BroadcastChannel("pos-live");
    channel.onmessage = (e: MessageEvent<{ v: number }>) => {
      if (typeof e.data?.v === "number" && e.data.v !== version) {
        version = e.data.v;
        changed(false);
      }
    };
  } catch {
    channel = null;
  }
  schedule(1_500);
}

export function stopLiveSync() {
  running = false;
  clearTimeout(timer);
  timer = undefined;
  version = null;
  onApiWrite(null);
  document.removeEventListener("visibilitychange", onVisible);
  removeEventListener("online", onOnline);
  channel?.close();
  channel = null;
}

/** This device just changed something itself: poll sooner so the counter catches up without a double refetch. */
export function nudgeLiveSync() {
  ownWriteAt = Date.now();
  lastChange = Date.now();
  schedule(1_200);
}
