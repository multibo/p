/**
 * Draws an invite as a QR invite card (PNG): brand header, who it's for, a big QR code of the invite link, the steps
 * to join and when it expires. Owners send it on WhatsApp, print it, or show it on screen for the tenant to scan.
 *
 * The card never carries the PIN, so a forwarded or printed card is useless on its own: the invitee still needs the
 * 6-digit PIN the owner tells them separately. (The "scan now" QR shown on the owner's screen right after creating an
 * invite does include the PIN, see `inPersonUrl`.)
 */
import { firstName } from "../format";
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

export interface InviteCardData {
  token: string;
  role: "staff" | "tenant";
  name: string;
  expiresAt: string;
  unitLabel?: string;
  propertyName?: string;
  ownerName: string;
}

export const inviteUrl = (token: string) => `${location.origin}/join/${token}`;

/**
 * The invite link with the PIN in the fragment, for the QR shown on the owner's screen when they hand the invite over
 * in person: one scan opens the invite with the PIN filled in. The fragment never reaches the server or link-preview
 * crawlers, and the Join screen removes it from the address bar at once.
 */
export const inPersonUrl = (token: string, pin: string) =>
  `${inviteUrl(token)}#pin=${pin}`;

const W = 540;
const SCALE = 2;

const expiryLabel = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

/** The invite card as a PNG file, ready for the share sheet, a download or printing. */
export async function renderInviteCard(d: InviteCardData): Promise<File> {
  await loadFonts();
  const logo = await loadImage("/icons/icon-192.png");
  const link = inviteUrl(d.token);
  const who = firstName(d.name);
  const owner = d.ownerName.trim() || "Your landlord";
  const place = [d.unitLabel, d.propertyName].filter(Boolean).join(", ");

  const PAD = 22;
  const cardW = W - PAD * 2;
  const headerH = 118;
  const qrSize = 300;
  const cardH = headerH + 128 + qrSize + 40 + 176;
  const H = PAD * 2 + cardH;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas isn't available");
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);

  // Card with a soft shadow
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
  const right = PAD + cardW - 28;
  const mid = W / 2;
  if (logo) {
    ctx.save();
    roundRect(ctx, left, PAD + 30, 58, 58, 14);
    ctx.clip();
    ctx.drawImage(logo, left, PAD + 30, 58, 58);
    ctx.restore();
  }
  ctx.textAlign = "left";
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 28px ${FONT}`;
  ctx.fillText("pOS", left + 74, PAD + 62);
  ctx.font = `600 13px ${FONT}`;
  ctx.letterSpacing = "2px";
  ctx.fillStyle = "rgba(255,255,255,0.82)";
  ctx.fillText(
    d.role === "staff" ? "STAFF INVITE" : "TENANT INVITE",
    left + 74,
    PAD + 84,
  );
  ctx.letterSpacing = "0px";

  // Greeting
  let y = PAD + headerH + 48;
  ctx.textAlign = "center";
  ctx.fillStyle = C.ink;
  ctx.font = `800 27px ${FONT}`;
  ctx.fillText(
    fit(
      ctx,
      who ? `Hi ${who}, you're invited` : "You're invited to pOS",
      cardW - 48,
    ),
    mid,
    y,
  );
  y += 30;
  ctx.fillStyle = C.label;
  ctx.font = `400 16px ${FONT}`;
  ctx.fillText(fit(ctx, `${owner} added you to pOS`, cardW - 48), mid, y);
  if (place || d.role === "staff") {
    y += 24;
    ctx.fillStyle = C.brand;
    ctx.font = `600 16px ${FONT}`;
    ctx.fillText(
      fit(
        ctx,
        d.role === "staff" ? `Staff${place ? ` · ${place}` : ""}` : place,
        cardW - 48,
      ),
      mid,
      y,
    );
  }

  // QR code on a tinted tile
  y = PAD + headerH + 128;
  const tile = qrSize + 32;
  ctx.fillStyle = C.tint;
  roundRect(ctx, mid - tile / 2, y - 16, tile, tile, 24);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  roundRect(ctx, mid - qrSize / 2 - 6, y - 6, qrSize + 12, qrSize + 12, 14);
  ctx.fill();
  drawQr(ctx, link, mid - qrSize / 2, y, qrSize);
  // The app icon in the middle (error correction level Q leaves room for it).
  if (logo) {
    const s = 54;
    ctx.fillStyle = "#ffffff";
    roundRect(
      ctx,
      mid - s / 2 - 5,
      y + qrSize / 2 - s / 2 - 5,
      s + 10,
      s + 10,
      14,
    );
    ctx.fill();
    ctx.save();
    roundRect(ctx, mid - s / 2, y + qrSize / 2 - s / 2, s, s, 12);
    ctx.clip();
    ctx.drawImage(logo, mid - s / 2, y + qrSize / 2 - s / 2, s, s);
    ctx.restore();
  }

  // Steps
  y += qrSize + 58;
  const steps = [
    "Scan the code with your phone camera",
    `Enter the 6-digit PIN ${firstName(owner) || "the owner"} gives you`,
    "Create your account, and you're in",
  ];
  ctx.textAlign = "left";
  for (let i = 0; i < steps.length; i++) {
    const sy = y + i * 34;
    ctx.fillStyle = C.brand;
    ctx.beginPath();
    ctx.arc(left + 13, sy - 6, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 14px ${FONT}`;
    ctx.textAlign = "center";
    ctx.fillText(String(i + 1), left + 13, sy - 1);
    ctx.textAlign = "left";
    ctx.fillStyle = C.ink;
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText(fit(ctx, steps[i], right - left - 40), left + 38, sy);
  }

  // Footer: link and expiry
  y += steps.length * 34 + 14;
  ctx.textAlign = "center";
  ctx.fillStyle = C.label;
  ctx.font = `400 13px ${FONT}`;
  ctx.fillText(fit(ctx, link.replace(/^https?:\/\//, ""), cardW - 48), mid, y);
  ctx.fillText(`Works once · expires ${expiryLabel(d.expiresAt)}`, mid, y + 20);

  const slug = (who || "invite").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return canvasToPng(canvas, `pos-invite-${slug}.png`);
}
