import { useSyncExternalStore } from "react";
import { features } from "../features";

/*
 * The guided platform tour: a short walk through the controls each role uses, highlighting the real element on screen
 * (tab bar items, search, inbox, settings) through `data-tour` anchors. It starts by itself the first time someone
 * reaches their first screen, and again from Settings → Help, More → Platform tour, quick search ("tour"), or any
 * link with `?tour=1`. Whether it was seen is remembered on this device per account.
 */

export type TourRole = "owner" | "tenant" | "staff";
export interface TourStep {
  /** `data-tour` value of the element to highlight; no target (or not on screen) shows a centred card. */
  target?: string;
  title: string;
  text: string;
}

const SEEN_KEY = "pos.tour.v1";

function seenList(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function tourSeen(userId: string) {
  return seenList().includes(userId);
}
export function markTourSeen(userId: string) {
  try {
    localStorage.setItem(
      SEEN_KEY,
      JSON.stringify(
        [userId, ...seenList().filter((x) => x !== userId)].slice(0, 20),
      ),
    );
  } catch {
    /* storage blocked: the tour may show again next visit */
  }
}

export function tourSteps(role: TourRole): TourStep[] {
  if (role === "tenant")
    return [
      {
        title: "Welcome to pOS",
        text: "A one-minute look at where everything is. Tap Next to move through it, or Skip if you know your way.",
      },
      {
        target: "tab:/",
        title: "Home: pay your rent",
        text: "See what's due, pay by UPI and tap “I have paid”. Your owner confirms it and your receipt appears.",
      },
      {
        target: "tab:/history",
        title: "History",
        text: "Every payment with its receipt. Download receipts and rent statements for HRA.",
      },
      {
        target: "tab:/requests",
        title: "Requests",
        text: "Something broken? Report it with photos and follow it until it's fixed.",
      },
      {
        target: "tab:/profile",
        title: "Profile",
        text: "Your lease, documents, contact details, settings and sign out.",
      },
      {
        target: "search",
        title: "Search",
        text: "Jump to any screen or start an action from one box.",
      },
      {
        target: "inbox",
        title: "Inbox",
        text: "Payment confirmations, request updates and lease reminders arrive here.",
      },
      {
        title: "You're all set",
        text: "Open this tour again any time from Settings → Help, or search for “tour”.",
      },
    ];
  if (role === "staff")
    return [
      {
        title: "Welcome to pOS",
        text: "A one-minute look at the tools for your units. Tap Next to move through it, or Skip if you know your way.",
      },
      {
        target: "tab:/",
        title: "Today",
        text: "The requests assigned to you and what needs doing first.",
      },
      {
        target: "tab:/requests",
        title: "Requests",
        text: "Every maintenance job with photos and comments. Update the status as you go.",
      },
      {
        target: "tab:/units",
        title: "Units",
        text: "The units you look after, with their tenants and open issues.",
      },
      ...(features.meterReadings
        ? [
            {
              target: "tab:/meters",
              title: "Meters",
              text: "Snap a meter photo and pOS reads the number.",
            },
          ]
        : []),
      {
        target: "tab:/expenses",
        title: "Expenses",
        text: "Log what you spent on repairs and supplies. The owner approves it.",
      },
      {
        target: "search",
        title: "Search",
        text: "Find any request, unit or screen, or raise a request, from one box.",
      },
      {
        target: "settings",
        title: "Settings",
        text: "Profile, language, display, notifications and this tour again.",
      },
      {
        title: "You're all set",
        text: "Open this tour again any time from Settings → Help, or search for “tour”.",
      },
    ];
  return [
    {
      title: "Welcome to pOS",
      text: "A one-minute look at where everything lives. Use Next, or the arrow keys on a computer.",
    },
    {
      target: "tab:/",
      title: "Home: what needs you now",
      text: "Payments to confirm, overdue rent and urgent repairs in one list, plus quick actions like Cash received.",
    },
    {
      target: "tab:/rent",
      title: "Rent",
      text: "Every month's rent for every tenant. Record cash, confirm UPI claims and send WhatsApp reminders.",
    },
    {
      target: "tab:/tenants",
      title: "Tenants",
      text: "Leases, deposits, documents, statements and move-out settlements.",
    },
    {
      target: "tab:/requests",
      title: "Requests",
      text: "Maintenance with photos from tenants and staff. Assign a caretaker and track it until it's done.",
    },
    {
      target: "tab:/more",
      title: "More",
      text: "Properties, expenses, invites, receipts, reports, automations, and Backup & restore.",
    },
    {
      target: "search",
      title: "Search & commands",
      text: "Find any tenant, request or screen, or start an action. On a computer, press Ctrl K or /.",
    },
    {
      target: "inbox",
      title: "Inbox",
      text: "Payment claims, new requests and reminders land here, and on your phone if you turn on push.",
    },
    {
      target: "settings",
      title: "Settings",
      text: "Your profile and UPI ID, language, display, notifications, and this tour again.",
    },
    {
      title: "You're all set",
      text: "Keep a backup from More → Backup & restore. Open this tour again from Settings → Help or search “tour”.",
    },
  ];
}

/* A tiny store so any button (Settings, More, quick search) can start the one tour mounted in App.tsx. */
type State = { role: TourRole; step: number } | null;
let state: State = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function startTour(role: TourRole = "owner") {
  state = { role, step: 0 };
  emit();
}
export function setTourStep(step: number) {
  if (!state) return;
  state = { ...state, step };
  emit();
}
export function endTour() {
  state = null;
  emit();
}
export function useTourState(): State {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
    () => null,
  );
}
