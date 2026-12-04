import { useNavigate } from "react-router";
import { useT } from "../lib/i18n";
import { haptic } from "../lib/ui/perf";
import { I } from "./icons";

/**
 * The way into the AI scanners. Owners drop in any UPI, bank or WhatsApp screenshot (/scan,
 * src/screens/owner/ScanPayment.tsx) and the app fills the payment and finds the tenant; tenants report a payment
 * with its proof; staff photograph a bill and the expense form fills itself in (/expenses, Expenses.tsx).
 */
export function AiScanCard({ role }: { role: "owner" | "tenant" | "staff" }) {
  const t = useT();
  const nav = useNavigate();
  const copy =
    role === "owner"
      ? {
          to: "/scan",
          title: "Scan a payment screenshot",
          sub: "AI reads the amount, date, sender and UTR, finds the tenant and sends the receipt on WhatsApp",
        }
      : role === "tenant"
        ? {
            to: "/scan",
            title: "Paid already? Add the screenshot",
            sub: "AI reads the amount and UTR from your UPI or bank screenshot and tells your owner",
          }
        : {
            to: "/expenses?new=1",
            title: "Scan the bill with AI",
            sub: "Take or choose a photo of the bill. AI fills in the amount, date, category and note.",
          };
  return (
    <button
      type="button"
      className="ai-scan-card"
      onClick={() => {
        haptic();
        nav(copy.to);
      }}
    >
      <span className="ai-scan-ic" aria-hidden="true">
        <I.sparkle />
      </span>
      <span className="grow">
        <b>{t(copy.title)}</b>
        <small>{t(copy.sub)}</small>
      </span>
      <span className="ai-scan-go" aria-hidden="true">
        <I.chevR />
      </span>
    </button>
  );
}
