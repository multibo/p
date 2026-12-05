/**
 * "Request money" for one charge: a UPI payment card (PNG) with a QR of the `upi://pay` link for the exact amount and
 * rent note, plus a short message carrying the UPI ID and the link (src/lib/links.ts `upiRequestText`).
 *
 * Phones get the card and the message in the share sheet (WhatsApp is the next tap). Elsewhere the tenant's WhatsApp
 * chat opens with the message typed and the card on the clipboard, or downloaded when copying isn't allowed. Without a
 * phone number the message is copied.
 *
 * The tenant scans the card from their gallery in GPay/PhonePe/Paytm ("scan from gallery"), or taps the link where the
 * chat app allows it. UPI apps show the payee's bank-verified name before anything is paid.
 */
import { monthLabel, rupees } from "../format";
import { rentUpiNote, upiLink, upiRequestText, whatsappLink } from "../links";
import {
  C,
  FONT,
  canvasToPng,
  drawQr,
  fit,
  loadFonts,
  loadImage,
  roundRect,
} from "./canvas";
import { canShareImage, copyImage, download } from "./whatsappReceipt";

export interface UpiRequestData {
  chargeId: number;
  tenantName: string;
  tenantPhone: string;
  month: string;
  unitLabel: string;
  amount: number;
  payee: { name: string; upiId: string };
}

export type UpiRequestResult =
  | { kind: "shared" }
  | { kind: "cancelled" }
  | { kind: "chat"; image: "copied" | "downloaded" }
  | { kind: "copied" }
  | { kind: "retry" };

const W = 540;
const SCALE = 2;

