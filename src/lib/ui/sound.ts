/*
 * UI sounds, synthesised with the Web Audio API: no audio files to download or cache, and every sound is a few
 * milliseconds of oscillators and filtered noise. The preference lives on this device (`pos.sound`), like the display
 * settings, and Settings → Display & accessibility → Sounds changes it.
 *
 *  - Nothing plays until the person has interacted with the page (browsers block audio before that anyway).
 *  - On iOS/iPadOS the audio session is "ambient": sounds follow the silent switch and never pause the person's music.
 *  - Nothing plays while the app is in the background.
 *  - A tap sound is cut short when a more specific sound (a toggle, a chime) starts right after it, so the global
 *    click sound never muddies the sound that belongs to the action.
 */

export type SoundName =
  | "tap"
  | "nav"
  | "toggleOn"
  | "toggleOff"
  | "open"
  | "close"
  | "success"
  | "money"
  | "warn"
  | "notify";

export type SoundVolume = "soft" | "medium" | "loud";
export interface SoundPrefs {
  on: boolean;
  volume: SoundVolume;
}

const KEY = "pos.sound";
const LEVEL: Record<SoundVolume, number> = {
  soft: 0.45,
  medium: 0.8,
  loud: 1.25,
};

export function getSound(): SoundPrefs {
  try {
    const raw = JSON.parse(
      localStorage.getItem(KEY) || "{}",
    ) as Partial<SoundPrefs>;
    return {
      on: raw.on !== false,
      volume:
        raw.volume === "soft" || raw.volume === "loud" ? raw.volume : "medium",
    };
  } catch {
    return { on: true, volume: "medium" };
  }
}

let prefs: SoundPrefs | null = null;
export function setSound(patch: Partial<SoundPrefs>): SoundPrefs {
  const next = { ...getSound(), ...patch };
  prefs = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: applies for this visit only */
  }
  if (master && ctx)
    master.gain.setTargetAtTime(
      LEVEL[next.volume] * 0.32,
      ctx.currentTime,
      0.02,
    );
  return next;
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const nav = navigator as Navigator & {
    userActivation?: { hasBeenActive: boolean };
    audioSession?: { type: string };
  };
  // Before the first tap the browser would refuse (and warn); skip quietly instead.
  if (nav.userActivation && !nav.userActivation.hasBeenActive) return null;
  if (!ctx) {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AC) return null;
    try {
      if (nav.audioSession) nav.audioSession.type = "ambient";
    } catch {
      /* older Safari */
    }
    ctx = new AC({ latencyHint: "interactive" });
    master = ctx.createGain();
    master.gain.value = LEVEL[(prefs ??= getSound()).volume] * 0.32;
    // A gentle compressor keeps layered sounds (a tap plus a chime) from clipping on phone speakers.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
  return ctx;
}

