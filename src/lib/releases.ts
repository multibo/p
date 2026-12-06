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
    date: "2026-12-06",
    title: "pOS is here",
    summary:
      "Rent, tenants, UPI payments, receipts and maintenance in one installable app, on your phone or your laptop.",
    art: "celebrate",
    items: [
      {
        icon: "rupee",
        tone: "var(--green-fill)",
        title: "Rent and UPI payments",
        text: "Track rent each month, confirm UPI payments and share receipts on WhatsApp. Payment QR codes show the amount and the payment note right under the code.",
      },
      {
        icon: "send",
        tone: "var(--green-fill)",
        title: "UPI requests",
        text: "Open any month that's due and tap Request by UPI to send the tenant a QR card for the exact amount, with your UPI ID and a payment link, straight to WhatsApp.",
      },
      {
        icon: "sparkle",
        tone: "var(--accent-fill)",
        title: "Scan a payment screenshot",
        text: "Share a screenshot from WhatsApp or a UPI app and the amount, date, payer and UTR fill in as they're read. Meter photos and bills fill in the same way.",
      },
      {
        icon: "inbox",
        tone: "var(--red-fill)",
        title: "A calm Home",
        text: "Home is grouped into Needs you now, This month and Insights. Fold a band away and pOS keeps a one-line summary in view, with the next 7 days in a week strip.",
      },
      {
        icon: "calendar",
        tone: "var(--accent-fill)",
        title: "Rent calendar",
        text: "Every due date and promised payment for the month, colour-coded by status. Tap a day to see who's due, or use the arrow keys and Page Up/Page Down on a computer.",
      },
      {
        icon: "compass",
        tone: "var(--teal)",
        title: "Daily collection round",
        text: "Start from Home or Rent to chase everyone due today in order of urgency, filter by property or urgency, edit drafts on the spot and finish with a shareable summary.",
      },
      {
        icon: "checkCircle",
        tone: "var(--orange)",
        title: "Promises, follow-ups and on-time streaks",
        text: "Log promises, calls, visits or snoozes from any charge, round card or tenant page, and see each tenant's on-time score and streak. Tenants see their streak on History.",
      },
      {
        icon: "chat",
        tone: "var(--green-fill)",
        title: "Smart WhatsApp reminders",
        text: "Reminders adapt to each month (upcoming heads-ups, missed-promise nudges and overdue follow-ups) and can be edited or copied before sending.",
      },
      {
        icon: "checkCircle",
        tone: "var(--teal)",
        title: "Bulk Rent actions & quick commands",
        text: "Select several unpaid months to remind, log promises, mark cash received or waive late fees together, or type “promise Ravi” in Quick search.",
      },
      {
        icon: "wrench",
        tone: "var(--orange)",
        title: "Requests",
        text: "Tenants report repairs with photos; staff pick them up and close them.",
      },
      {
        icon: "receipt",
        tone: "var(--indigo)",
        title: "Financial years, tax and TDS",
        text: "Pick a financial year in Reports to see rent by tenant for HRA, income from house property and TDS under 194-IB. All of it is in the CSV too.",
      },
      {
        icon: "shield",
        tone: "var(--teal)",
        title: "Typos caught before they're saved",
        text: "Amounts, mobile numbers, UPI IDs, UTRs and dates are checked as you type them. A UTR used before or a second tenant, unit or property with the same name asks for a second look instead of being saved twice.",
      },
      {
        icon: "laptop",
        tone: "var(--indigo)",
        title: "Made for every screen",
        text: "Big buttons and iOS-style motion on phones, and on laptops and tablets a side rail with two columns on every screen.",
      },
      {
        icon: "cloudUp",
        tone: "var(--green-fill)",
        title: "Works offline",
        text: "Entries saved without a connection are sent as soon as you're back online, and updates download only what changed.",
      },
    ],
  },
];

export const currentRelease = (): Release | undefined =>
  RELEASES.find((r) => r.version === __APP_VERSION__);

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
