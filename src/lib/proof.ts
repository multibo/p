/**
 * Payment proofs: a screenshot of a UPI success screen, a bank SMS or a WhatsApp chat. The picture is shrunk and
 * uploaded like any photo, then `POST /api/payments/scan` reads it with AI (worker/server/domain/proofs.ts) and
 * suggests which tenant it belongs to. People always review the details before anything is saved.
 */
import { scanUpload } from "./photo";

export interface ProofRead {
  amount: number | null;
  paidOn: string | null;
  payerName: string;
  payerUpi: string;
  payerPhone: string;
  payeeName: string;
  payeeUpi: string;
  utr: string;
  app: string;
  method: "upi" | "bank" | "cash" | null;
  status: "success" | "pending" | "failed" | "unknown";
  chatContact: string;
  confidence: number;
  note: string;
}

export interface ProofMatch {
  tenancyId: number;
  tenantId: number;
  tenantName: string;
  tenantPhone: string;
  unitLabel: string;
  propertyName: string;
  chargeId: number | null;
  month: string | null;
  due: number;
  score: number;
  reasons: string[];
}

export interface ProofScan {
  ai: boolean;
  read: ProofRead;
  matches: ProofMatch[];
  confident: boolean;
  warnings: string[];
}

export interface ScannedProof {
  key: string;
  /** Local preview of the picture (object URL). */
  preview: string;
  scan: ProofScan;
}

/**
 * Uploads the picture and reads it in one request: the server stores it while the AI reads it, so there is a single
 * round trip. `onStage` reports progress for the button label ("read" as soon as the picture is on its way), and
 * `onRead` gets the fields the AI has finished so far (amount first), while the rest is still being read.
 */
export async function scanProof(
  file: File,
  onStage?: (s: "upload" | "read") => void,
  onRead?: (partial: Partial<ProofRead>) => void,
): Promise<ScannedProof> {
  onStage?.("upload");
  const preview = URL.createObjectURL(file);
  const sending = scanUpload<ProofScan & { key: string }>(
    "/api/payments/scan",
    file,
    onRead
      ? (p) => {
          onStage?.("read");
          onRead(p as Partial<ProofRead>);
        }
      : undefined,
  );
  onStage?.("read");
  const { key, ...scan } = await sending;
  return { key, preview, scan };
}

/** What gets stored with the payment, so the owner can later compare the picture with what was recorded. */
export function proofDetails(r: ProofRead) {
  const { note: _note, ...rest } = r;
  return rest;
}

/* ---- Pictures shared into pOS from WhatsApp or the gallery (Web Share Target, public/sw/share.js) ---- */

const SHARE_CACHE = "pos-share";
const SHARE_KEY = "/__shared/payment";

/** The picture shared into the app, if any (it is removed once read). */
export async function takeSharedImage(): Promise<File | null> {
  try {
    if (!("caches" in self)) return null;
    const cache = await caches.open(SHARE_CACHE);
    const res = await cache.match(SHARE_KEY);
    if (!res) return null;
    await cache.delete(SHARE_KEY);
    const blob = await res.blob();
    const name = res.headers.get("x-file-name") || "shared.jpg";
    return new File([blob], name, { type: blob.type || "image/jpeg" });
  } catch {
    return null;
  }
}
