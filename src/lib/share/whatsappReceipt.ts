/**
 * One tap → the receipt goes to the tenant on WhatsApp as a picture.
 *
 * Browsers can't attach a file to a specific WhatsApp chat in one go, so pOS picks the shortest path the device allows:
 *
 *  - Phones (Android, iPhone): the receipt image and a short message go straight into the share sheet, where
 *    WhatsApp (and usually the tenant's recent chat as a direct-share shortcut) is the next tap.
 *  - Computers: the tenant's own WhatsApp chat opens with the message already typed, and the receipt image is on the
 *    clipboard (Ctrl+V / ⌘V to attach it). If the browser won't allow copying an image, it is downloaded instead.
 *
 * The image is drawn on the device (src/lib/share/receiptImage.ts) from the same data as the PDF receipt.
 */
import type { ReceiptModel } from "../../../shared/pdf/models";
import { api, ApiError, invalidate } from "../api";
import { monthLabel, rupees } from "../format";
import { whatsappLink } from "../links";

export type WhatsAppResult =
  /** Handed to the share sheet. */
  | { kind: "shared" }
  /** The person closed the share sheet. */
  | { kind: "cancelled" }
  /** The tenant's chat was opened; the image was copied (or downloaded when copying isn't allowed). */
  | { kind: "chat"; image: "copied" | "downloaded" }
  /** The phone needs one more tap to open the share sheet (the image took too long for the browser's tap window). */
  | { kind: "retry" };

/** Images drawn in the last few minutes, so a second tap (or a "retry") shares at once. */
const ready = new Map<
  number,
  { file: File; text: string; phone: string; at: number }
>();
const FRESH_MS = 3 * 60_000;

/** True where the share sheet can take an image file (most phones; few desktop browsers). */
export function canShareImage(): boolean {
  try {
    const probe = new File([new Uint8Array([0])], "receipt.png", {
      type: "image/png",
    });
    return !!navigator.canShare?.({ files: [probe] }) && isTouchDevice();
  } catch {
    return false;
  }
}

// Some desktop browsers (Windows Chrome/Edge, macOS Safari) can share files too, but their share sheet rarely lists
// WhatsApp. Opening the tenant's chat is the better path there.
const isTouchDevice = () =>
  matchMedia("(pointer: coarse)").matches ||
  /Android|iPhone|iPad/i.test(navigator.userAgent);

/** The message that goes with the picture. */
export function receiptMessage(m: ReceiptModel): string {
  const first = (m.tenantName || "").split(/[\s&]/)[0] || "there";
  const span =
    m.monthTo && m.monthTo !== m.month
      ? `${monthLabel(m.month, true)} – ${monthLabel(m.monthTo, true)}`
      : monthLabel(m.month, true);
  const lines = [
    m.voided
      ? `Hi ${first}, receipt ${m.number} (${rupees(m.amount)}) for ${span} has been voided.`
      : `Hi ${first}, here is your rent receipt ${m.number} for ${span}: ${rupees(m.amount)} received with thanks.`,
  ];
  if (m.verifyUrl) lines.push(`Check it any time: ${m.verifyUrl}`);
  if (m.ownerName) lines.push(`– ${m.ownerName}`);
  return lines.join("\n");
}

async function prepare(paymentId: number, phoneHint?: string) {
  const cached = ready.get(paymentId);
  if (cached && Date.now() - cached.at < FRESH_MS) return cached;
  // Issues the receipt if it doesn't exist yet (idempotent), exactly like "Share receipt".
  const r = await api<{ number: string; created: boolean }>(
    `/api/payments/${paymentId}/receipt`,
    { method: "POST" },
  );
  if (r.created) invalidate("/api/receipts");
  const model = await api<ReceiptModel>(
    `/api/payments/${paymentId}/receipt.json`,
  );
  let file: File;
  try {
    const { renderReceiptImage } = await import("./receiptImage");
    file = await renderReceiptImage(model);
  } catch (e) {
    console.error("Receipt image drawing failed", e);
    throw new ApiError("Couldn't prepare the receipt image. Try again.", 0);
  }
  const out = {
    file,
    text: receiptMessage(model),
    phone: model.tenantPhone || phoneHint || "",
    at: Date.now(),
  };
  ready.set(paymentId, out);
  return out;
}

/**
 * Issues and draws the receipt ahead of the tap (right after a payment is confirmed), so the WhatsApp button shares
 * at once, inside the browser's tap window. Errors are left for the real tap to report.
 */
export function warmReceipt(paymentId: number, phoneHint?: string) {
  void prepare(paymentId, phoneHint).catch(() => {});
}

export function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function copyImage(file: File): Promise<boolean> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined")
      return false;
    await navigator.clipboard.write([new ClipboardItem({ [file.type]: file })]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends the receipt for `paymentId` on WhatsApp. Call it straight from a tap. When the browser needs a fresh tap
 * (it only allows the share sheet or a new tab shortly after one), it returns `retry`; show a button that calls it
 * again, and the cached image goes out at once.
 */
export async function whatsappReceipt(
  paymentId: number,
  phoneHint?: string,
): Promise<WhatsAppResult> {
  if (canShareImage()) {
    const { file, text } = await prepare(paymentId, phoneHint);
    try {
      await navigator.share({ files: [file], text });
      return { kind: "shared" };
    } catch (e) {
      const name = (e as Error).name;
      if (name === "AbortError") return { kind: "cancelled" };
      // The tap "expired" while the image was drawn; it's cached now, so the next tap shares instantly.
      if (name === "NotAllowedError") return { kind: "retry" };
      // Any other share failure: fall through to the chat link.
    }
  }

  // Computers: draw the image, put it on the clipboard while this page still has focus, then open the tenant's chat.
  const item = await prepare(paymentId, phoneHint);
  const copied = await copyImage(item.file);
  const tab = window.open(whatsappLink(item.phone, item.text), "_blank");
  // Pop-up blocked because drawing took too long after the tap: the image is cached, so the next tap opens at once.
  if (!tab) return { kind: "retry" };
  tab.opener = null;
  if (!copied) download(item.file);
  return { kind: "chat", image: copied ? "copied" : "downloaded" };
}

/** The toast to show for each outcome (null when nothing needs saying). */
export function whatsappToast(r: WhatsAppResult): string | null {
  if (r.kind === "chat")
    return r.image === "copied"
      ? "Chat opened · receipt image copied, paste it with Ctrl+V"
      : "Chat opened · attach the downloaded receipt image";
  if (r.kind === "retry")
    return "Receipt image ready. Tap Send to open WhatsApp.";
  return null;
}
