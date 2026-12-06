import { useEffect, useState } from "react";
import { refreshOnScreen, useOldSnapshot } from "../lib/api";
import { tr, useT } from "../lib/i18n";
import { haptic } from "../lib/ui/perf";
import { I } from "./icons";
import { Spinner } from "./kit";

/** navigator.onLine as React state. */
export function useOnline() {
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  useEffect(() => {
    const on = () => setOnline(true),
      off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** "3 days ago", "yesterday", "5 hours ago": how old the numbers from the last session are. */
export function ageText(since: number, now = Date.now()): string {
  const hours = Math.max(1, Math.floor((now - since) / 3_600_000));
  if (hours < 24)
    return hours === 1 ? tr("an hour ago") : tr("{n} hours ago", { n: hours });
  const days = Math.floor(hours / 24);
  return days === 1 ? tr("yesterday") : tr("{n} days ago", { n: days });
}

/**
 * After a few days away the app opens straight into the last session's screens (lib/sync/launch.ts) and refreshes
 * them. While those numbers are old this pill says so, and the figures on screen are dimmed (styles/interactions.css,
 * `.app.has-old-data`), so nobody acts on a days-old balance before the fresh one arrives. If the refresh can't get
 * through, it says that instead and offers a retry. Offline, the offline bar carries the same "Updated …" note.
 */
export function FreshNotice() {
  const t = useT();
  const old = useOldSnapshot();
  const online = useOnline();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const app = document.querySelector(".app");
    app?.classList.toggle("has-old-data", !!old);
    return () => app?.classList.remove("has-old-data");
  }, [old]);

  if (!old || !online) return null;
  const age = ageText(old.since);
  const failed = old.failed && !busy;
  return (
    <div
      className={`fresh-notice${failed ? " failed" : ""}`}
      role="status"
      aria-live="polite"
    >
      {failed ? <I.alert /> : <Spinner size={16} />}
      <span>
        {t(
          failed
            ? "Couldn't refresh · updated {age}"
            : "Refreshing · updated {age}",
          { age },
        )}
      </span>
      {failed && (
        <button
          type="button"
          className="fresh-retry"
          onClick={() => {
            haptic();
            setBusy(true);
            void refreshOnScreen().finally(() => setBusy(false));
          }}
        >
          {t("Try again")}
        </button>
      )}
    </div>
  );
}

/** The offline bar's note: how old the numbers on screen are, when they came from an old snapshot. */
export function OfflineAge() {
  const t = useT();
  const old = useOldSnapshot();
  if (!old) return null;
  return (
    <>
      {" · "}
      {t("Updated {age}", { age: ageText(old.since) })}
    </>
  );
}
