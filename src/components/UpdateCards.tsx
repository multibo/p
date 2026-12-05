import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { InfoCard, type CardArt, type CardAction } from "./InfoCard";
import {
  checkForUpdate,
  installUpdate,
  useAppUpdate,
  type UpdateStatus,
} from "../lib/sync/appUpdate";
import { launchRelease, markReleaseSeen } from "../lib/releases";
import { dateLabel, relTime } from "../lib/format";
import { useT } from "../lib/i18n";

/* App update cards: the status card (Settings, What's new), and the two Home shows only when there's news. */

const COPY: Record<
  UpdateStatus,
  { art: CardArt; title: string; text: string }
> = {
  unsupported: {
    art: "info",
    title: "Always the latest version",
    text: "This browser loads the newest pOS every time you open it, so there's nothing to install.",
  },
  idle: {
    art: "downloading",
    title: "Checking for updates…",
    text: "This takes a moment.",
  },
  checking: {
    art: "downloading",
    title: "Checking for updates…",
    text: "This takes a moment.",
  },
  downloading: {
    art: "downloading",
    title: "Downloading the new version",
    text: "It downloads in the background. Keep using pOS as usual.",
  },
  ready: {
    art: "update",
    title: "A new version is ready",
    text: "Update now, it takes a second. Otherwise it installs the next time you leave the app.",
  },
  installing: {
    art: "update",
    title: "Installing the update…",
    text: "pOS restarts in a moment.",
  },
  current: {
    art: "updated",
    title: "pOS is up to date",
    text: "New versions download quietly and install when you're not using the app.",
  },
  offline: {
    art: "offline",
    title: "You're offline",
    text: "pOS checks for updates as soon as you're back online.",
  },
  error: {
    art: "error",
    title: "Couldn't check for updates",
    text: "Check your connection and try again.",
  },
};

/** Version, status and the Check / Update now buttons. */
export function UpdateStatusCard({
  layout = "hero",
}: {
  layout?: "hero" | "compact";
}) {
  const t = useT();
  const { status, checkedAt } = useAppUpdate();
  const [, tick] = useState(0);
  // Keep "checked 2m ago" fresh while the card is on screen.
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  const c = COPY[status];
  const busy =
    status === "checking" || status === "idle" || status === "installing";
  const primary: CardAction | undefined =
    status === "ready" || status === "installing"
      ? {
          label: "Update now",
          icon: "download",
          run: installUpdate,
          busy: status === "installing",
        }
      : status === "unsupported"
        ? undefined
        : {
            label: busy ? "Checking…" : "Check for updates",
            icon: "refresh",
            busy,
            run: () => void checkForUpdate(),
          };
  const meta = [
    t("Version {v}", { v: __APP_VERSION__ }),
    checkedAt && status !== "unsupported"
      ? t("checked {when}", { when: t(relTime(new Date(checkedAt))) })
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <InfoCard
      art={c.art}
      layout={layout}
      eyebrow={meta}
      title={c.title}
      text={c.text}
      primary={primary}
      className="update-status"
    />
  );
}

/** Home: shown while a downloaded version waits, with a one-tap switch. "Later" hides it until the next launch. */
let laterThisVisit = false;
export function UpdateReadyCard() {
  const { status } = useAppUpdate();
  const [later, setLater] = useState(laterThisVisit);
  if (later || (status !== "ready" && status !== "installing")) return null;
  return (
    <section className="section">
      <InfoCard
        art="update"
        layout="compact"
        eyebrow="App update"
        title="A new version of pOS is ready"
        text="It takes a second, and nothing you've saved is lost."
        primary={{
          label: "Update now",
          icon: "download",
          run: installUpdate,
          busy: status === "installing",
        }}
        secondary={{
          label: "Later",
          run: () => {
            laterThisVisit = true;
            setLater(true);
          },
        }}
      />
    </section>
  );
}

/** Home: once after an update, what changed in this version. */
export function WhatsNewCard() {
  const nav = useNavigate();
  const [release, setRelease] = useState(launchRelease);
  if (!release) return null;
  const close = () => {
    markReleaseSeen();
    setRelease(undefined);
  };
  return (
    <section className="section">
      <InfoCard
        art={release.art}
        eyebrow={`What's new · v${release.version}`}
        title={release.title}
        text={release.summary}
        primary={{
          label: "See what's new",
          icon: "gift",
          run: () => {
            close();
            nav("/whats-new");
          },
        }}
        onDismiss={close}
      />
    </section>
  );
}

/** "29 Nov 2026" for a release date. */
export const releaseDate = (iso: string) => dateLabel(iso, true);
