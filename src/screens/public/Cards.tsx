import { useEffect, useState } from "react";
import { Page, Section, Segmented } from "../../components/kit";
import { InfoCard, type CardArt } from "../../components/InfoCard";
import { UpdateStatusCard } from "../../components/UpdateCards";
import { applyDisplay } from "../../lib/ui/display";
import { syncSystemBars } from "../../lib/ui/chrome";

/**
 * Every information-card scenario on one page (/cards), in light and dark, for checking a design change at a glance.
 * The theme switch here is a preview only: leaving the page restores the theme chosen in Settings.
 */
const HERO: { art: CardArt; eyebrow: string; title: string; text: string; action?: string; secondary?: string }[] = [
  {
    art: "update",
    eyebrow: "App update",
    title: "A new version is ready",
    text: "Update now, it takes a second. Otherwise it installs the next time you leave the app.",
    action: "Update now",
    secondary: "Later",
  },
  {
    art: "whatsNew",
    eyebrow: "What's new · v1.0.0",
    title: "A cleaner look, and updates you can see",
    text: "The Android navigation bar now matches the theme, and pOS tells you when a new version is ready.",
    action: "See what's new",
  },
  {
    art: "payment",
    eyebrow: "Payment received",
    title: "₹15,000 from Tenzin Dorjee",
    text: "UPI · B-203 · confirm it to send the receipt on WhatsApp.",
    action: "Confirm",
    secondary: "View",
  },
  {
    art: "celebrate",
    eyebrow: "November",
    title: "All rent collected",
    text: "Every tenant has paid this month. Nice work.",
    action: "Share report",
  },
  {
    art: "offline",
    eyebrow: "Connection",
    title: "You're offline",
    text: "Entries you save now wait on this phone and are sent when you're back online.",
  },
  {
    art: "error",
    eyebrow: "Sync",
    title: "Couldn't send 2 entries",
    text: "The server didn't answer. They're safe on this phone; try again in a moment.",
    action: "Try again",
  },
];

const COMPACT: { art: CardArt; eyebrow: string; title: string; text: string }[] = [
  {
    art: "info",
    eyebrow: "Information",
    title: "Rent is due on the 5th",
    text: "Tenants get a reminder 3 days before, on WhatsApp.",
  },
  {
    art: "tip",
    eyebrow: "Tip",
    title: "Search anything",
    text: "Tap the magnifier to jump to a tenant, request or screen.",
  },
  {
    art: "success",
    eyebrow: "Done",
    title: "Receipt sent",
    text: "Meera Pillai got the receipt for November.",
  },
  {
    art: "warning",
    eyebrow: "Needs attention",
    title: "Lease ends in 12 days",
    text: "Farhan Qureshi · A-104. Renew or plan the move-out.",
  },
  {
    art: "security",
    eyebrow: "Security",
    title: "New sign-in on a Pixel 9",
    text: "If this wasn't you, sign out every other device.",
  },
  { art: "sync", eyebrow: "Syncing", title: "Sending 3 saved entries", text: "This happens in the background." },
  {
    art: "reminder",
    eyebrow: "Reminder",
    title: "4 reminders to send",
    text: "Tenzin, Farhan, Meera and one more.",
  },
  {
    art: "install",
    eyebrow: "Install",
    title: "Add pOS to your Home Screen",
    text: "One-tap access, full screen, no app store needed.",
  },
  {
    art: "downloading",
    eyebrow: "App update",
    title: "Downloading the new version",
    text: "Keep using pOS as usual.",
  },
  { art: "updated", eyebrow: "App update", title: "pOS was updated", text: "You're on version 1.0.0." },
];

type Theme = "auto" | "light" | "dark";

export default function Cards() {
  const [theme, setTheme] = useState<Theme>(() => {
    const t = document.documentElement.dataset.theme;
    return t === "light" || t === "dark" ? t : "auto";
  });
  const [progress, setProgress] = useState(0.35);
  const [hidden, setHidden] = useState<string[]>([]);
  const hide = (title: string) => setHidden((h) => [...h, title]);
  useEffect(() => {
    const d = document.documentElement.dataset;
    if (theme === "auto") delete d.theme;
    else d.theme = theme;
    requestAnimationFrame(syncSystemBars);
  }, [theme]);
  // Back to the theme chosen in Settings.
  useEffect(() => () => applyDisplay(), []);
  useEffect(() => {
    const id = setInterval(() => setProgress((p) => (p >= 1 ? 0.1 : Math.min(1, p + 0.15))), 900);
    return () => clearInterval(id);
  }, []);
  return (
    <Page title="Cards" eyebrow="Information cards" back tabs={false} search={false}>
      <Section>
        <Segmented
          label="Theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "auto", label: "Auto" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      </Section>

      <Section title="App updates">
        <div className="ic-grid">
          <UpdateStatusCard />
          <InfoCard
            art="downloading"
            eyebrow="App update"
            title="Downloading the new version"
            text="It downloads in the background. Keep using pOS as usual."
            progress={progress}
          />
        </div>
      </Section>

      <Section title="Picture cards">
        <div className="ic-grid">
          {HERO.filter((c) => !hidden.includes(c.title)).map((c) => (
            <InfoCard
              key={c.title}
              art={c.art}
              eyebrow={c.eyebrow}
              title={c.title}
              text={c.text}
              primary={c.action ? { label: c.action, run: () => undefined } : undefined}
              secondary={c.secondary ? { label: c.secondary, run: () => undefined } : undefined}
              onDismiss={c.action ? undefined : () => hide(c.title)}
            />
          ))}
        </div>
      </Section>

      <Section
        title="Compact cards"
        action={hidden.length > 0 ? <button onClick={() => setHidden([])}>Show all</button> : undefined}
      >
        <div className="ic-grid">
          {COMPACT.filter((c) => !hidden.includes(c.title)).map((c) => (
            <InfoCard
              key={c.title}
              art={c.art}
              layout="compact"
              eyebrow={c.eyebrow}
              title={c.title}
              text={c.text}
              onDismiss={() => hide(c.title)}
            />
          ))}
        </div>
      </Section>
    </Page>
  );
}
