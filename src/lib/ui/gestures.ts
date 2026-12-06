/*
 * Smart gestures: the touch shortcuts that make pOS feel like a native app.
 *
 *   Edge swipe back   Drag from the left edge of a pushed screen (tenant, request, settings…) to go back. The screen
 *                     follows the finger; letting go past a third of the width (or with a flick) goes back. It presses
 *                     the screen's own Back button, so a screen with a fixed back target still goes there.
 *   Swipe tabs        A firm sideways swipe on a tab screen moves to the next or previous tab.
 *   Row swipes        Rows with quick actions (Rent, Tenants) slide to reveal them (components/Swipeable.tsx).
 *   Long press        Holding a row opens all of its actions in a sheet (right click or the menu key on a computer).
 *
 * Each one can be switched off in Settings → Gestures; the choice is saved on this device. Everything moves through
 * CSS variables on <html> (`--edge`, `--tab-drag`), written once per frame, so dragging never re-renders React.
 * Styles: styles/interactions.css.
 */
import { useEffect, useSyncExternalStore } from "react";
import { haptic, motionReduced } from "./perf";
import { setNavIntent } from "./motion";

export interface GesturePrefs {
  edgeBack: boolean;
  tabSwipe: boolean;
  rowSwipe: boolean;
  longPress: boolean;
}
const KEY = "pos.gestures.v1";
const DEFAULTS: GesturePrefs = {
  edgeBack: true,
  tabSwipe: true,
  rowSwipe: true,
  longPress: true,
};

function read(): GesturePrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    return {
      ...DEFAULTS,
      ...(v && typeof v === "object" ? pickBooleans(v) : {}),
    };
  } catch {
    return DEFAULTS;
  }
}
function pickBooleans(v: Record<string, unknown>): Partial<GesturePrefs> {
  const out: Partial<GesturePrefs> = {};
  for (const k of Object.keys(DEFAULTS) as (keyof GesturePrefs)[])
    if (typeof v[k] === "boolean") out[k] = v[k];
  return out;
}

let prefs: GesturePrefs = typeof window === "undefined" ? DEFAULTS : read();
const listeners = new Set<() => void>();

export const getGestures = () => prefs;
export function setGestures(patch: Partial<GesturePrefs>): GesturePrefs {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* storage blocked: applies for this visit only */
  }
  listeners.forEach((l) => l());
  return prefs;
}
export function useGestures(): GesturePrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => prefs,
    () => prefs,
  );
}

/* ---------- shared helpers ---------- */

/** Anything open on top of the screen: gestures on the page underneath stay still. */
const BLOCKERS = ".sheet-root, .qs-root, .tour-root, .lightbox, .row-menu-root";
/** Places where a sideways drag already means something else. */
const NO_TAB_SWIPE =
  "input, textarea, select, [contenteditable='true'], .tabbar, .fab, .bulk-bar, .composer, .seg, .chips, [data-swipe-row], .qr, canvas, video, [data-no-swipe]";

export const isTouchDevice = () =>
  typeof window !== "undefined" &&
  ("ontouchstart" in window || navigator.maxTouchPoints > 0);

function isStandalone() {
  return (
    matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}
/** iOS Safari (not the installed app) has its own edge swipe back; doing it twice would go back two screens. */
function browserOwnsEdgeSwipe() {
  const ios =
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
  return ios && !isStandalone();
}

/** True when `el` or a parent scrolls sideways (a row of chips, a wide table). */
export function inHorizontalScroller(el: Element | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2) {
      const o = getComputedStyle(n).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
  }
  return false;
}

/** Writes a px variable (and its 0–1 progress, `<name>-p`, for CSS that can't divide lengths) once per frame. */
function rafSetter(name: string, full: number) {
  const root = document.documentElement;
  let frame = 0;
  let value = 0;
  const paint = () => {
    frame = 0;
    root.style.setProperty(name, `${value.toFixed(1)}px`);
    root.style.setProperty(
      `${name}-p`,
      Math.min(1, Math.abs(value) / full).toFixed(3),
    );
  };
  return {
    set(v: number) {
      value = v;
      if (!frame) frame = requestAnimationFrame(paint);
    },
    clear() {
      cancelAnimationFrame(frame);
      frame = 0;
      root.style.removeProperty(name);
      root.style.removeProperty(`${name}-p`);
    },
  };
}

/* ---------- edge swipe back ---------- */

const EDGE = 26;

/** The current screen's Back button (Page marks it with data-back). */
const backButton = () =>
  document.querySelector<HTMLButtonElement>(".page [data-back]");

