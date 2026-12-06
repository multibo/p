/*
 * Navigation motion and touch physics shared by the shell (styles/physics.css).
 *
 * Screens only animate their arrival (the screen being left is already gone), so the arrival has to say which way
 * the person went, the way iOS does:
 *
 *   push      a detail screen slides in from the right (Page `push`)
 *   back      Back, the phone's back button or browser back: the screen underneath returns from the left
 *   swiped    an edge swipe back already moved the screen away with the finger, so the next one just appears
 *   tab-next  a tab to the right (tap or swipe): the content glides in from the right
 *   tab-prev  a tab to the left: from the left
 *   fade      anything else (first load, a link from a card, a redirect)
 *
 * Whoever starts a navigation calls `setNavIntent` just before it; `Page` reads the intent when it mounts. An
 * intent is only good for a moment, so a stale one never colours a later, unrelated screen change.
 */

export type NavIntent = "back" | "swiped" | "tab-next" | "tab-prev";
export type Enter = "push" | "fade" | NavIntent;

/** Long enough to cover a lazily loaded screen arriving, short enough not to leak into the next navigation. */
const INTENT_MS = 1200;
let intent: { kind: NavIntent; at: number } | null = null;
let firstScreen = true;

export function setNavIntent(kind: NavIntent) {
  intent = { kind, at: performance.now() };
}

/** "swiped" is stronger than "back": the Back button the edge swipe presses must not undo it. */
export function setBackIntent() {
  if (intent?.kind === "swiped" && performance.now() - intent.at < INTENT_MS)
    return;
  setNavIntent("back");
}

/**
 * How a screen that is mounting now should arrive. `pop` is true when the router went back in history (the phone's
 * back button, browser back, `nav(-1)`).
 */
export function arrival(push: boolean, pop: boolean): Enter {
  const fresh =
    intent && performance.now() - intent.at < INTENT_MS ? intent.kind : null;
  if (firstScreen) {
    firstScreen = false;
    return "fade";
  }
  if (fresh) return fresh;
  if (pop) return "back";
  return push ? "push" : "fade";
}

/**
 * Release physics for drags. `track` keeps the last ~100ms of samples so the velocity at release is the finger's
 * speed at the end of the gesture, not its average over the whole drag (a slow drag finished with a flick should
 * still count as a flick).
 */
export function velocityTracker() {
  let samples: { v: number; t: number }[] = [];
  return {
    reset() {
      samples = [];
    },
    track(value: number) {
      const t = performance.now();
      samples.push({ v: value, t });
      while (samples.length > 2 && t - samples[0].t > 100) samples.shift();
    },
    /** px per ms, positive in the direction of increasing value. */
    velocity(): number {
      if (samples.length < 2) return 0;
      const a = samples[0];
      const b = samples[samples.length - 1];
      if (performance.now() - b.t > 80) return 0; // the finger stopped before lifting
      return (b.v - a.v) / Math.max(1, b.t - a.t);
    },
  };
}

/** iOS-style rubber band: 1:1 at first, ever stiffer, never past `limit`. */
export function rubberBand(d: number, limit: number, k = 0.55): number {
  const s = Math.sign(d);
  const a = Math.abs(d);
  return s * (1 - 1 / ((a * k) / limit + 1)) * limit;
}

/**
 * How long a release animation should run so it starts at the finger's speed: covering `distance` px when the
 * finger was moving at `velocity` px/ms, bounded so a slow release still finishes promptly.
 */
export function releaseDuration(
  distance: number,
  velocity: number,
  min = 180,
  max = 420,
): number {
  const v = Math.abs(velocity);
  if (v < 0.05) return max;
  // An ease-out curve starts at about twice its average speed.
  return Math.round(Math.min(max, Math.max(min, (Math.abs(distance) / v) * 2)));
}

/**
 * iOS only shows :active on a touched element when some touch listener is registered; without one, presses have no
 * visible response on iPhones. One passive no-op listener is enough.
 */
export function initTouchPress() {
  if (typeof document === "undefined") return;
  document.addEventListener("touchstart", () => {}, { passive: true });
}
