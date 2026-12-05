/**
 * Browser and phone "chrome": the floating tab bar, the Android navigation bar and the status bar.
 *
 *  - The tab bar (and the Collect button) tuck away while scrolling down a long screen and come back on the
 *    slightest scroll up, at the end of the page, or after a pause, so content gets the whole screen.
 *  - `syncSystemBars()` paints the browser's theme colour (status bar, and on Android the navigation bar of an
 *    installed app) in the page's real background colour for the theme in use, so there's no white strip under a
 *    dark app or a black one under a light app.
 *  - Immersive mode (Settings → Display: Auto, Hide, Show) hides Android's navigation bar and status bar with the
 *    Fullscreen API (`navigationUI: "hide"`); a swipe from the edge brings them back for a moment. Browsers only
 *    allow it after a tap, so it is re-entered on the next tap after the app is reopened. Auto (the default) and Show
 *    keep the bars on screen under both themes; only Hide turns immersive mode on. The choice doesn't depend on the
 *    theme: the bars are meant to follow it (no `theme_color` in the manifest, vite.config.ts).
 */
import { useEffect } from "react";
import { useLocation } from "react-router";

const root = () => document.documentElement;

export function useChromeAutoHide() {
  const { pathname } = useLocation();
  useEffect(() => {
    root().dataset.chrome = "shown";
  }, [pathname]);
  useEffect(() => {
    let last = scrollY;
    let acc = 0;
    let raf = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const set = (v: "shown" | "hidden") => {
      if (root().dataset.chrome !== v) root().dataset.chrome = v;
    };
    const run = () => {
      raf = 0;
      const y = scrollY;
      const dy = y - last;
      last = y;
      // Typing: keyboard.ts already hides the tab bar; leave it alone.
      if (root().dataset.kb === "open") return;
      const nearEnd =
        innerHeight + y >= document.documentElement.scrollHeight - 24;
      if (y < 80 || nearEnd) {
        acc = 0;
        return set("shown");
      }
      acc = Math.sign(dy) === Math.sign(acc) ? acc + dy : dy;
      if (acc > 36) set("hidden");
      else if (acc < -12) set("shown");
      clearTimeout(idle);
      idle = setTimeout(() => set("shown"), 2_400);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };
    addEventListener("scroll", onScroll, { passive: true });
    return () => {
      removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      clearTimeout(idle);
      root().dataset.chrome = "shown";
    };
  }, []);
}

/** Paints the theme-color meta tag with the page background that is actually showing. */
export function syncSystemBars() {
  const bg =
    getComputedStyle(root()).getPropertyValue("--bg").trim() || "#f2f2f7";
  let tags = document.querySelectorAll('meta[name="theme-color"]');
  // public/theme-boot.js and index.html always provide one; make it if something removed it, so the bars never stall.
  if (!tags.length) {
    const m = document.createElement("meta");
    m.name = "theme-color";
    document.head.appendChild(m);
    tags = document.querySelectorAll('meta[name="theme-color"]');
  }
  tags.forEach((m, i) => {
    // Keep exactly one tag, following the theme in use rather than the phone's setting. Without `media`,
    // a phone in dark mode can't override a light theme chosen in the app (or the other way round).
    if (i > 0) return m.remove();
    m.removeAttribute("media");
    // Skip no-op writes: this runs on every theme change and every return to the app.
    if (m.getAttribute("content") !== bg) m.setAttribute("content", bg);
  });
}

/* ---- immersive mode ---- */

/**
 * Auto (the default) and Off (Show): Android's bars stay on screen, light or dark with the theme. On (Hide): always
 * hidden. Auto and Show behave the same; Auto stays a separate value so a later release can give it a smarter
 * meaning without touching what people saved.
 */
export type ImmersivePref = "auto" | "on" | "off";
const KEY = "pos.immersive";
export const immersiveSupported = () =>
  typeof document !== "undefined" &&
  !!document.documentElement.requestFullscreen &&
  /Android/i.test(navigator.userAgent);

export const isStandalone = () =>
  typeof matchMedia !== "undefined" &&
  (matchMedia("(display-mode: standalone)").matches ||
    matchMedia("(display-mode: fullscreen)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true);

export function getImmersivePref(): ImmersivePref {
  try {
    const v = localStorage.getItem(KEY);
    // "1" and "0" are the on/off values saved before Auto existed. With nothing chosen it is Auto: the bars show.
    return v === "1" || v === "on"
      ? "on"
      : v === "0" || v === "off"
        ? "off"
        : "auto";
  } catch {
    return "auto";
  }
}

/* ---- Play Store app (Trusted Web Activity) ---- */

const TWA_KEY = "pos.twa";
/**
 * True inside the Android app built from android/twa-manifest.json. Chrome opens it with an `android-app://` referrer
 * (and the start URL carries `?source=twa`); remembered for the visit, because both are gone after the first screen.
 * Session storage, not local storage: the same phone can also have the app installed from Chrome, which shares it.
 */
export function isTwa(): boolean {
  if (typeof document === "undefined") return false;
  try {
    if (sessionStorage.getItem(TWA_KEY) === "1") return true;
    const yes =
      document.referrer.startsWith("android-app://") ||
      new URLSearchParams(location.search).get("source") === "twa";
    if (yes) sessionStorage.setItem(TWA_KEY, "1");
    return yes;
  } catch {
    return document.referrer.startsWith("android-app://");
  }
}

/** Whether the bars should be hidden right now: only when Hide was chosen. */
export function getImmersive(): boolean {
  return immersiveSupported() && getImmersivePref() === "on";
}

async function enter() {
  if (document.fullscreenElement) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    /* not allowed right now: tried again on the next tap */
  }
}

let armed = false;
function arm() {
  if (armed) return;
  armed = true;
  const onTap = () => {
    if (!getImmersive()) return;
    void enter();
  };
  addEventListener("pointerup", onTap, { passive: true });
}

/** Re-evaluates the mode (after a new preference). */
export function refreshImmersive() {
  if (!immersiveSupported()) return;
  const on = getImmersive();
  root().dataset.immersive = on ? "on" : "off";
  if (on) arm();
  else if (document.fullscreenElement)
    void document.exitFullscreen().catch(() => {});
}

export function setImmersivePref(p: ImmersivePref) {
  try {
    localStorage.setItem(KEY, p);
  } catch {
    /* storage blocked: this visit only */
  }
  refreshImmersive();
  // A Settings tap is a user gesture, so the bars can go away at once.
  if (getImmersive()) void enter();
}

/** Called once at start-up. */
export function initChrome() {
  if (isStandalone()) root().dataset.standalone = "";
  if (isTwa()) root().dataset.twa = "";
  refreshImmersive();
  syncSystemBars();
  const resync = () => requestAnimationFrame(syncSystemBars);
  // The phone's dark mode changed while the theme is Auto.
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.(
    "change",
    resync,
  );
  // An installed app that sat in the background while the phone's theme changed may not get the event above;
  // coming back to the foreground catches up.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") resync();
  });
}
