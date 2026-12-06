import { useEffect } from "react";
import { Link } from "react-router";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import "../../styles/public.css";

/*
 * Privacy policy (/privacy) and Terms of use (/terms). Public pages: they render before the sign-in gate, so they
 * open the same way signed out, signed in, or from a link in an app store listing.
 *
 * The text is deliberately generic: each pOS site is run by whoever deployed it. Set VITE_CONTACT_EMAIL at build
 * time (docs/deploy.md) to print a real contact address; without it the pages show a placeholder contact line.
 */

export type LegalKind = "privacy" | "terms";

const UPDATED = "5 December 2026";
const CONTACT = (import.meta.env.VITE_CONTACT_EMAIL ?? "").trim();

interface Part {
  h: string;
  p: string[];
}

const PRIVACY: Part[] = [
  {
    h: "Who runs this site",
    p: [
      "pOS is rent-management software. This copy of it is run by the person or business that set it up (the operator). Property owners use it to manage their own rentals, and invite their tenants and staff.",
      "For rentals, the property owner decides what is recorded about their tenants and staff. Questions about your tenancy records go to your owner first.",
    ],
  },
  {
    h: "What we store",
    p: [
      "Account details: your name, email address, phone number, role, and a hashed password (we never store the password itself).",
      "Rental records: properties, units, leases, rent charges, payments, UPI IDs and payment references (UTR), receipts, deposits, settlements, expenses and meter readings.",
      "PAN, only if you or your owner add it, so it can be printed on rent receipts for HRA claims. Staff don't see it.",
      "Photos you attach to maintenance requests, comments and meter readings.",
      "Device details for signed-in devices (browser and operating system) and, if you turn them on, push notification subscriptions.",
    ],
  },
  {
    h: "How it is used",
    p: [
      "Only to run the app: showing rent and requests to the people in your workspace, sending the notifications you ask for, and making receipts and statements.",
      "No advertising, no tracking across sites, and no selling or renting of data. The app uses one sign-in cookie and no analytics cookies.",
      "Photos of meters, bills and payment screenshots may be read by an AI model (through the Vercel AI Gateway) to suggest the details. Nothing is saved until you check it, and the operator can turn this off.",
    ],
  },
  {
    h: "Where it is kept",
    p: [
      "The app is hosted on Vercel, and data (including attached photos) is stored in a Supabase Postgres database. Traffic is encrypted with HTTPS.",
      "Receipt verification pages (/verify) show only what is already printed on the receipt, to anyone with its code.",
    ],
  },
  {
    h: "How long",
    p: [
      "Records stay for as long as the owner's account exists, because rent and tax records often need to be kept for years. Sessions end after 30 days without use, or when you sign out.",
      "Owners can download a full backup at any time from More → Backup & restore.",
    ],
  },
  {
    h: "Your choices",
    p: [
      "You can see and correct your profile in Settings, sign out any device, and turn notifications off.",
      "To get a copy of your data or ask for it to be deleted, contact your property owner or the operator using the details below. Some payment records may need to be kept by law.",
    ],
  },
];

const TERMS: Part[] = [
  {
    h: "Using pOS",
    p: [
      "By creating an account or joining from an invite, you agree to these terms. If you don't agree, don't use the app.",
      "Owners are responsible for the properties, tenants, staff and amounts they enter, and for having the right to share their tenants' and staff's details with them through the app.",
    ],
  },
  {
    h: "Payments",
    p: [
      "pOS does not move money. Rent is paid directly between tenant and owner, by UPI, cash or bank transfer. “I have paid” is a claim that the owner confirms after checking their bank or UPI app.",
      "Receipts, statements and agreements are made from the records in the app. Check them before relying on them, for example for HRA or tax.",
    ],
  },
  {
    h: "Your account",
    p: [
      "Keep your password and invite PINs private. You are responsible for what happens under your account.",
      "Don't use pOS for anything unlawful, to harass anyone, or to try to reach data that isn't yours. Accounts that do may be suspended.",
    ],
  },
  {
    h: "Availability",
    p: [
      "The operator tries to keep pOS running and backed up, but it is provided as is, without guarantees that it will always be available or free of errors.",
      "Owners should download a backup regularly. To the extent the law allows, the operator is not liable for indirect losses or for decisions made from the app's records.",
    ],
  },
  {
    h: "Changes",
    p: [
      "These terms and the privacy policy may change as the app does. The date at the top shows the latest version, and using pOS after a change means you accept it.",
      "These terms are governed by the laws of India.",
    ],
  },
];

export default function Legal({ kind }: { kind: LegalKind }) {
  const t = useT();
  const { status } = useAuth();
  const privacy = kind === "privacy";
  const title = privacy ? "Privacy policy" : "Terms of use";
  const parts = privacy ? PRIVACY : TERMS;
  useEffect(() => {
    document.title = `${t(title)} · pOS`;
    window.scrollTo(0, 0);
  }, [t, title]);

  return (
    <div className="verify-page legal-page">
      <a className="skip-link" href="#legal-main">
        {t("Skip to content")}
      </a>
      <header className="verify-top">
        <Link to="/" className="verify-brand">
          <img src="/icons/icon.svg" alt="" width={34} height={34} />
          <span>
            <b>{t("pOS")}</b>
            <small>{t(title)}</small>
            {/* Spoken after the visible text (voice control matches what it sees). */}
            <span className="vh">, {t("Home")}</span>
          </span>
        </Link>
        <Link to="/" className="verify-open">
          {status === "ready" ? t("Back to pOS") : t("Open pOS")}
        </Link>
      </header>
      <main id="legal-main" className="legal-main" tabIndex={-1}>
        <article className="legal-card">
          <h1>{t(title)}</h1>
          <p className="legal-updated">
            {t("Last updated {date}", { date: UPDATED })}
          </p>
          {parts.map((part) => (
            <section key={part.h}>
              <h2>{t(part.h)}</h2>
              {part.p.map((para) => (
                <p key={para}>{t(para)}</p>
              ))}
            </section>
          ))}
          <section>
            <h2>{t("Contact")}</h2>
            <p>
              {CONTACT ? (
                <>
                  {t("Questions about this site or your data:")}{" "}
                  <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
                </>
              ) : (
                t(
                  "Questions about this site or your data: contact the operator of this pOS site.",
                )
              )}
            </p>
          </section>
          <p className="legal-note">
            {t(
              "If a translation differs from the English text, the English text applies.",
            )}
          </p>
        </article>
        <nav className="legal-links" aria-label={t("Legal")}>
          <Link to={privacy ? "/terms" : "/privacy"}>
            {t(privacy ? "Terms of use" : "Privacy policy")}
          </Link>
          <Link to="/verify">{t("Verify a receipt")}</Link>
        </nav>
      </main>
    </div>
  );
}
