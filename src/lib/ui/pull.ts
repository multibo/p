/**
 * Pull to refresh on touch screens, with a rubber-band feel: the content follows the finger with growing resistance,
 * a round indicator drops in from the top, and letting go past the line refreshes everything on screen
 * (`refreshOnScreen` in lib/api.ts) before the content springs back.
 *
 * Live sync (lib/sync/liveSync.ts) already keeps screens current by itself; this is the familiar gesture for "check
 * right now", and the only one an installed app has, since `overscroll-behavior-y: none` (styles/base.css) turns off
 * the browser's own pull-to-reload. It only runs on top-level tab screens, never while a sheet, quick search, the
 * tour or a photo is open, and never from inside a list that is itself scrolled. Styles: styles/interactions.css.
 *
 * Everything moves through two CSS variables on <html> (`--pull` in px and `--pull-p` from 0 to 1), written once per
 * frame, so dragging never re-renders React.
 */
import { useEffect } from "react";
import { refreshOnScreen } from "../api";
import { haptic } from "./perf";

/** Furthest the content can travel, however far the finger goes. */
const MAX = 140;
/** Travel needed before letting go refreshes. */
const TRIGGER = 70;
/** Where the content rests while the refresh runs. */
const HOLD = 54;
/** The spinner shows at least this long, so a fast refresh still reads as one. */
const MIN_SPIN_MS = 600;
const SETTLE_MS = 480;

const BLOCKERS = ".sheet-root, .qs-root, .tour-root, .lightbox";
const NO_START =
  "input, textarea, select, [contenteditable='true'], .tabbar, .fab, .bulk-bar, .composer, .seg";

/** Rubber band: 1:1 at first, then ever stiffer, never past MAX. */
const rubber = (dy: number) => MAX * (1 - 1 / ((dy * 0.9) / MAX + 1));

function scrolledAncestor(el: Element | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollTop > 0 && n.scrollHeight > n.clientHeight) return true;
  }
  return false;
}

function indicator(): HTMLElement {
  let el = document.querySelector<HTMLElement>(".ptr");
  if (el) return el;
  el = document.createElement("div");
  el.className = "ptr";
  el.setAttribute("aria-hidden", "true");
  // Static markup only (an arrow and a ring); nothing from the page goes in here.
  el.innerHTML =
    '<svg class="ptr-arrow" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" ' +
    'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg>' +
    '<span class="ptr-ring"></span>';
  document.body.append(el);
  return el;
}

export function usePullToRefresh(enabled: boolean) {
  useEffect(() => {
    if (
      !enabled ||
      typeof window === "undefined" ||
      !("ontouchstart" in window)
    )
      return;
    const root = document.documentElement;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let locked = false;
    let armed = false;
    let busy = false;
    let frame = 0;
    let dist = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const paint = () => {
      frame = 0;
      root.style.setProperty("--pull", `${dist.toFixed(1)}px`);
      root.style.setProperty(
        "--pull-p",
        Math.min(1, dist / TRIGGER).toFixed(3),
      );
    };
    const set = (d: number) => {
      dist = d;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const settle = () => {
      root.dataset.pull = "settling";
      set(0);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (root.dataset.pull !== "settling") return;
        delete root.dataset.pull;
        root.style.removeProperty("--pull");
        root.style.removeProperty("--pull-p");
      }, SETTLE_MS);
    };

    const onStart = (e: TouchEvent) => {
      if (busy || e.touches.length !== 1 || window.scrollY > 0) return;
      const target = e.target as Element | null;
      if (
        document.querySelector(BLOCKERS) ||
        target?.closest(NO_START) ||
        scrolledAncestor(target)
      )
        return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
      locked = false;
      armed = false;
    };
    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!locked) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        // Sideways swipes (chips, segmented rows) and upward scrolls are not pulls.
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) || window.scrollY > 0) {
          tracking = false;
          return;
        }
        locked = true;
        clearTimeout(settleTimer);
        indicator();
        root.dataset.pull = "pulling";
      }
      const d = rubber(Math.max(0, dy));
      if (d >= TRIGGER !== armed) {
        armed = d >= TRIGGER;
        root.toggleAttribute("data-pull-armed", armed);
        if (armed) haptic("nav");
      }
      set(d);
    };
    const onEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (!locked) return;
      root.removeAttribute("data-pull-armed");
      if (!armed) return settle();
      busy = true;
      root.dataset.pull = "refreshing";
      set(HOLD);
      haptic("tap");
      const minimum = new Promise((r) => setTimeout(r, MIN_SPIN_MS));
      void Promise.all([
        refreshOnScreen().catch(() => undefined),
        minimum,
      ]).then(() => {
        busy = false;
        settle();
      });
    };

    addEventListener("touchstart", onStart, { passive: true });
    addEventListener("touchmove", onMove, { passive: true });
    addEventListener("touchend", onEnd, { passive: true });
    addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      removeEventListener("touchstart", onStart);
      removeEventListener("touchmove", onMove);
      removeEventListener("touchend", onEnd);
      removeEventListener("touchcancel", onEnd);
      cancelAnimationFrame(frame);
      clearTimeout(settleTimer);
      delete root.dataset.pull;
      root.removeAttribute("data-pull-armed");
      root.style.removeProperty("--pull");
      root.style.removeProperty("--pull-p");
    };
  }, [enabled]);
}
