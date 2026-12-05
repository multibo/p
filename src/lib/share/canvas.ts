/** Drawing helpers shared by the shareable PNG cards (QR invite card, UPI payment card). */
import qrcode from "qrcode-generator";

export const FONT = `"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
export const C = {
  bg: "#f2f2f7",
  card: "#ffffff",
  ink: "#111114",
  label: "#6e6e73",
  brand: "#4b2c8f",
  brandDeep: "#2b1f63",
  coral: "#ff8466",
  tint: "#f4f0ff",
};

export function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function loadFonts() {
  try {
    await Promise.all([
      document.fonts.load(`700 20px ${FONT}`),
      document.fonts.load(`400 20px ${FONT}`),
    ]);
  } catch {
    /* system font it is */
  }
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The text, shortened with "…" until it fits in `max` pixels. */
export function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max)
    t = t.slice(0, -1);
  return `${t}…`;
}

/** A QR code of `text`, `size` pixels square, top-left at (x, y). */
export function drawQr(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  level: "L" | "M" | "Q" | "H" = "Q",
) {
  const q = qrcode(0, level);
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const cell = size / n;
  ctx.fillStyle = C.ink;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (q.isDark(r, c))
        ctx.fillRect(x + c * cell, y + r * cell, cell + 0.3, cell + 0.3);
}

export function canvasToPng(
  canvas: HTMLCanvasElement,
  name: string,
): Promise<File> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => {
      if (!blob) reject(new Error("Couldn't draw the card"));
      else resolve(new File([blob], name, { type: "image/png" }));
    }, "image/png"),
  );
}
