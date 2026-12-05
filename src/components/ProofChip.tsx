import { useState } from "react";
import { Lightbox } from "./kit";
import { useT } from "../lib/i18n";
import { haptic } from "../lib/ui/perf";

/**
 * The payment screenshot (UPI success screen, bank SMS, WhatsApp chat) saved with a payment, as a small thumbnail.
 * A tap opens it full screen, so the owner can compare it with what was recorded and the tenant can see what was sent.
 * `proofUrl` is a short-lived signed link from the ledger (worker/server/domain/proofs.ts).
 */
export function ProofChip({
  url,
  compact = false,
}: {
  url: string | null | undefined;
  compact?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!url) return null;
  return (
    <>
      <button
        type="button"
        className={`proof-chip${compact ? " icon-only" : ""}`}
        aria-label={t("View payment screenshot")}
        onClick={(e) => {
          e.stopPropagation();
          haptic("tap");
          setOpen(true);
        }}
      >
        <img src={url} alt="" loading="lazy" decoding="async" />
        {!compact && t("Proof")}
      </button>
      <Lightbox src={open ? url : null} onClose={() => setOpen(false)} />
    </>
  );
}