export function useEdgeSwipeBack() {
  const { edgeBack } = useGestures();
  useEffect(() => {
    if (!edgeBack || !isTouchDevice() || browserOwnsEdgeSwipe()) return;
    const root = document.documentElement;
    const edge = rafSetter("--edge", 90);
    let startX = 0,
      startY = 0,
      t0 = 0,
      dx = 0,
      tracking = false,
      locked = false,
      armed = false,
      timer: ReturnType<typeof setTimeout> | undefined;

    const reset = () => {
      delete root.dataset.edge;
      root.removeAttribute("data-edge-armed");
      edge.clear();
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const x = e.touches[0].clientX;
      if (x > EDGE || document.querySelector(BLOCKERS) || !backButton()) return;
      startX = x;
      startY = e.touches[0].clientY;
      t0 = performance.now();
      dx = 0;
      tracking = true;
      locked = false;
      armed = false;
    };
    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const mx = e.touches[0].clientX - startX;
      const my = e.touches[0].clientY - startY;
      if (!locked) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
        if (mx <= 0 || Math.abs(my) > Math.abs(mx)) {
          tracking = false;
          return;
        }
        locked = true;
        clearTimeout(timer);
        root.dataset.edge = "dragging";
      }
      if (e.cancelable) e.preventDefault();
      dx = Math.max(0, mx);
      const w = window.innerWidth;
      const nowArmed = dx > w * 0.33;
      if (nowArmed !== armed) {
        armed = nowArmed;
        root.toggleAttribute("data-edge-armed", armed);
        if (armed) haptic("nav");
      }
      edge.set(dx);
    };
    const onEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (!locked) return;
      const v = dx / Math.max(1, performance.now() - t0);
      const go = armed || (v > 0.6 && dx > 50);
      root.dataset.edge = "settling";
      root.removeAttribute("data-edge-armed");
      const w = window.innerWidth;
      edge.set(go ? w : 0);
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          if (go) {
            haptic("nav");
            // The screen has already left with the finger: the one underneath just appears (lib/ui/motion.ts).
            setNavIntent("swiped");
            backButton()?.click();
          }
          // The next screen animates in by itself; clear on the frame after the route change.
          requestAnimationFrame(reset);
        },
        motionReduced() ? 0 : go ? 200 : 320,
      );
    };

    addEventListener("touchstart", onStart, { passive: true });
    addEventListener("touchmove", onMove, { passive: false });
    addEventListener("touchend", onEnd, { passive: true });
    addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      removeEventListener("touchstart", onStart);
      removeEventListener("touchmove", onMove);
      removeEventListener("touchend", onEnd);
      removeEventListener("touchcancel", onEnd);
      clearTimeout(timer);
      reset();
    };
  }, [edgeBack]);
}

/* ---------- swipe between tabs ---------- */

/** How far the content leans while swiping, at most. */
const LEAN = 46;
const lean = (dx: number) =>
  Math.sign(dx) * LEAN * (1 - 1 / (Math.abs(dx) / 160 + 1));

/**
 * `tabs` are the tab paths in order; `current` is the active index (-1 off the tab screens). `go` navigates.
 */
export function useTabSwipe(
  enabled: boolean,
  tabs: string[],
  current: number,
  go: (to: string) => void,
) {
  const { tabSwipe } = useGestures();
  const key = tabs.join("|");
  useEffect(() => {
    if (!enabled || !tabSwipe || current < 0 || !isTouchDevice()) return;
    const root = document.documentElement;
    const drag = rafSetter("--tab-drag", LEAN);
    let startX = 0,
      startY = 0,
      t0 = 0,
      dx = 0,
      tracking = false,
      locked = false,
      end = false,
      timer: ReturnType<typeof setTimeout> | undefined;

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const x = e.touches[0].clientX;
      const target = e.target as Element | null;
      // Leave the screen edges to the system's own back gesture.
      if (x < EDGE + 6 || x > window.innerWidth - EDGE - 6) return;
      if (
        document.querySelector(BLOCKERS) ||
        target?.closest(NO_TAB_SWIPE) ||
        inHorizontalScroller(target)
      )
        return;
      if (document.documentElement.dataset.pull) return;
      startX = x;
      startY = e.touches[0].clientY;
      t0 = performance.now();
      dx = 0;
      tracking = true;
      locked = false;
    };
    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const mx = e.touches[0].clientX - startX;
      const my = e.touches[0].clientY - startY;
      if (!locked) {
        if (Math.abs(mx) < 14 && Math.abs(my) < 14) return;
        // Clearly sideways, or it is a scroll.
        if (Math.abs(mx) < Math.abs(my) * 1.8) {
          tracking = false;
          return;
        }
        // No tab beyond the first or last one: the content only gives a little, like a scroll view at its end.
        const next = current + (mx < 0 ? 1 : -1);
        end = next < 0 || next >= tabs.length;
        locked = true;
        clearTimeout(timer);
        root.dataset.tabDrag = end ? "end" : mx < 0 ? "next" : "prev";
      }
      dx = mx;
      drag.set(end ? lean(dx) * 0.3 : lean(dx));
    };
    const onEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (!locked) return;
      const v = Math.abs(dx) / Math.max(1, performance.now() - t0);
      const next = current + (dx < 0 ? 1 : -1);
      const go_ =
        !end &&
        next >= 0 &&
        next < tabs.length &&
        (Math.abs(dx) > 96 || (v > 0.55 && Math.abs(dx) > 48));
      root.dataset.tabDrag = "settling";
      drag.set(0);
      clearTimeout(timer);
      timer = setTimeout(() => {
        delete root.dataset.tabDrag;
        drag.clear();
      }, 300);
      if (go_) {
        haptic("nav");
        setNavIntent(dx < 0 ? "tab-next" : "tab-prev");
        go(tabs[next]);
      }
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
      clearTimeout(timer);
      delete root.dataset.tabDrag;
      drag.clear();
    };
  }, [enabled, tabSwipe, key, current, go]); // eslint-disable-line react-hooks/exhaustive-deps
}
