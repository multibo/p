import { useMemo, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router";
import { Section } from "./kit";
import { I, Icon, type IconName } from "./icons";
import { Swipeable } from "./Swipeable";
import {
  buildInsights,
  hiddenInsights,
  hideInsight,
  type Insight,
  type InsightKind,
} from "../lib/smart/insights";
import { daysFromToday, firstName, todayISO } from "../lib/format";
import { reminderText, upcomingReminderText, whatsappLink } from "../lib/links";
import { haptic } from "../lib/ui/perf";
import { useLocale, useT } from "../lib/i18n";
import type { LedgerRow } from "../lib/types";

const LOOK: Record<InsightKind, { icon: IconName; tone: string }> = {
  forecast: { icon: "chart", tone: "var(--accent-fill)" },
  allPaid: { icon: "checkCircle", tone: "var(--green-fill)" },
  dueSoon: { icon: "calendar", tone: "var(--orange)" },
  late: { icon: "clock", tone: "var(--red-fill)" },
  pace: { icon: "bolt", tone: "var(--indigo)" },
  partial: { icon: "rupee", tone: "var(--purple-fill)" },
};

/**
 * "pOS noticed": a few cards worked out from the rent ledger on this phone (lib/smart/insights.ts). Each one says
 * what is happening and offers the next step (a WhatsApp heads-up, the tenant's page). Swipe a card away, or hold it,
 * to hide it until next month.
 */
export function SmartInsights({
  rows,
  month,
  owner,
  exclude,
  bare = false,
}: {
  rows: LedgerRow[];
  month: string;
  owner: string;
  /** Kinds shown elsewhere on the screen (owner Home shows the forecast in its month hero). */
  exclude?: InsightKind[];
  /** No section heading: the screen's band already titles it (owner Home). */
  bare?: boolean;
}) {
  const t = useT();
  const [hidden, setHidden] = useState(hiddenInsights);
  const skip = (exclude ?? []).join(",");
  const list = useMemo(
    () =>
      buildInsights(rows, month, todayISO(), 6 + (skip ? 1 : 0)).filter(
        (i) => !skip.split(",").includes(i.kind),
      ),
    [rows, month, skip],
  );
  const shown = list.filter((i) => !hidden.has(i.id)).slice(0, 3);
  if (!shown.length) return null;
  const hide = (id: string) => {
    hideInsight(id);
    setHidden(hiddenInsights());
  };
  return (
    <Section
      title={
        bare ? undefined : (
        <span className="inbox-head">
          <I.sparkle
            style={{ width: 18, height: 18, color: "var(--purple)" }}
          />{" "}
          {t("Smart insights")}
        </span>
        )
      }
    >
      <div className="insights">
        {shown.map((i) => (
          <Swipeable
            key={i.id}
            className="insight"
            title={t(i.title, i.titleVars)}
            end={[
              {
                key: "hide",
                label: "Hide",
                icon: "x",
                tone: "var(--gray-text)",
                full: true,
                run: () => hide(i.id),
              },
            ]}
          >
            <InsightCard insight={i} owner={owner} />
          </Swipeable>
        ))}
      </div>
      <div className="insight-foot">
        {t(
          "Worked out on this phone from your rent ledger. Swipe a card away to hide it.",
        )}
      </div>
    </Section>
  );
}

function InsightCard({
  insight: i,
  owner,
}: {
  insight: Insight;
  owner: string;
}) {
  const t = useT();
  const locale = useLocale();
  const nav = useNavigate();
  const look = LOOK[i.kind];
  // Hindi reads the plain day number better than "5th".
  const textVars =
    locale === "hi" && i.textVars?.dayNum
      ? { ...i.textVars, day: i.textVars.dayNum }
      : i.textVars;
  const contacts = (i.rows ?? []).filter((r) => r.tenantPhone).slice(0, 3);
  return (
    <div className="insight-card">
      <span className="insight-ic" style={{ background: look.tone }}>
        <Icon name={look.icon} />
      </span>
      <span>
        <span className="insight-title">{t(i.title, i.titleVars)}</span>
        <span className="insight-text">{t(i.text, textVars)}</span>
        {i.meter && (
          <span
            className="insight-meter"
            style={
              {
                display: "block",
                "--now": i.meter.now,
                "--exp": i.meter.expected,
              } as CSSProperties
            }
            aria-hidden="true"
          >
            <i className="expected" />
            <i className="now" />
          </span>
        )}
        {(contacts.length > 0 || i.to) && (
          <span className="insight-actions">
            {contacts.map((r) => (
              <a
                key={r.id}
                className="mini-btn wa-btn"
                href={whatsappLink(
                  r.tenantPhone,
                  daysFromToday(r.dueDate) < 0
                    ? reminderText(r, owner)
                    : upcomingReminderText(r, owner),
                )}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => haptic()}
                // Starts with what the button shows, so voice control ("tap Send heads-up") finds it.
                aria-label={t(
                  contacts.length > 1
                    ? "Remind {tenantName} on WhatsApp"
                    : "Send heads-up to {tenantName} on WhatsApp",
                  { tenantName: r.tenantName },
                )}
              >
                <I.chat />{" "}
                {contacts.length > 1
                  ? firstName(r.tenantName)
                  : t("Send heads-up")}
              </a>
            ))}
            {i.to && (
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  haptic();
                  nav(i.to!);
                }}
              >
                {t("View")}
              </button>
            )}
          </span>
        )}
      </span>
    </div>
  );
}
