/*
 * Crisp QR codes for screens (the PDF builders draw their own in shared/pdf/qr.ts).
 *
 * Sharpness comes from three things:
 *  - each row's dark modules are merged into one rectangle, so there are no anti-aliased seams between neighbours;
 *  - a full 4-module quiet zone (what the QR spec asks for), so phone cameras lock on quickly even from a screen;
 *  - the on-screen size is snapped to a whole number of device pixels per module (`snapQrSize`), so modules never
 *    straddle pixel boundaries and blur.
 */

export const QR_QUIET = 4;

export interface QrMatrix {
  /** Modules per side, without the quiet zone. */
  count: number;
  /** SVG markup, viewBox including the quiet zone. */
  svg: string;
}

/** Builds the QR for `text` (generator loaded on demand so it stays out of the first-load bundle). */
export async function buildQr(
  text: string,
  level: "L" | "M" | "Q" | "H" = "M",
): Promise<QrMatrix> {
  const { default: qrcode } = await import("qrcode-generator");
  const q = qrcode(0, level);
  q.addData(text, "Byte");
  q.make();
  const n = q.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!q.isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && q.isDark(r, c)) c++;
      const len = c - start;
      d += `M${start} ${r}h${len}v1h-${len}z`;
    }
  }
  const side = n + QR_QUIET * 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-${QR_QUIET} -${QR_QUIET} ${side} ${side}" shape-rendering="crispEdges" aria-hidden="true"><rect x="-${QR_QUIET}" y="-${QR_QUIET}" width="${side}" height="${side}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
  return { count: n, svg };
}

/**
 * The largest CSS size not above `target` at which every module is a whole number of device pixels (at least 2, so
 * small codes stay readable). Falls back to `target` when the maths would make the code much smaller.
 */
export function snapQrSize(
  count: number,
  target: number,
  dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
): number {
  const side = count + QR_QUIET * 2;
  const perModule = Math.floor((target * dpr) / side);
  if (perModule < 2) return target;
  const snapped = (perModule * side) / dpr;
  return snapped >= target * 0.8 ? snapped : target;
}
