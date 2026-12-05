/**
 * Draws a rent receipt as a PNG image, in the same look as the public verify page (paper card with torn edges, big
 * amount, PAID stamp, details, QR code to check it). Used to send a receipt as a picture on WhatsApp, where a photo
 * shows up right in the chat while a PDF has to be opened first.
 *
 * Everything is drawn on a canvas in the browser from the receipt data the API already sends
 * (`/api/payments/:id/receipt.json`), so it costs the server nothing and works with the same data as the PDF.
 */
import qrcode from "qrcode-generator";
import type { ReceiptModel } from "../../../shared/pdf/models";
import { dateLabel, monthLabel, rupees } from "../format";

const W = 540; // layout width in CSS pixels; drawn at 2x for a sharp image on phones
const SCALE = 2;
const PAD = 22; // space around the paper
const IN = 26; // padding inside the paper
const FONT = `"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

const C = {
  bg: "#f2f2f7",
  paper: "#ffffff",
  ink: "#111114",
  label: "#6e6e73",
  faint: "#c7c7cc",
  brand: "#4b2c8f",
  brand2: "#ff8466",
  green: "#18772f",
  greenTint: "#e6f6ea",
  red: "#c4281c",
  redTint: "#fdeceb",
  orange: "#b25000",
};

const METHODS: Record<string, string> = {
  upi: "UPI",
  cash: "Cash",
  bank: "Bank transfer",
};

type Row = { label: string; value: string; bold?: boolean; color?: string };

function rowsOf(m: ReceiptModel): Row[] {
  const multi = m.monthTo && m.monthTo !== m.month;
  const span = multi
    ? `${monthLabel(m.month)} – ${monthLabel(m.monthTo!)}`
    : monthLabel(m.month, true);
  const rows: Row[] = [
    { label: "Received from", value: m.tenantName, bold: true },
    { label: "Rent for", value: span },
    {
      label: "Premises",
      value: [m.unitLabel, m.propertyName].filter(Boolean).join(", "),
    },
    {
      label: "Paid on",
      value: `${dateLabel(m.paidOn, true)} · ${METHODS[m.method] ?? m.method}`,
    },
  ];
  if (m.utr) rows.push({ label: "Reference", value: m.utr });
  if (m.lines && m.lines.length > 1)
    for (const l of m.lines)
      rows.push({
        label: `  ${monthLabel(l.month, true)}`,
        value: rupees(l.applied),
        color: C.label,
      });
  if (!m.voided && m.balance > 0)
    rows.push({
      label: "Still due",
      value: rupees(m.balance),
      color: C.orange,
    });
  if (m.ownerName) rows.push({ label: "Landlord", value: m.ownerName });
  return rows;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(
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

/** Shortens `text` with an ellipsis so it fits in `max` pixels. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max)
    t = t.slice(0, -1);
  return `${t}…`;
}

/** Paper outline with a zig-zag ("torn") top and bottom edge. */
function paperPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const tooth = 9;
  const n = Math.round(w / (tooth * 2));
  const step = w / n;
  ctx.beginPath();
  ctx.moveTo(x, y + tooth);
  for (let i = 0; i < n; i++) {
    ctx.lineTo(x + i * step + step / 2, y);
    ctx.lineTo(x + (i + 1) * step, y + tooth);
  }
  ctx.lineTo(x + w, y + h - tooth);
  for (let i = n; i > 0; i--) {
    ctx.lineTo(x + i * step - step / 2, y + h);
    ctx.lineTo(x + (i - 1) * step, y + h - tooth);
  }
  ctx.closePath();
}

function divider(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
) {
  ctx.save();
  ctx.strokeStyle = C.faint;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 10, y + 0.5);
  ctx.lineTo(x + w - 10, y + 0.5);
  ctx.stroke();
  ctx.restore();
  // Punched notches on both sides, like the verify page.
  ctx.fillStyle = C.bg;
  for (const cx of [x, x + w]) {
    ctx.beginPath();
    ctx.arc(cx, y, 9, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawQr(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
) {
  const q = qrcode(0, "M");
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

/** The receipt as a PNG file, ready for the share sheet or a download. */
export async function renderReceiptImage(m: ReceiptModel): Promise<File> {
  // The app font is loaded lazily by the browser; make sure the canvas gets it rather than a fallback.
  try {
    await Promise.all([
      document.fonts.load(`700 20px ${FONT}`),
      document.fonts.load(`400 20px ${FONT}`),
    ]);
  } catch {
    /* system font it is */
  }
  const logo = await loadImage("/icons/icon-192.png");
  const rows = rowsOf(m);

  const paperW = W - PAD * 2;
  const headerH = 92;
  const amountH = 168;
  const rowH = 34;
  const rowsH = 18 + rows.length * rowH + 10;
  const footH = m.verifyUrl ? 132 : 64;
  const paperH = headerH + amountH + rowsH + footH;
  const H = PAD * 2 + paperH + 34;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas isn't available");
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = "alphabetic";

  // Background
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);

  // Paper with a soft shadow
  const px = PAD;
  const py = PAD;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.10)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = C.paper;
  paperPath(ctx, px, py, paperW, paperH);
  ctx.fill();
  ctx.restore();

  const left = px + IN;
  const right = px + paperW - IN;
  let y = py + 26;

  // Header: logo, brand, number
  if (logo) {
    ctx.save();
    roundRect(ctx, left, y, 44, 44, 11);
    ctx.clip();
    ctx.drawImage(logo, left, y, 44, 44);
    ctx.restore();
  }
  ctx.textAlign = "left";
  ctx.fillStyle = C.brand;
  ctx.font = `700 22px ${FONT}`;
  ctx.fillText("pOS", left + 56, y + 20);
  ctx.fillStyle = C.label;
  ctx.font = `600 12px ${FONT}`;
  ctx.letterSpacing = "1.5px";
  ctx.fillText("RENT RECEIPT", left + 56, y + 39);
  ctx.letterSpacing = "0px";

  ctx.textAlign = "right";
  ctx.fillStyle = C.ink;
  ctx.font = `700 17px ${FONT}`;
  ctx.fillText(fit(ctx, `No. ${m.number}`, 220), right, y + 18);
  ctx.fillStyle = C.label;
  ctx.font = `400 13.5px ${FONT}`;
  ctx.fillText(`Issued ${dateLabel(m.issuedOn, true)}`, right, y + 38);

  y = py + headerH;
  divider(ctx, px, y, paperW);

  // Amount and stamp
  const mid = px + paperW / 2;
  ctx.textAlign = "center";
  ctx.fillStyle = C.label;
  ctx.font = `600 13px ${FONT}`;
  ctx.letterSpacing = "1.5px";
  ctx.fillText("AMOUNT RECEIVED", mid, y + 38);
  ctx.letterSpacing = "0px";
  ctx.fillStyle = m.voided ? C.label : C.ink;
  ctx.font = `800 54px ${FONT}`;
  ctx.fillText(rupees(m.amount), mid, y + 100);
  if (m.voided) {
    const tw = ctx.measureText(rupees(m.amount)).width;
    ctx.fillRect(mid - tw / 2 - 6, y + 82, tw + 12, 3);
  }
  const stamp = m.voided ? "VOID" : "PAID";
  ctx.font = `800 14px ${FONT}`;
  ctx.letterSpacing = "2px";
  const sw = ctx.measureText(stamp).width + 40;
  roundRect(ctx, mid - sw / 2, y + 116, sw, 30, 15);
  ctx.fillStyle = m.voided ? C.redTint : C.greenTint;
  ctx.fill();
  ctx.strokeStyle = m.voided ? C.red : C.green;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = m.voided ? C.red : C.green;
  ctx.fillText(stamp, mid + 1, y + 136);
  ctx.letterSpacing = "0px";

  y += amountH;
  divider(ctx, px, y, paperW);

  // Details
  y += 18;
  for (const r of rows) {
    y += rowH;
    ctx.textAlign = "left";
    ctx.fillStyle = r.color ?? C.label;
    ctx.font = `400 16px ${FONT}`;
    ctx.fillText(r.label, left, y - 10);
    const lw = ctx.measureText(r.label).width;
    ctx.textAlign = "right";
    ctx.fillStyle = r.color ?? C.ink;
    ctx.font = `${r.bold ? 700 : 400} 16px ${FONT}`;
    ctx.fillText(fit(ctx, r.value, right - left - lw - 24), right, y - 10);
  }
  y += 10;
  divider(ctx, px, y, paperW);

  // Footer: how to check it
  if (m.verifyUrl) {
    const qs = 92;
    drawQr(ctx, m.verifyUrl, right - qs, y + 20, qs);
    ctx.textAlign = "left";
    ctx.fillStyle = C.ink;
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText(
      m.voided ? "This receipt was voided" : "Genuine pOS receipt",
      left,
      y + 46,
    );
    ctx.fillStyle = C.label;
    ctx.font = `400 13.5px ${FONT}`;
    ctx.fillText("Scan the code to check it against", left, y + 70);
    ctx.fillText("the landlord's rent ledger.", left, y + 89);
    let host = "";
    try {
      host = new URL(m.verifyUrl).host;
    } catch {
      /* no host line */
    }
    if (host) {
      ctx.fillStyle = C.brand;
      ctx.font = `500 13px ${FONT}`;
      ctx.fillText(
        fit(ctx, `${host}/verify`, right - left - qs - 20),
        left,
        y + 110,
      );
    }
  } else {
    ctx.textAlign = "center";
    ctx.fillStyle = C.label;
    ctx.font = `400 14px ${FONT}`;
    ctx.fillText("Issued with pOS", mid, y + 38);
  }

  // Caption under the paper
  ctx.textAlign = "center";
  ctx.fillStyle = C.label;
  ctx.font = `400 12px ${FONT}`;
  ctx.fillText(
    fit(
      ctx,
      [m.propertyName, m.address].filter(Boolean).join(" · ") ||
        "pOS rent receipt",
      W - PAD * 2,
    ),
    W / 2,
    H - 20,
  );

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("Couldn't draw the receipt image");
  return new File([blob], `${m.number || "receipt"}.png`, {
    type: "image/png",
  });
}