/** The UPI payment card as a PNG file. */
export async function renderUpiCard(d: UpiRequestData): Promise<File> {
  await loadFonts();
  const logo = await loadImage("/icons/icon-192.png");
  const note = rentUpiNote(d.month, d.unitLabel);
  const link = upiLink({
    upiId: d.payee.upiId,
    name: d.payee.name,
    amount: d.amount,
    note,
  });
  const payee = d.payee.name.trim() || "Owner";

  const PAD = 22;
  const cardW = W - PAD * 2;
  const headerH = 104;
  const qrSize = 280;
  const cardH = headerH + 138 + qrSize + 44 + 110;
  const H = PAD * 2 + cardH;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas isn't available");
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.shadowColor = "rgba(20,8,52,0.16)";
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = C.card;
  roundRect(ctx, PAD, PAD, cardW, cardH, 28);
  ctx.fill();
  ctx.restore();

  // Brand header
  ctx.save();
  roundRect(ctx, PAD, PAD, cardW, cardH, 28);
  ctx.clip();
  const g = ctx.createLinearGradient(PAD, PAD, PAD + cardW, PAD + headerH);
  g.addColorStop(0, C.brandDeep);
  g.addColorStop(0.65, C.brand);
  g.addColorStop(1, C.coral);
  ctx.fillStyle = g;
  ctx.fillRect(PAD, PAD, cardW, headerH);
  ctx.restore();

  const left = PAD + 28;
  const mid = W / 2;
  if (logo) {
    ctx.save();
    roundRect(ctx, left, PAD + 24, 56, 56, 14);
    ctx.clip();
    ctx.drawImage(logo, left, PAD + 24, 56, 56);
    ctx.restore();
  }
  ctx.textAlign = "left";
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 26px ${FONT}`;
  ctx.fillText("pOS", left + 72, PAD + 54);
  ctx.font = `600 13px ${FONT}`;
  ctx.letterSpacing = "2px";
  ctx.fillStyle = "rgba(255,255,255,0.82)";
  ctx.fillText("UPI PAYMENT REQUEST", left + 72, PAD + 76);
  ctx.letterSpacing = "0px";

  // Amount and what it is for
  let y = PAD + headerH + 56;
  ctx.textAlign = "center";
  ctx.fillStyle = C.ink;
  ctx.font = `800 40px ${FONT}`;
  ctx.fillText(rupees(d.amount), mid, y);
  y += 30;
  ctx.fillStyle = C.label;
  ctx.font = `500 16px ${FONT}`;
  ctx.fillText(
    fit(
      ctx,
      `Rent ${monthLabel(d.month, true)}${d.unitLabel ? ` · ${d.unitLabel}` : ""}`,
      cardW - 48,
    ),
    mid,
    y,
  );
  y += 24;
  ctx.fillStyle = C.brand;
  ctx.font = `600 16px ${FONT}`;
  ctx.fillText(fit(ctx, `Pay to ${payee}`, cardW - 48), mid, y);

  // QR on a tinted tile (no logo in the middle: UPI apps scanning from a gallery need every module)
  y = PAD + headerH + 138 + 6;
  const tile = qrSize + 32;
  ctx.fillStyle = C.tint;
  roundRect(ctx, mid - tile / 2, y - 16, tile, tile, 24);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  roundRect(ctx, mid - qrSize / 2 - 8, y - 8, qrSize + 16, qrSize + 16, 14);
  ctx.fill();
  drawQr(ctx, link, mid - qrSize / 2, y, qrSize, "M");

  // Footer: UPI ID and how to pay
  y += qrSize + 50;
  ctx.fillStyle = C.ink;
  ctx.font = `700 17px ${FONT}`;
  ctx.fillText(fit(ctx, `UPI ID: ${d.payee.upiId.trim()}`, cardW - 48), mid, y);
  y += 26;
  ctx.fillStyle = C.label;
  ctx.font = `400 14px ${FONT}`;
  ctx.fillText(
    fit(ctx, "Scan with GPay, PhonePe, Paytm, BHIM or any UPI app", cardW - 48),
    mid,
    y,
  );
  y += 20;
  ctx.fillText(
    fit(ctx, `Note: ${note}`, cardW - 48),
    mid,
    y,
  );

  const slug = (d.tenantName.split(/\s/)[0] || "rent")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  return canvasToPng(canvas, `pos-upi-request-${slug}-${d.month}.png`);
}

/** Cards drawn in the last few minutes (keyed by charge and amount), so a retry tap shares at once. */
const ready = new Map<string, { file: File; at: number }>();
const FRESH_MS = 3 * 60_000;
const key = (d: UpiRequestData) =>
  `${d.chargeId}:${d.amount}:${d.payee.upiId}:${d.payee.name}`;

async function card(d: UpiRequestData): Promise<File> {
  const k = key(d);
  const hit = ready.get(k);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.file;
  const file = await renderUpiCard(d);
  ready.set(k, { file, at: Date.now() });
  return file;
}

/** Draws the card ahead of the tap (when the charge sheet opens), so sharing happens inside the browser's tap window. */
export function warmUpiRequest(d: UpiRequestData) {
  void card(d).catch(() => {});
}

export const upiRequestMessage = (d: UpiRequestData) =>
  upiRequestText(
    {
      tenantName: d.tenantName,
      month: d.month,
      amount: d.amount,
      unitLabel: d.unitLabel,
    },
    d.payee,
  );

/** Sends the request. Call it straight from a tap; on `retry` show the button again (the card is cached by then). */
export async function shareUpiRequest(
  d: UpiRequestData,
): Promise<UpiRequestResult> {
  const text = upiRequestMessage(d);
  if (canShareImage()) {
    const file = await card(d);
    try {
      await navigator.share({ files: [file], text });
      return { kind: "shared" };
    } catch (e) {
      const name = (e as Error).name;
      if (name === "AbortError") return { kind: "cancelled" };
      if (name === "NotAllowedError") return { kind: "retry" };
    }
  }

  if (!d.tenantPhone) {
    try {
      await navigator.clipboard.writeText(text);
      return { kind: "copied" };
    } catch {
      // Clipboard blocked: hand over the card at least.
      download(await card(d));
      return { kind: "chat", image: "downloaded" };
    }
  }

  const file = await card(d);
  const copied = await copyImage(file);
  const tab = window.open(whatsappLink(d.tenantPhone, text), "_blank");
  if (!tab) return { kind: "retry" };
  tab.opener = null;
  if (!copied) download(file);
  return { kind: "chat", image: copied ? "copied" : "downloaded" };
}

/** The toast for each outcome (null when nothing needs saying). */
export function upiRequestToast(r: UpiRequestResult): string | null {
  if (r.kind === "copied") return "UPI request copied";
  if (r.kind === "chat")
    return r.image === "copied"
      ? "Chat opened · QR card copied, paste it with Ctrl+V"
      : "Chat opened · attach the downloaded QR card";
  if (r.kind === "retry") return "QR card ready. Tap Send to share it.";
  return null;
}
