import { useEffect } from "react";
import { Link } from "react-router";
import { useAuth } from "../../lib/auth";
import { Icon, type IconName } from "../../components/icons";
import AuthForm from "./AuthForm";
import "../../styles/auth.css";
import { useT } from "../../lib/i18n";

const PERKS: { icon: IconName; bg: string; title: string; text: string }[] = [
  {
    icon: "rupee",
    bg: "var(--green)",
    title: "Rent that tracks itself",
    text: "Monthly charges, part payments and overdue alerts, without a spreadsheet.",
  },
  {
    icon: "qr",
    bg: "var(--accent)",
    title: "UPI in one tap",
    text: "Tenants pay from any UPI app. You confirm it, and the ledger updates.",
  },
  {
    icon: "wrench",
    bg: "var(--orange)",
    title: "Repairs with photos",
    text: "Tenants report problems. Your caretaker updates them as work happens.",
  },
];

export default function Welcome() {
  const t = useT();
  const { notice } = useAuth();
  useEffect(() => {
    document.title = t("pOS · Rent, tenants and requests");
  }, [t]);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="welcome welcome-home page fade"
      style={{ paddingTop: "calc(var(--safe-t) + 36px)" }}
    >
      <div className="welcome-intro">
      <div className="welcome-hero">
        <img
          className="welcome-art"
          src="/img/welcome-hero.svg"
          alt={t(
            "An apartment building beside a phone showing rent paid by UPI",
          )}
          width={640}
          height={440}
          fetchPriority="high"
        />
        <img
          className="app-icon"
          src="/icons/icon.svg"
          alt=""
          width={64}
          height={64}
        />
        <h1 className="wordmark">
          p<i>{t("OS")}</i>
        </h1>
        <p className="t-callout c2">
          {t(
            "Your rental properties, rent and tenants, all in one calm place.",
          )}
        </p>
      </div>
      <div className="perks">
        {PERKS.map((p) => (
          <div className="perk" key={p.title}>
            <span className="icon-sq" style={{ background: p.bg }}>
              <Icon name={p.icon} />
            </span>
            <div>
              <b>{t(p.title)}</b>
              <span>{t(p.text)}</span>
            </div>
          </div>
        ))}
      </div>
      </div>
      <div className="welcome-form">
      <h2 className="welcome-form-title">
        {t("Sign in or create your account")}
      </h2>
      {notice && (
        <div className="banner blue notice" role="status">
          <span className="grow" style={{ fontSize: 15 }}>
            {notice}
          </span>
        </div>
      )}
      <AuthForm />
      <p className="legal">
        {t(
          "Tenants and staff: open the invite link the owner sent you, then enter your PIN.",
        )}
      </p>
      <nav className="legal-inline" aria-label={t("Legal")}>
        <Link to="/privacy">{t("Privacy policy")}</Link>
        <Link to="/terms">{t("Terms of use")}</Link>
      </nav>
      </div>
    </main>
  );
}