function noise(c: AudioContext): AudioBuffer {
  if (noiseBuf) return noiseBuf;
  noiseBuf = c.createBuffer(1, Math.floor(c.sampleRate * 0.4), c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

type Voice = { stop: (at?: number) => void };

/** One enveloped oscillator note. `glide` slides the pitch to that frequency over the note. */
function tone(
  c: AudioContext,
  out: AudioNode,
  o: {
    f: number;
    at?: number;
    dur: number;
    gain: number;
    type?: OscillatorType;
    glide?: number;
    attack?: number;
  },
): Voice {
  const t = c.currentTime + (o.at ?? 0);
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = o.type ?? "sine";
  osc.frequency.setValueAtTime(o.f, t);
  if (o.glide) osc.frequency.exponentialRampToValueAtTime(o.glide, t + o.dur);
  const a = o.attack ?? 0.004;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(o.gain, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  osc.connect(g).connect(out);
  osc.start(t);
  osc.stop(t + o.dur + 0.02);
  return {
    stop: (at = c.currentTime) => {
      g.gain.cancelScheduledValues(at);
      g.gain.setTargetAtTime(0.0001, at, 0.008);
    },
  };
}

/** A burst of band-passed noise: whooshes, the "ka" of ka-ching. */
function hiss(
  c: AudioContext,
  out: AudioNode,
  o: {
    at?: number;
    dur: number;
    gain: number;
    from: number;
    to: number;
    q?: number;
  },
): Voice {
  const t = c.currentTime + (o.at ?? 0);
  const src = c.createBufferSource();
  src.buffer = noise(c);
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = o.q ?? 1.2;
  bp.frequency.setValueAtTime(o.from, t);
  bp.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(o.gain, t + o.dur * 0.35);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  src.connect(bp).connect(g).connect(out);
  src.start(t);
  src.stop(t + o.dur + 0.02);
  return {
    stop: (at = c.currentTime) => {
      g.gain.cancelScheduledValues(at);
      g.gain.setTargetAtTime(0.0001, at, 0.008);
    },
  };
}

/** The sound kit. Each entry returns its voices so a tap can be cut short. */
const KIT: Record<SoundName, (c: AudioContext, o: AudioNode) => Voice[]> = {
  // A soft, woody click.
  tap: (c, o) => [
    tone(c, o, {
      f: 1750,
      glide: 900,
      dur: 0.035,
      gain: 0.32,
      type: "triangle",
      attack: 0.001,
    }),
    hiss(c, o, { dur: 0.018, gain: 0.08, from: 5000, to: 3000, q: 0.8 }),
  ],
  // The tab bar and segmented controls: a lighter, higher tick.
  nav: (c, o) => [
    tone(c, o, {
      f: 2300,
      glide: 1700,
      dur: 0.028,
      gain: 0.22,
      type: "triangle",
      attack: 0.001,
    }),
  ],
  toggleOn: (c, o) => [
    tone(c, o, { f: 720, dur: 0.06, gain: 0.26, type: "triangle" }),
    tone(c, o, { f: 1080, at: 0.05, dur: 0.08, gain: 0.24, type: "triangle" }),
  ],
  toggleOff: (c, o) => [
    tone(c, o, { f: 1000, dur: 0.06, gain: 0.22, type: "triangle" }),
    tone(c, o, { f: 640, at: 0.05, dur: 0.08, gain: 0.2, type: "triangle" }),
  ],
  // Sheets sliding up and away: airy whooshes.
  open: (c, o) => [
    hiss(c, o, { dur: 0.2, gain: 0.12, from: 500, to: 2600, q: 0.9 }),
    tone(c, o, { f: 380, glide: 620, dur: 0.14, gain: 0.06 }),
  ],
  close: (c, o) => [
    hiss(c, o, { dur: 0.16, gain: 0.1, from: 2400, to: 520, q: 0.9 }),
  ],
  // A two-note bell: done, saved, sent.
  success: (c, o) => [
    tone(c, o, { f: 1046.5, dur: 0.32, gain: 0.26 }),
    tone(c, o, { f: 2093, dur: 0.18, gain: 0.05 }),
    tone(c, o, { f: 1568, at: 0.09, dur: 0.5, gain: 0.28 }),
    tone(c, o, { f: 3136, at: 0.09, dur: 0.25, gain: 0.05 }),
  ],
  // Rent received: a cash-register "ka-ching" with a coin shimmer.
  money: (c, o) => [
    hiss(c, o, { dur: 0.07, gain: 0.22, from: 2200, to: 1400, q: 2 }),
    tone(c, o, { f: 1318.5, at: 0.06, dur: 0.22, gain: 0.2, type: "triangle" }),
    tone(c, o, { f: 2637, at: 0.1, dur: 0.7, gain: 0.24 }),
    tone(c, o, { f: 3520, at: 0.1, dur: 0.55, gain: 0.12 }),
    tone(c, o, { f: 5274, at: 0.12, dur: 0.35, gain: 0.05 }),
    tone(c, o, { f: 3951, at: 0.2, dur: 0.6, gain: 0.08 }),
  ],
  // Something went wrong: two low, soft descending notes (never a harsh buzzer).
  warn: (c, o) => [
    tone(c, o, { f: 392, dur: 0.14, gain: 0.26, type: "triangle" }),
    tone(c, o, { f: 294, at: 0.12, dur: 0.22, gain: 0.26, type: "triangle" }),
  ],
  notify: (c, o) => [
    tone(c, o, { f: 1318.5, dur: 0.28, gain: 0.2 }),
    tone(c, o, { f: 1975.5, at: 0.07, dur: 0.36, gain: 0.16 }),
  ],
};

let lastTap: { at: number; voices: Voice[] } | null = null;
const lastPlayed = new Map<SoundName, number>();

/** Plays a UI sound if sounds are on. Safe to call anywhere; it never throws. */
export function play(name: SoundName) {
  try {
    if (!(prefs ??= getSound()).on || document.hidden) return;
    const now = performance.now();
    // The same sound twice in a few milliseconds (a component's own call plus the global click sound) plays once.
    if (now - (lastPlayed.get(name) ?? -1e9) < 45) return;
    const c = audio();
    if (!c || !master) return;
    lastPlayed.set(name, now);
    if (name !== "tap" && lastTap && now - lastTap.at < 60)
      lastTap.voices.forEach((v) => v.stop());
    const voices = KIT[name](c, master);
    if (name === "tap") lastTap = { at: now, voices };
  } catch {
    /* audio unavailable: stay silent */
  }
}

/**
 * Every button, link and list row gets the soft tap sound, without touching each screen. Controls with their own
 * sound (tabs, switches, segmented controls) or marked `data-sound="off"` are skipped.
 */
let press: { x: number; y: number } | undefined;
/** Where the last press happened, so the rent confetti (lib/ui/celebrate.ts) comes out of the button that caused it. */
export const lastPress = () => press;

export function initSounds() {
  if (typeof document === "undefined") return;
  document.addEventListener(
    "pointerdown",
    (e) => {
      press = { x: e.clientX, y: e.clientY };
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "click",
    (e) => {
      const el = (e.target as Element | null)?.closest?.(
        "button, a[href], [role=button], summary",
      );
      if (!el || (el as HTMLButtonElement).disabled) return;
      if (el.closest('.tab, .seg, .toggle-row, [data-sound="off"]')) return;
      play("tap");
    },
    { capture: true, passive: true },
  );
}
