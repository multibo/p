import type { CSSProperties, ReactNode } from "react";
import { Icon, I, type IconName } from "./icons";
import { Spinner } from "./kit";
import { trNode, useLocale, useT } from "../lib/i18n";
import { haptic } from "../lib/ui/perf";

/**
 * Picture cards for the moments worth more than a line of text: an update is ready, what's new, a tip, a note on
 * security, being offline, something that worked or failed. Each scenario has its own small illustration, drawn
 * with CSS and the app's icons (no image files to download), tinted from the theme's tokens, so it looks right in
 * light and dark and under High contrast. Styles: styles/components.css.
 *
 *   <InfoCard art="update" title="Update ready" text="…" primary={{ label: "Update now", run: install }} />
 *   <InfoCard art="tip" layout="compact" title="…" text="…" onDismiss={hide} />
 */
export type CardArt =
  | "update"
  | "downloading"
  | "updated"
  | "whatsNew"
  | "info"
  | "tip"
  | "success"
  | "warning"
  | "error"
  | "offline"
  | "security"
  | "sync"
  | "install"
  | "celebrate"
  | "payment"
  | "reminder";

type Tone =
  | "blue"
  | "indigo"
  | "purple"
  | "green"
  | "orange"
  | "red"
  | "teal"
  | "gray"
  | "pink";

/** Each scene: the colour family, the big icon in the middle and two small ones floating around it. */
const SCENES: Record<
  CardArt,
  { tone: Tone; icon: IconName; chips: [IconName, IconName]; label: string }
> = {
  update: {
    tone: "blue",
    icon: "download",
    chips: ["sparkle", "check"],
    label: "An update is ready",
  },
  downloading: {
    tone: "blue",
    icon: "refresh",
    chips: ["cloudUp", "sparkle"],
    label: "Downloading an update",
  },
  updated: {
    tone: "green",
    icon: "checkCircle",
    chips: ["sparkle", "refresh"],
    label: "Updated",
  },
  whatsNew: {
    tone: "purple",
    icon: "gift",
    chips: ["sparkle", "bolt"],
    label: "What's new",
  },
  info: {
    tone: "teal",
    icon: "info",
    chips: ["chat", "help"],
    label: "Information",
  },
  tip: {
    tone: "orange",
    icon: "bulb",
    chips: ["sparkle", "compass"],
    label: "Tip",
  },
  success: {
    tone: "green",
    icon: "check",
    chips: ["sparkle", "receipt"],
    label: "Done",
  },
  warning: {
    tone: "orange",
    icon: "alert",
    chips: ["clock", "bell"],
    label: "Needs attention",
  },
  error: {
    tone: "red",
    icon: "x",
    chips: ["alert", "refresh"],
    label: "Something went wrong",
  },
  offline: {
    tone: "gray",
    icon: "wifiOff",
    chips: ["cloudUp", "clock"],
    label: "Offline",
  },
  security: {
    tone: "indigo",
    icon: "shield",
    chips: ["lock", "key"],
    label: "Security",
  },
  sync: {
    tone: "teal",
    icon: "cloudUp",
    chips: ["refresh", "check"],
    label: "Syncing",
  },
  install: {
    tone: "blue",
    icon: "install",
    chips: ["device", "sparkle"],
    label: "Install",
  },
  celebrate: {
    tone: "pink",
    icon: "sparkle",
    chips: ["gift", "check"],
    label: "Celebrate",
  },
  payment: {
    tone: "green",
    icon: "rupee",
    chips: ["receipt", "qr"],
    label: "Payment",
  },
  reminder: {
    tone: "purple",
    icon: "bell",
    chips: ["calendar", "chat"],
    label: "Reminder",
  },
};

export interface CardAction {
  label: string;
  run: () => void;
  icon?: IconName;
  busy?: boolean;
  disabled?: boolean;
}

/** The illustration alone (a hero banner, or a small square for compact cards and rows). */
export function InfoArt({
  art,
  size = "hero",
  progress,
  icon,
}: {
  art: CardArt;
  size?: "hero" | "compact";
  /** 0–1: draws a progress ring around the big icon (downloads). */
  progress?: number;
  /** Replaces the scene's big icon. */
  icon?: IconName;
}) {
  const s = SCENES[art];
  const ring = progress !== undefined;
  return (
    <div
      className={`ic-art ${size} tone-${s.tone} art-${art}`}
      aria-hidden="true"
    >
      <span className="ic-glow" />
      <span className="ic-rings" />
      {size === "hero" && (
        <>
          <span className="ic-chip c1">
            <Icon name={s.chips[0]} />
          </span>
          <span className="ic-chip c2">
            <Icon name={s.chips[1]} />
          </span>
          <span className="ic-spark s1" />
          <span className="ic-spark s2" />
          <span className="ic-spark s3" />
        </>
      )}
      <span className="ic-tile">
        <Icon name={icon ?? s.icon} />
        {ring && (
          <svg className="ic-ring" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="46" pathLength={100} />
            <circle
              cx="50"
              cy="50"
              r="46"
              pathLength={100}
              className="fg"
              style={{
                strokeDashoffset:
                  100 - Math.round(Math.max(0, Math.min(1, progress)) * 100),
              }}
            />
          </svg>
        )}
      </span>
    </div>
  );
}

export function InfoCard({
  art,
  layout = "hero",
  eyebrow,
  title,
  text,
  primary,
  secondary,
  onDismiss,
  onClick,
  progress,
  icon,
  children,
  className = "",
  style,
}: {
  art: CardArt;
  layout?: "hero" | "compact";
  eyebrow?: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  primary?: CardAction;
  secondary?: CardAction;
  onDismiss?: () => void;
  /** Makes the whole card a button (compact cards that open a screen). */
  onClick?: () => void;
  progress?: number;
  icon?: IconName;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const t = useT();
  const l = useLocale();
  const s = SCENES[art];
  const button = (a: CardAction, kind: "primary" | "secondary") => (
    <button
      type="button"
      className={`btn ${layout === "hero" ? "md" : "sm"} ${kind === "secondary" ? "gray" : "ic-primary"}`}
      disabled={a.disabled || a.busy}
      onClick={(e) => {
        e.stopPropagation();
        haptic();
        a.run();
      }}
    >
      {a.busy ? <Spinner size={18} /> : a.icon && <Icon name={a.icon} />}
      {t(a.label)}
    </button>
  );
  const body = (
    <>
      <InfoArt art={art} size={layout} progress={progress} icon={icon} />
      <div className="ic-body">
        {eyebrow && <div className="ic-eyebrow">{trNode(eyebrow, l)}</div>}
        <h3 className="ic-title">{trNode(title, l)}</h3>
        {text && <p className="ic-text">{trNode(text, l)}</p>}
        {children}
        {(primary || secondary) && (
          <div className="ic-actions">
            {primary && button(primary, "primary")}
            {secondary && button(secondary, "secondary")}
          </div>
        )}
      </div>
    </>
  );
  const cls = `info-card ${layout} tone-${s.tone} ${onClick ? "tap" : ""} ${className}`;
  return (
    <article
      className={cls}
      style={style}
      aria-label={typeof title === "string" ? t(title) : t(s.label)}
    >
      {onClick ? (
        <button type="button" className="ic-hit" onClick={onClick}>
          {body}
        </button>
      ) : (
        body
      )}
      {onDismiss && (
        <button
          type="button"
          className="ic-close"
          aria-label={t("Dismiss")}
          onClick={() => {
            haptic();
            onDismiss();
          }}
        >
          <I.x />
        </button>
      )}
    </article>
  );
}
