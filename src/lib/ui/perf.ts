import { lastPress, play, type SoundName } from "./sound";

/** Chooses "lite" rendering (no live blur) on phones that would struggle with it. */
export type PerfPref = "auto" | "lite" | "full";
export function getPerfPref(): PerfPref {
  try {
    const v = localStorage.getItem("pos.perf");
    return v === "lite" || v === "full" ? v : "auto";
  } catch {
    return "auto";
  }
}
function isLowEnd() {
  const n = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  const cores = n.hardwareConcurrency ?? 8;
  const mem = n.deviceMemory ?? 8;
  return cores <= 4 || mem <= 3 || !!n.connection?.saveData;
}
export function applyPerf(pref = getPerfPref()) {
  const lite = pref === "lite" || (pref === "auto" && isLowEnd());
  document.documentElement.dataset.perf = lite ? "lite" : "full";
}
export function setPerfPref(p: PerfPref) {
  try {
    localStorage.setItem("pos.perf", p);
  } catch {
    /* storage blocked: applies for this visit only */
  }
  applyPerf(p);
}
/**
 * Feedback for an action: a short vibration on Android (iOS Safari ignores it) and the matching UI sound
 * (lib/ui/sound.ts, when sounds are on). "tap" for presses, "nav" for tabs and segmented controls, "success" for a save,
 * "money" when rent comes in (a confirmed or recorded payment, a sent "I have paid"; it adds the confetti burst),
 * "warn" for a rejection or an error.
 */
const HAPTICS: Record<FeedbackKind, number | number[]> = {
  tap: 8,
  nav: 6,
  toggleOn: 10,
  toggleOff: 6,
  open: 0,
  close: 0,
  notify: 0,
  success: [12, 60, 22],
  money: [14, 50, 14, 50, 28],
  warn: [30, 40, 30],
};
export type FeedbackKind = SoundName;
export function haptic(kind: FeedbackKind = "tap") {
  const pattern = HAPTICS[kind] ?? 0;
  if (pattern && "vibrate" in navigator)
    try {
      navigator.vibrate(pattern);
    } catch {
      /* not supported */
    }
  play(kind);
  if (kind === "money")
    void import("./celebrate").then((m) => m.burst(lastPress()));
}

/** True when motion is reduced, in the phone's settings or in pOS's own Display settings. */
export function motionReduced(): boolean {
  return (
    document.documentElement.dataset.motion === "reduce" ||
    (typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}
