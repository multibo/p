import { useCallback, useState } from "react";
import { ApiError } from "../api";
import { whatsappReceipt, whatsappToast } from "./whatsappReceipt";
import { useToast } from "../../components/kit";

/**
 * One-tap "send the receipt picture on WhatsApp" (src/lib/share/whatsappReceipt.ts), with the follow-up toasts. When the
 * browser wants a fresh tap before it opens WhatsApp, the toast carries a "Send" button that finishes the job.
 */
export function useWhatsAppReceipt() {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const send = useCallback(
    async (paymentId: number, phone?: string) => {
      setBusy(paymentId);
      try {
        const res = await whatsappReceipt(paymentId, phone);
        const text = whatsappToast(res);
        if (res.kind === "retry")
          toast(text ?? "Receipt image ready", "chat", {
            label: "Send",
            run: () =>
              void whatsappReceipt(paymentId, phone)
                .then((r) => {
                  const again = whatsappToast(r);
                  if (again && r.kind !== "retry") toast(again, "chat");
                })
                .catch((e) =>
                  toast(
                    e instanceof ApiError
                      ? e.message
                      : "Couldn't open WhatsApp.",
                    "alert",
                  ),
                ),
          });
        else if (text) toast(text, "chat");
      } catch (e) {
        toast(
          e instanceof ApiError
            ? e.message
            : "Couldn't prepare the receipt image.",
          "alert",
        );
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );
  return { busy, send };
}
