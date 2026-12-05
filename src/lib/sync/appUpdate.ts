/**
 * App updates without interruptions. A new deploy is found automatically (when the app starts, every hour while it is
 * open, and when the person comes back after a while), downloaded in the background, and switched to only at a
 * moment nobody notices: when the app goes to the background with no form, sheet or search open. A half-typed
 * payment is never lost to a reload. If that moment never comes, the new version starts with the next launch anyway.
 *
 * The state is also shown (useAppUpdate): Settings → App updates and the What's new screen can check now, and an
 * "Update ready" card on Home lets the person switch at once. After a switch the app says "pOS was updated" with a
 * link to what changed (UpdatedToast in App.tsx, lib/releases.ts).
 *
 * The service worker runs in "prompt" mode for this (vite.config.ts): it waits until `apply` tells it to take over.
 */
import { useSyncExternalStore } from "react";
import { registerSW } from "virtual:pwa-register";

const CHECK_EVERY_MS = 60 * 60_000;
/** Wait this long after launch before registering, so precaching never competes with the first screen. */
const REGISTER_DELAY_MS = 1500;
const FLAG = "pos.updated";
const LAST_CHECK = "pos.updateCheckedAt";
const BUSY = ".sheet-root, .qs-root, .tour-root, .lightbox";

export type UpdateStatus =
  /** No service worker (an old browser, private mode, or the dev server): every visit loads the latest version. */
  | "unsupported"
  /** Registering, or not checked yet. */
  | "idle"
  | "checking"
  /** A new version was found and is downloading in the background. */
  | "downloading"
  /** Downloaded; switches the next time nothing would be lost, or now with `installUpdate`. */
  | "ready"
  | "installing"
  | "current"
  | "offline"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  /** When the server was last asked for a new version (ms), on this device. */
  checkedAt: number | null;
}

let apply: ((reload?: boolean) => Promise<void>) | null = null;
let registration: ServiceWorkerRegistration | null = null;
let waiting = false;
let lastCheck = 0;
let started = false;
let resolveReg: (r: ServiceWorkerRegistration | null) => void = () => {};
const registered = new Promise<ServiceWorkerRegistration | null>(
  (r) => (resolveReg = r),
);

const readCheckedAt = (): number | null => {
  try {
    const v = Number(localStorage.getItem(LAST_CHECK));
    return v > 0 ? v : null;
  } catch {
    return null;
  }
};

let state: UpdateState = {
  status:
    typeof navigator !== "undefined" && "serviceWorker" in navigator
      ? "idle"
      : "unsupported",
  checkedAt: readCheckedAt(),
};
const listeners = new Set<() => void>();
function set(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
function markChecked() {
  lastCheck = Date.now();
  try {
    localStorage.setItem(LAST_CHECK, String(lastCheck));
  } catch {
    /* storage blocked */
  }
  set({ checkedAt: lastCheck });
}

/** The update state, kept current (re-renders when it changes). */
export function useAppUpdate(): UpdateState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}

/** Nothing on screen would be lost by reloading: no field being typed in, no sheet, search, tour or photo open. */
function safeToReload(): boolean {
  const active = document.activeElement;
  if (active?.matches("input, textarea, select, [contenteditable='true']"))
    return false;
  return !document.querySelector(BUSY);
}

function switchNow() {
  if (!apply) return;
  waiting = false;
  set({ status: "installing" });
  try {
    sessionStorage.setItem(FLAG, "1");
  } catch {
    /* storage blocked: the update still applies, just without the toast */
  }
  void apply(true);
}

function applyIfSafe() {
  if (!waiting || !apply || !safeToReload()) return;
  switchNow();
}

/** Follows a newly found version while it downloads, so the screens can say so. */
function watchInstalling(reg: ServiceWorkerRegistration) {
  const sw = reg.installing;
  if (!sw) return;
  // The very first install (nothing controls the page yet) is the offline copy of this version, not an update.
  if (!navigator.serviceWorker.controller) {
    if (state.status === "idle" || state.status === "checking")
      set({ status: "current" });
    return;
  }
  if (state.status !== "ready") set({ status: "downloading" });
  sw.addEventListener("statechange", () => {
    if (sw.state === "redundant" && state.status === "downloading")
      set({ status: "error" });
  });
}

async function check(reg: ServiceWorkerRegistration, force = false) {
  if (!navigator.onLine) {
    if (force) set({ status: "offline" });
    return;
  }
  if (!force && Date.now() - lastCheck < CHECK_EVERY_MS / 2) return;
  if (state.status === "ready" || state.status === "installing") return;
  set({ status: "checking" });
  try {
    await reg.update();
    markChecked();
    if (waiting || reg.waiting) set({ status: "ready" });
    else if (reg.installing) watchInstalling(reg);
    else set({ status: "current" });
  } catch {
    set({ status: navigator.onLine ? "error" : "offline" });
  }
}

function register() {
  apply = registerSW({
    immediate: true,
    onNeedRefresh() {
      waiting = true;
      set({ status: "ready" });
      if (document.visibilityState === "hidden") applyIfSafe();
    },
    onRegisteredSW(_url, reg) {
      registration = reg ?? null;
      resolveReg(registration);
      if (!reg) return set({ status: "unsupported" });
      markChecked();
      if (reg.waiting) set({ status: "ready" });
      else if (reg.installing) watchInstalling(reg);
      else if (state.status === "idle") set({ status: "current" });
      reg.addEventListener("updatefound", () => watchInstalling(reg));
      setInterval(() => {
        if (document.visibilityState === "visible") void check(reg);
      }, CHECK_EVERY_MS);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") void check(reg);
      });
    },
    onRegisterError() {
      resolveReg(null);
      set({ status: "unsupported" });
    },
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") applyIfSafe();
  });
  // The dev server has no service worker: say so instead of "checking" forever.
  if (import.meta.env.DEV)
    setTimeout(
      () => !registration && (resolveReg(null), set({ status: "unsupported" })),
      4000,
    );
}

function isPreviewContext(): boolean {
  try {
    if (window.self !== window.top) return true;
  } catch {
    return true;
  }
  const h = location.hostname;
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h.startsWith("ais-dev-") ||
    h.startsWith("ais-pre-")
  );
}

/** Registers the service worker once the first screen has had time to load (the installed app still opens offline). */
export function startAppUpdates() {
  if (!("serviceWorker" in navigator)) return;
  if (isPreviewContext()) {
    set({ status: "unsupported" });
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const r of regs) void r.unregister();
    });
    if ("caches" in window) {
      void caches.keys().then((ks) => {
        for (const k of ks) if (k.startsWith("workbox-")) void caches.delete(k);
      });
    }
    return;
  }
  started = true;
  const later = () => setTimeout(register, REGISTER_DELAY_MS);
  if (document.readyState === "complete") later();
  else addEventListener("load", later, { once: true });
}

/** Asks the server for a new version right away (the "Check for updates" button). */
export async function checkForUpdate(): Promise<UpdateStatus> {
  if (!started) return state.status;
  if (!registration) set({ status: "checking" });
  const reg = registration ?? (await registered);
  if (!reg) {
    set({ status: "unsupported" });
    return state.status;
  }
  await check(reg, true);
  return state.status;
}

/** Switches to the downloaded version now (the "Update now" button). The page reloads. */
export function installUpdate() {
  if (state.status !== "ready") return;
  switchNow();
}

/** True once, right after the app reloaded into a new version. */
export function takeUpdatedFlag(): boolean {
  try {
    if (sessionStorage.getItem(FLAG) !== "1") return false;
    sessionStorage.removeItem(FLAG);
    return true;
  } catch {
    return false;
  }
}
