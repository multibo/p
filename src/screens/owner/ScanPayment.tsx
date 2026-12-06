import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeUtr, parseAmount } from "../../../shared/validate";
import { useNavigate, useSearchParams } from "react-router";
import { ApiError, invalidate } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import {
  amountOrZero,
  dateLabel,
  monthLabel,
  rupees,
  todayISO,
} from "../../lib/format";
import { haptic } from "../../lib/ui/perf";
import { useT } from "../../lib/i18n";
import {
  proofDetails,
  scanProof,
  takeSharedImage,
  type ProofMatch,
  type ProofRead,
  type ScannedProof,
} from "../../lib/proof";
import { proofWarningText } from "../../lib/proofText";
import { api } from "../../lib/api";
import type { RecordPaymentResult } from "../../lib/types";
import { useWhatsAppReceipt } from "../../lib/share/useWhatsAppReceipt";
import { warmReceipt } from "../../lib/share/whatsappReceipt";
import { features } from "../../lib/features";
import {
  Avatar,
  Field,
  FormError,
  Lightbox,
  Page,
  Section,
  Segmented,
  Spinner,
  useToast,
} from "../../components/kit";
import { I } from "../../components/icons";
import { ScanLive } from "../../components/ScanLive";
import "../../styles/tenant.css";

type Method = "upi" | "bank" | "cash";
type Step = "pick" | "reading" | "review" | "done";

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** A ring that shows how sure the AI is (0–1). */
function Confidence({ value }: { value: number }) {
  const t = useT();
  const pct = Math.round(value * 100);
  const tone = value >= 0.8 ? "green" : value >= 0.5 ? "orange" : "red";
  return (
    <span className={`ai-conf ${tone}`} title={t("How sure the AI is")}>
      <I.sparkle /> {pct}% {t("sure")}
    </span>
  );
}

/**
 * Scan a payment: a screenshot (UPI success screen, bank SMS, a WhatsApp chat with the proof) goes in, and AI fills
 * in the amount, date, payer and UTR, finds the tenant it belongs to (phone number, name, WhatsApp chat header,
 * amount due) and flags anything odd. The owner checks and confirms in one tap; the receipt is drawn at once and
 * goes to the tenant's WhatsApp. A tenant uses the same screen to report a payment with its proof attached.
 *
 * Pictures shared to pOS from WhatsApp or the gallery (Android share sheet) open here with `?shared=1`.
 */
