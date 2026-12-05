import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { firstName } from "../../lib/format";
import { whatsappLink } from "../../lib/links";
import {
  inPersonUrl,
  inviteUrl,
  renderInviteCard,
  type InviteCardData,
} from "../../lib/share/inviteCard";
import {
  canShareImage,
  copyImage,
  download,
} from "../../lib/share/whatsappReceipt";
import { QR, Spinner, useToast } from "../../components/kit";
import { I } from "../../components/icons";
import { useT } from "../../lib/i18n";
import "../../styles/ops.css";

/** The message that goes with an invite (link, then the PIN by another route). */
export function inviteMessage(d: InviteCardData) {
  const who = firstName(d.name) || "there";
  const what =
    d.role === "tenant"
      ? "see your rent, pay by UPI and raise maintenance requests"
      : "handle maintenance requests and log expenses";
  return `Hi ${who}, ${d.ownerName || "I"} added you to pOS so you can ${what}. Open this link (or scan the QR code) to join: ${inviteUrl(d.token)}\nI'll tell you your PIN separately.`;
}

/**
 * Scan-to-join QR for an invite, plus the QR invite card (PNG) to send on WhatsApp, save or print.
 * With `pin` (only known right after the invite is made) the on-screen code also fills in the PIN, for handing the
 * invite over in person; the card that leaves the device never carries the PIN.
 */
export function InviteQrPanel({
  invite,
  pin,
  phone,
}: {
  invite: InviteCardData;
  pin?: string;
  phone?: string;
}) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState<"" | "send" | "save" | "print">("");
  const [printing, setPrinting] = useState<string | null>(null);
  const card = useRef<{ key: string; file: File } | null>(null);
  const who = firstName(invite.name) || t("them");
  const key = `${invite.token}|${invite.expiresAt}|${invite.ownerName}`;

  async function file() {
    if (card.current?.key === key) return card.current.file;
    const f = await renderInviteCard(invite);
    card.current = { key, file: f };
    return f;
  }

  async function send() {
    setBusy("send");
    const text = inviteMessage(invite);
    try {
      const f = await file();
      if (canShareImage()) {
        try {
          await navigator.share({ files: [f], text });
          return;
        } catch (e) {
          const name = (e as Error).name;
          if (name === "AbortError") return;
          if (name === "NotAllowedError") {
            // Drawing took longer than the browser's tap window; the card is cached, so the next tap shares at once.
            toast("Invite card ready", "chat", {
              label: "Send",
              run: () =>
                void navigator
                  .share({ files: [f], text })
                  .catch(() => undefined),
            });
            return;
          }
        }
      }
      // Computers: open the chat with the message typed, and put the card on the clipboard (or download it).
      const copied = await copyImage(f);
      const tab = window.open(whatsappLink(phone ?? "", text), "_blank");
      if (tab) tab.opener = null;
      if (!copied) download(f);
      toast(
        copied
          ? "Chat opened · invite card copied, paste it with Ctrl+V"
          : "Chat opened · attach the downloaded card",
        "chat",
      );
    } catch {
      toast("Couldn't prepare the invite card.", "alert");
    } finally {
      setBusy("");
    }
  }

  async function save() {
    setBusy("save");
    try {
      download(await file());
      toast("Invite card saved", "check");
    } catch {
      toast("Couldn't prepare the invite card.", "alert");
    } finally {
      setBusy("");
    }
  }

  async function print() {
    setBusy("print");
    try {
      setPrinting(URL.createObjectURL(await file()));
    } catch {
      toast("Couldn't prepare the invite card.", "alert");
      setBusy("");
    }
  }

  // Print just the card: it is mounted for the print, then removed again.
  useEffect(() => {
    if (!printing) return;
    const root = document.documentElement;
    root.classList.add("print-invite");
    const done = () => {
      root.classList.remove("print-invite");
      URL.revokeObjectURL(printing);
      setPrinting(null);
      setBusy("");
    };
    const img = new Image();
    img.onload = () => {
      window.addEventListener("afterprint", done, { once: true });
      window.print();
      // Some browsers never fire afterprint (or print() returns at once); clean up anyway.
      setTimeout(() => {
        if (root.classList.contains("print-invite")) done();
      }, 60_000);
    };
    img.onerror = done;
    img.src = printing;
  }, [printing]);

  const scanUrl = pin
    ? inPersonUrl(invite.token, pin)
    : inviteUrl(invite.token);
  return (
    <>
      <QR text={scanUrl} label={t("QR code to join pOS for {who}", { who })} />
      <p className="t-foot c2 center-text mt12" style={{ padding: "0 12px" }}>
        {pin
          ? t(
              "{who} can scan this with their phone camera to join; it fills in the PIN too, so show it in person and don't send a photo of it.",
              { who },
            )
          : t("Scanning opens the invite. {who} still needs the PIN to join.", {
              who,
            })}
      </p>
      <div className="stack-8 mt12">
        <button className="btn whatsapp md" onClick={send} disabled={!!busy}>
          {busy === "send" ? <Spinner /> : <I.chat />}{" "}
          {t("Send QR invite card on WhatsApp")}
        </button>
        <div className="btn-row">
          <button className="btn gray md" onClick={save} disabled={!!busy}>
            {busy === "save" ? <Spinner /> : <I.share />} {t("Save card")}
          </button>
          <button className="btn gray md" onClick={print} disabled={!!busy}>
            {busy === "print" ? <Spinner /> : <I.print />} {t("Print card")}
          </button>
        </div>
        <p className="t-foot c2 center-text">
          {t("The card has the link and QR code but never the PIN.")}
        </p>
      </div>
      {printing &&
        createPortal(
          <div className="invite-print">
            <img src={printing} alt={t("Invite card for {who}", { who })} />
          </div>,
          document.body,
        )}
    </>
  );
}
