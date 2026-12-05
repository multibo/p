/*
 * The "rent came in" moment: a short burst of confetti and ₹ coins from the button that was pressed. Drawn on one
 * temporary canvas (no DOM nodes per particle), it removes itself after about 1.6 s. Skipped when motion is reduced,
 * in the phone's settings or in pOS's own Display settings, and lighter in Lite mode.
 */
import { motionReduced } from "./perf";

const COLORS = [
  "#34c759",
  "#30d158",
  "#0a84ff",
  "#ffcc00",
  "#ff9500",
  "#bf5af2",
  "#ff2d55",
  "#64d2ff",
];

interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  vr: number;
  w: number;
  h: number;
  color: string;
  coin: boolean;
  wobble: number;
}

export function burst(at?: { x: number; y: number }) {
  if (typeof document === "undefined" || motionReduced()) return;
  const lite = document.documentElement.dataset.perf === "lite";
  const W = window.innerWidth;
  const H = window.innerHeight;
  const from = at ?? { x: W / 2, y: H * 0.7 };
  // A press near the bottom (a sheet's button) still sends the burst up into view.
  const ox = Math.min(W - 24, Math.max(24, from.x));
  const oy = Math.min(H - 40, Math.max(80, from.y));

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.className = "celebrate-canvas";
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  document.body.appendChild(canvas);
  const g = canvas.getContext("2d");
  if (!g) return canvas.remove();
  g.scale(dpr, dpr);

  const count = lite ? 34 : 80;
  const bits: Bit[] = Array.from({ length: count }, (_, i) => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.95;
    const speed = 7 + Math.random() * 9;
    const coin = i % 7 === 0;
    return {
      x: ox,
      y: oy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
      w: coin ? 18 : 6 + Math.random() * 6,
      h: coin ? 18 : 9 + Math.random() * 8,
      color: COLORS[i % COLORS.length],
      coin,
      wobble: Math.random() * 10,
    };
  });

  const start = performance.now();
  const LIFE = 1600;
  let last = start;
  const frame = (now: number) => {
    const t = now - start;
    const k = Math.min(2.5, (now - last) / 16.7);
    last = now;
    g.clearRect(0, 0, W, H);
    const fade =
      t > LIFE * 0.65 ? Math.max(0, 1 - (t - LIFE * 0.65) / (LIFE * 0.35)) : 1;
    g.globalAlpha = fade;
    for (const b of bits) {
      b.vy += 0.32 * k;
      b.vx *= 0.985 ** k;
      b.vy *= 0.985 ** k;
      b.x += (b.vx + Math.sin(t / 140 + b.wobble) * 0.6) * k;
      b.y += b.vy * k;
      b.r += b.vr * k;
      g.save();
      g.translate(b.x, b.y);
      if (b.coin) {
        // A gold ₹ coin that flips as it falls.
        g.scale(Math.cos(b.r * 2), 1);
        g.fillStyle = "#ffcc00";
        g.beginPath();
        g.arc(0, 0, b.w / 2, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#b07800";
        g.font = "700 12px system-ui, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText("₹", 0, 1);
      } else {
        g.rotate(b.r);
        g.scale(1, Math.cos(b.r * 1.7));
        g.fillStyle = b.color;
        g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      }
      g.restore();
    }
    if (t < LIFE) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