export default function ScanPayment() {
  const t = useT();
  const toast = useToast();
  const nav = useNavigate();
  const { me } = useAuth();
  const isTenant = me?.profile?.role === "tenant";
  const [params] = useSearchParams();
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<Step>("pick");
  const [stage, setStage] = useState<"upload" | "read">("upload");
  /** What the AI has finished reading so far (streamed), shown while it reads the rest. */
  const [live, setLive] = useState<Partial<ProofRead>>({});
  const [proof, setProof] = useState<ScannedProof | null>(null);
  const [tenancyId, setTenancyId] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(todayISO());
  const [method, setMethod] = useState<Method>("upi");
  const [utr, setUtr] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const [clientKey, setClientKey] = useState(newKey);
  const [saved, setSaved] = useState<{
    r: RecordPaymentResult;
    match: ProofMatch;
  } | null>(null);
  const wa = useWhatsAppReceipt();

  async function start(file: File | null | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/"))
      return toast(t("Choose a picture (screenshot or photo)"), "alert");
    setErr("");
    setLive({});
    setStage("upload");
    setStep("reading");
    try {
      const p = await scanProof(file, setStage, (part) =>
        setLive((was) => ({ ...was, ...part })),
      );
      const r = p.scan.read;
      setProof(p);
      setClientKey(newKey());
      const best = p.scan.matches[0];
      setTenancyId(
        best && (p.scan.confident || isTenant || p.scan.matches.length === 1)
          ? best.tenancyId
          : null,
      );
      setAmount(
        r.amount ? String(r.amount) : best?.due ? String(best.due) : "",
      );
      setPaidOn(r.paidOn ?? todayISO());
      setMethod(r.method ?? "upi");
      setUtr(r.utr);
      setNote(
        r.app ? `${r.app}${r.payerName ? ` · from ${r.payerName}` : ""}` : "",
      );
      setShowAll(false);
      setStep("review");
      haptic(p.scan.ai && r.amount ? "success" : "tap");
    } catch (e) {
      setStep("pick");
      haptic("warn");
      toast(
        e instanceof ApiError
          ? e.message
          : t("Couldn't read that picture. Try again."),
        "alert",
      );
    }
  }

  // A picture shared into pOS (Android share sheet → pOS).
  useEffect(() => {
    if (params.get("shared") !== "1") return;
    void takeSharedImage().then((f) => {
      if (f) void start(f);
      else toast(t("Nothing was shared. Choose the screenshot here."), "alert");
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const matches = proof?.scan.matches ?? [];
  const chosen = matches.find((m) => m.tenancyId === tenancyId) ?? null;
  const visible = useMemo(() => {
    if (showAll) return matches;
    const top = matches.filter((m, i) => i < 3 || m.tenancyId === tenancyId);
    return top;
  }, [matches, showAll, tenancyId]);

  async function save() {
    if (!proof) return;
    if (!chosen)
      return setErr(
        isTenant ? "Choose the unit this payment is for." : "Choose who paid.",
      );
    const parsed = parseAmount(amount);
    if (!parsed.ok) return setErr(parsed.error);
    const n = parsed.value;
    const utrRead = normalizeUtr(utr);
    if (!utrRead.ok) return setErr(utrRead.error);
    const clean = utrRead.value;
    if (paidOn > todayISO())
      return setErr("The payment date can't be in the future.");
    setErr("");
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        clientKey,
        amount: n,
        utr: clean,
        proofKey: proof.key,
        proofDetails: proofDetails(proof.scan.read),
      };
      if (isTenant)
        body.note = note.trim() || "Reported with a payment screenshot";
      else Object.assign(body, { method, paidOn, note: note.trim() });
      const r = await api<RecordPaymentResult>(
        `/api/tenancies/${chosen.tenancyId}/payments`,
        { body },
      );
      haptic("money");
      invalidate("/api/");
      setSaved({ r, match: chosen });
      setStep("done");
      if (!isTenant && features.receipts) {
        // Draw the receipt now so the WhatsApp tap below shares instantly, then try sending right away: most
        // phones still count this as part of the tap that confirmed it.
        warmReceipt(r.paymentId, chosen.tenantPhone);
        void wa.send(r.paymentId, chosen.tenantPhone);
      }
    } catch (e) {
      haptic("warn");
      setErr(
        e instanceof ApiError
          ? e.message
          : "Couldn't save that. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function again() {
    if (proof) URL.revokeObjectURL(proof.preview);
    setProof(null);
    setSaved(null);
    setStep("pick");
    setErr("");
  }

  const read = proof?.scan.read;

  return (
    <Page
      title={isTenant ? "Add payment proof" : "Scan payment"}
      back="/"
      tabs={false}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          void start(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={camRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          void start(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {step === "pick" && (
        <>
          <Section>
            <div
              className="scan-drop"
              role="button"
              tabIndex={0}
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) =>
                (e.key === "Enter" || e.key === " ") && fileRef.current?.click()
              }
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void start(e.dataTransfer.files?.[0]);
              }}
            >
              <div className="scan-orb" aria-hidden="true">
                <I.sparkle />
              </div>
              <div className="t-title3">
                {t("Drop in a payment screenshot")}
              </div>
              <div className="t-sub c2 mt8">
                {isTenant
                  ? t(
                      "AI reads the amount, date and UTR from your UPI app's screenshot and sends it to your owner.",
                    )
                  : t(
                      "GPay, PhonePe, Paytm or bank screenshots, SMS or WhatsApp chats. AI reads the amount, date, payer and UTR, and finds the tenant.",
                    )}
              </div>
              <div
                className="btn-row mt16"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  className="btn"
                  onClick={() => fileRef.current?.click()}
                >
                  <I.inbox /> {t("Choose picture")}
                </button>
                <button
                  className="btn tinted"
                  onClick={() => camRef.current?.click()}
                >
                  <I.camera /> {t("Take photo")}
                </button>
              </div>
            </div>
          </Section>
          <Section title="How it works">
            <ol className="scan-steps">
              <li>
                <b>{t("Read")}</b>
                <span>
                  {t(
                    "Amount, date, payer, UPI ID and transaction ID are read from the picture.",
                  )}
                </span>
              </li>
              <li>
                <b>{t("Match")}</b>
                <span>
                  {isTenant
                    ? t("It's linked to your rent, oldest month first.")
                    : t(
                        "The tenant is found from their phone number, name, WhatsApp chat or the amount due.",
                      )}
                </span>
              </li>
              <li>
                <b>{t(isTenant ? "Send" : "Confirm")}</b>
                <span>
                  {isTenant
                    ? t(
                        "Your owner sees the screenshot with your payment and confirms it.",
                      )
                    : t(
                        "One tap confirms it, makes the receipt and opens WhatsApp to send it to the tenant.",
                      )}
                </span>
              </li>
            </ol>
          </Section>
          {!isTenant && (
            <Section
              footer={t(
                "On Android, install pOS, then share a screenshot from WhatsApp or Gallery to pOS.",
              )}
            >
              <div className="banner blue">
                <I.share />
                <div className="grow">
                  <b>{t("Tip: share straight from WhatsApp")}</b>
                  <span>
                    {t(
                      "Long-press a payment screenshot in WhatsApp, tap Share, then choose pOS.",
                    )}
                  </span>
                </div>
              </div>
            </Section>
          )}
        </>
      )}

      {step === "reading" && (
        <Section>
          <div className="scan-reading" role="status" aria-live="polite">
            <div className="scan-orb spin" aria-hidden="true">
              <I.sparkle />
            </div>
            <div className="t-headline mt16">
              {stage === "upload"
                ? t("Uploading picture…")
                : t("AI is reading it…")}
            </div>
            <div className="t-sub c2 mt8">
              {t("Amount, date, payer and transaction ID")}
            </div>
            <ScanLive
              fields={[
                {
                  label: "Amount",
                  value: live.amount ? rupees(live.amount) : null,
                  big: true,
                },
                {
                  label: "Paid on",
                  value: live.paidOn ? dateLabel(live.paidOn) : null,
                },
                { label: "From", value: live.payerName || null },
                { label: "UTR", value: live.utr || null, mono: true },
              ]}
            />
          </div>
        </Section>
      )}

      {step === "review" && proof && read && (
        <>
          <Section>
            <div className="scan-summary card">
              <button
                className="scan-thumb"
                onClick={() => setZoom(proof.preview)}
                aria-label={t("View picture")}
              >
                <img src={proof.preview} alt="" />
              </button>
              <div className="grow">
                <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                  {proof.scan.ai ? (
                    <Confidence value={read.confidence} />
                  ) : (
                    <span className="pill gray">{t("Manual")}</span>
                  )}
                  {read.status === "success" && (
                    <span className="pill green">{t("Successful")}</span>
                  )}
                  {read.app && <span className="pill gray">{read.app}</span>}
                </div>
                <div className="amount-lg mt8 money">
                  {amount ? rupees(amountOrZero(amount)) : "₹—"}
                </div>
                <div className="t-sub c2">
                  {read.payerName || read.chatContact || t("Payer not shown")}
                  {read.paidOn ? ` · ${dateLabel(read.paidOn, true)}` : ""}
                </div>
                {read.note && (
                  <div className="t-foot c2 mt8">{t(read.note)}</div>
                )}
              </div>
            </div>
          </Section>

          {proof.scan.warnings.length > 0 && (
            <Section>
              <div className="banner orange">
                <I.alert />
                <div className="grow">
                  <b>{t("Check before confirming")}</b>
                  {proof.scan.warnings.map((w) => (
                    <span key={w}>{proofWarningText(w, t)}</span>
                  ))}
                </div>
              </div>
            </Section>
          )}

          <Section title={isTenant ? "For" : "Who paid"}>
            {matches.length === 0 ? (
              <div className="card t-sub c2">
                {t("There are no current tenancies to link this to.")}
              </div>
            ) : (
              <div
                className="list match-list"
                role="radiogroup"
                aria-label={t("Who paid")}
              >
                {visible.map((m, i) => (
                  <button
                    key={m.tenancyId}
                    role="radio"
                    aria-checked={m.tenancyId === tenancyId}
                    className={`row match ${m.tenancyId === tenancyId ? "on" : ""}`}
                    onClick={() => {
                      haptic("nav");
                      setTenancyId(m.tenancyId);
                      if (!read.amount && m.due) setAmount(String(m.due));
                    }}
                  >
                    <Avatar name={m.tenantName} />
                    <span className="grow">
                      <span className="title" style={{ display: "block" }}>
                        {m.tenantName}
                        {i === 0 && m.score >= 40 && (
                          <span className="pill accent best">
                            {t("Best match")}
                          </span>
                        )}
                      </span>
                      <span className="sub" style={{ display: "block" }}>
                        {m.unitLabel}
                        {m.due > 0
                          ? ` · ${t("{amount} due", { amount: rupees(m.due) })}`
                          : ` · ${t("Nothing due")}`}
                        {m.month
                          ? ` · ${t("from {month}", { month: monthLabel(m.month) })}`
                          : ""}
                      </span>
                      {m.reasons.length > 0 && (
                        <span className="match-why">
                          {m.reasons.map((r) => (
                            <span key={r}>
                              <I.check /> {t(r)}
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                    <span className="radio" aria-hidden="true" />
                  </button>
                ))}
                {!showAll && matches.length > visible.length && (
                  <button
                    className="row link-row"
                    onClick={() => setShowAll(true)}
                  >
                    <span className="grow c-accent">
                      {t("Show all {n} tenants", { n: matches.length })}
                    </span>
                    <I.chevR className="chev" />
                  </button>
                )}
              </div>
            )}
          </Section>

          <Section
            title="Details"
            footer="Filled in from the picture. Change anything that's wrong."
          >
            <div className="list">
              <Field
                label="Amount"
                value={amount}
                onChange={setAmount}
                inputMode="numeric"
                prefix="₹"
                big
              />
              {!isTenant && (
                <>
                  <Field
                    label="Paid on"
                    value={paidOn}
                    onChange={setPaidOn}
                    type="date"
                  />
                  <div className="row">
                    <span className="grow title">{t("Method")}</span>
                    <Segmented
                      label="Method"
                      value={method}
                      onChange={setMethod}
                      options={[
                        { value: "upi", label: "UPI" },
                        { value: "bank", label: "Bank" },
                        { value: "cash", label: "Cash" },
                      ]}
                    />
                  </div>
                </>
              )}
              <Field
                label="UTR / reference"
                value={utr}
                onChange={setUtr}
                placeholder="e.g. 533120984467"
                maxLength={40}
              />
              <Field
                label="Note"
                value={note}
                onChange={setNote}
                placeholder="Optional"
                maxLength={200}
              />
            </div>
            <FormError text={err} />
          </Section>

          <Section>
            <button
              className="btn green lg"
              onClick={save}
              disabled={busy || !chosen}
            >
              {busy ? (
                <Spinner />
              ) : (
                <>
                  <I.checkCircle />{" "}
                  {chosen
                    ? isTenant
                      ? t("Send {amount} to the owner", {
                          amount: rupees(amountOrZero(amount)),
                        })
                      : t("Confirm {amount} from {name}", {
                          amount: rupees(amountOrZero(amount)),
                          name: chosen.tenantName.split(/[\s&]/)[0],
                        })
                    : t(isTenant ? "Choose the unit" : "Choose who paid")}
                </>
              )}
            </button>
            <button className="btn gray mt8" onClick={again} disabled={busy}>
              {t("Use another picture")}
            </button>
          </Section>
        </>
      )}

      {step === "done" && saved && (
        <Section>
          <div className="center-text scan-done">
            <div className="paid-check">
              <I.check />
            </div>
            <div className="t-title2 mt16">
              {isTenant
                ? t("Sent to your owner")
                : t("{amount} from {name} confirmed", {
                    amount: rupees(saved.r.amount),
                    name: saved.match.tenantName.split(/[\s&]/)[0],
                  })}
            </div>
            <div className="t-sub c2 mt8">
              {isTenant
                ? t(
                    "They'll see your screenshot with the payment. It shows as paid as soon as they confirm.",
                  )
                : t(
                    "{n} month(s) updated. The screenshot is saved with the payment for you and {name}.",
                    {
                      n: saved.r.months,
                      name: saved.match.tenantName.split(/[\s&]/)[0],
                    },
                  )}
            </div>
          </div>
          <div className="stack-8 mt24">
            {!isTenant && features.receipts && (
              <button
                className="btn whatsapp"
                onClick={() =>
                  void wa.send(saved.r.paymentId, saved.match.tenantPhone)
                }
                disabled={wa.busy === saved.r.paymentId}
              >
                {wa.busy === saved.r.paymentId ? (
                  <Spinner />
                ) : (
                  <>
                    <I.chat />{" "}
                    {t("Send receipt to {name} on WhatsApp", {
                      name: saved.match.tenantName.split(/[\s&]/)[0],
                    })}
                  </>
                )}
              </button>
            )}
            <button className="btn tinted" onClick={again}>
              <I.sparkle /> {t("Scan another")}
            </button>
            <button
              className="btn gray"
              onClick={() => nav(isTenant ? "/" : "/rent")}
            >
              {t("Done")}
            </button>
          </div>
        </Section>
      )}
      <Lightbox src={zoom} onClose={() => setZoom(null)} />
    </Page>
  );
}
