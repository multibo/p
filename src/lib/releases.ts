/**
 * Release notes for the What's new screen and the card Home shows once after an update. Add the newest release at the
 * top when `version` in package.json goes up; `art` picks the card's illustration (components/InfoCard.tsx).
 */
import type { IconName } from "../components/icons";
import type { CardArt } from "../components/InfoCard";

export interface ReleaseItem {
  icon: IconName;
  /** Icon tile colour (a CSS colour or variable). */
  tone: string;
  title: string;
  text: string;
}
export interface Release {
  version: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  title: string;
  summary: string;
  art: CardArt;
  items: ReleaseItem[];
}

export const RELEASES: Release[] = [
  {
    version: "1.0.0",
    date: "2026-11-30",
    title: "pOS is here",
    summary: "Rent, tenants, UPI payments, receipts and maintenance in one installable app.",
    art: "celebrate",
    items: [
      {
        icon: "rupee",
        tone: "var(--green-fill)",
        title: "Rent and UPI payments",
        text: "Track rent each month, confirm UPI payments and share receipts on WhatsApp.",
      },
      {
        icon: "wrench",
        tone: "var(--orange)",
        title: "Requests",
        text: "Tenants report repairs with photos; staff pick them up and close them.",
      },
      {
        icon: "sparkle",
        tone: "var(--purple-fill)",
        title: "Smart insights on Home",
        text: "A forecast for the month, rent due in the next three days, tenants who often pay late and how collections compare with last month.",
      },
      {
        icon: "chat",
        tone: "var(--accent-fill)",
        title: "Reminders written for you",
        text: "On a rent line, tap Draft reminder for a friendly or firm WhatsApp message in English or Hindi. Edit it before it goes.",
      },
      {
        icon: "receipt",
        tone: "var(--indigo)",
        title: "Financial years, tax and TDS",
        text: "Pick a financial year in Reports to see rent by tenant for HRA, income from house property and TDS under 194-IB. All of it is in the CSV too.",
      },
      {
        icon: "search",
        tone: "var(--teal)",
        title: "Type what you want to do",
        text: "In quick search, type “call Ravi”, “remind Asha” or “paid 12000 Ravi” and the action is ready to go.",
      },
      {
        icon: "cloudUp",
        tone: "var(--green-fill)",
        title: "Works offline",
        text: "Entries saved without a connection are sent as soon as you're back online.",
      },
    ],
  },
];

export const currentRelease = (): Release | undefined => RELEASES.find((r) => r.version === __APP_VERSION__);

const SEEN = "pos.seenRelease";

/**
 * The release to introduce on Home: this version, if the person used an older one on this device and hasn't
 * dismissed it yet. A first visit only records the version (there's nothing "new" to someone who just arrived).
 * Read once per launch (`launchRelease`), so the card doesn't vanish mid-visit when another screen saves something.
 */
export function unseenRelease(): Release | undefined {
  try {
    const seen = localStorage.getItem(SEEN);
    if (!seen) {
      localStorage.setItem(SEEN, __APP_VERSION__);
      return undefined;
    }
    return seen === __APP_VERSION__ ? undefined : currentRelease();
  } catch {
    return undefined;
  }
}

let atLaunch: Release | undefined | null = null;
export function launchRelease(): Release | undefined {
  if (atLaunch === null) atLaunch = unseenRelease();
  return atLaunch;
}

export function markReleaseSeen() {
  atLaunch = undefined;
  try {
    localStorage.setItem(SEEN, __APP_VERSION__);
  } catch {
    /* storage blocked */
  }
}
