import { useEffect } from "react";
import { useNavigate } from "react-router";
import { Page, Section } from "../../components/kit";
import { Icon } from "../../components/icons";
import { InfoCard } from "../../components/InfoCard";
import { UpdateStatusCard, releaseDate } from "../../components/UpdateCards";
import { RELEASES, markReleaseSeen, type Release } from "../../lib/releases";
import { checkForUpdate } from "../../lib/sync/appUpdate";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";

/**
 * App updates and release notes (/whats-new). Public, like /privacy: it opens from the "pOS was updated" toast, the
 * Home card and Settings, signed in or not.
 */
export default function WhatsNew() {
  const t = useT();
  const nav = useNavigate();
  const { status } = useAuth();
  const [latest, ...earlier] = RELEASES;
  useEffect(() => {
    markReleaseSeen();
    void checkForUpdate();
  }, []);
  return (
    <Page
      title="What's new"
      eyebrow="App updates"
      back
      tabs={false}
      search={false}
    >
      <Section>
        <UpdateStatusCard />
      </Section>

      {latest && (
        <Section
          title={
            latest.version === __APP_VERSION__
              ? "In this version"
              : "Latest version"
          }
        >
          <ReleaseCard release={latest} />
        </Section>
      )}

      <Section title="Good to know">
        <div className="ic-stack">
          <InfoCard
            art="tip"
            layout="compact"
            eyebrow="Tip"
            title="Updates install themselves"
            text="pOS switches to a new version when you leave the app with nothing half-typed, so a payment is never lost."
          />
          <InfoCard
            art="sync"
            layout="compact"
            eyebrow="Offline"
            title="Keep working without a signal"
            text="Entries you save offline wait on this phone and are sent as soon as you're back online."
          />
          <InfoCard
            art="security"
            layout="compact"
            eyebrow="Your data"
            title="Only your workspace can see it"
            text="Updates never touch your records: rent, tenants and receipts stay on the server, not in the app."
          />
          {status !== "ready" && (
            <InfoCard
              art="install"
              layout="compact"
              eyebrow="Get started"
              title="Open pOS"
              text="Sign in to see rent, tenants and requests."
              onClick={() => nav("/")}
            />
          )}
        </div>
      </Section>

      {earlier.length > 0 && (
        <Section title="Earlier versions">
          <div className="ic-stack">
            {earlier.map((r) => (
              <ReleaseCard key={r.version} release={r} compact />
            ))}
          </div>
        </Section>
      )}

      <Section>
        <p className="t-foot c2 center-text" style={{ margin: "0 16px" }}>
          {t(
            "pOS updates itself. You never need to reinstall it or visit a store.",
          )}
        </p>
      </Section>
    </Page>
  );
}

function ReleaseCard({
  release,
  compact,
}: {
  release: Release;
  compact?: boolean;
}) {
  const t = useT();
  return (
    <InfoCard
      art={release.art}
      layout={compact ? "compact" : "hero"}
      eyebrow={`v${release.version} · ${releaseDate(release.date)}`}
      title={release.title}
      text={compact ? undefined : release.summary}
    >
      <ul className="ic-points">
        {release.items.map((it) => (
          <li key={it.title}>
            <span className="pt-ic" style={{ background: it.tone }}>
              <Icon name={it.icon} />
            </span>
            <span>
              <b>{t(it.title)}</b>
              <span className="pt-text">{t(it.text)}</span>
            </span>
          </li>
        ))}
      </ul>
    </InfoCard>
  );
}
