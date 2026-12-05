import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { useApi } from "../lib/api";
import { useAuth } from "../lib/auth";
import { features } from "../lib/features";
import { phoneLabel, rupees } from "../lib/format";
import { balanceReminderText, telLink, whatsappLink } from "../lib/links";
import { matchPeople, parseIntent } from "../lib/smart/intent";
import { haptic } from "../lib/ui/perf";
import { tr, useT } from "../lib/i18n";
import { startTour } from "../lib/ui/tour";
import type { RequestListItem, TenantListItem } from "../lib/types";
import { Icon, I, type IconName } from "./icons";
import "../styles/quicksearch.css";

/*
 * Quick search: one box to jump anywhere. ⌘K / Ctrl+K (or "/") opens it from any screen; owners also get a search
 * button on Home. It finds tenants (by name, unit, property or phone), maintenance requests, screens and common
 * actions, ranks them by how well they match, and remembers the last few things opened on this device.
 */

type Item = {
  id: string;
  group:
    "Smart actions" | "Recent" | "Actions" | "Tenants" | "Requests" | "Go to";
  title: string;
  sub?: string;
  icon: IconName;
  tint: string;
  to: string;
  /** Extra words that should match (phone digits, synonyms). */
  keywords?: string;
  /** A trailing quick action (call the tenant). */
  tel?: string;
  /** Runs instead of navigating (e.g. starting the platform tour). */
  run?: () => void;
};

const RECENT_KEY = "pos.recent";
const ORDER: Item["group"][] = [
  "Smart actions",
  "Recent",
  "Actions",
  "Tenants",
  "Requests",
  "Go to",
];

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v)
      ? v.filter((x) => typeof x === "string").slice(0, 5)
      : [];
  } catch {
    return [];
  }
}
function pushRecent(id: string) {
  try {
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 5)),
    );
  } catch {
    /* storage blocked */
  }
}

const norm = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** 0 = no match. Higher is better: title prefix beats word prefix beats anywhere; every word typed must match. */
function score(
  item: Pick<Item, "title" | "sub" | "keywords">,
  query: string,
): number {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const title = norm(item.title);
  // Screen and action titles also match in the current language (tr() returns names and other data unchanged).
  const local = norm(tr(item.title));
  const hay = `${title} ${local === title ? "" : `${local} `}${norm(item.sub ?? "")} ${norm(item.keywords ?? "")}`;
  let total = 0;
  for (const w of words) {
    const digits = w.replace(/\D/g, "");
    if (title.startsWith(w) || local.startsWith(w)) total += 6;
    else if (
      new RegExp(
        `(^|[\\s,·(-])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
      ).test(hay)
    )
      total += 4;
    else if (hay.includes(w)) total += 2;
    else if (digits.length >= 4 && hay.replace(/\D/g, "").includes(digits))
      total += 3;
    else return 0;
  }
  return total;
}

function useItems(open: boolean) {
  const { me } = useAuth();
  const role = me?.profile?.role ?? "owner";
  const tenants = useApi<TenantListItem[]>(
    open && role === "owner" ? "/api/tenants" : null,
  );
  const requests = useApi<RequestListItem[]>(open ? "/api/requests" : null);

  return useMemo(() => {
    const items: Item[] = [];
    const go = (
      title: string,
      to: string,
      icon: IconName,
      tint: string,
      keywords = "",
    ) =>
      items.push({
        id: `go:${to}`,
        group: "Go to",
        title,
        to,
        icon,
        tint,
        keywords,
      });
    const act = (
      title: string,
      to: string,
      icon: IconName,
      tint: string,
      keywords = "",
    ) =>
      items.push({
        id: `act:${to}`,
        group: "Actions",
        title,
        to,
        icon,
        tint,
        keywords,
      });

    if (role === "owner") {
      act(
        "Scan a payment screenshot",
        "/scan",
        "sparkle",
        "var(--purple)",
        "ai upi gpay phonepe paytm whatsapp proof receipt utr record payment",
      );
      act(
        "Add a tenant",
        "/tenants?new=1",
        "userPlus",
        "var(--green)",
        "new tenant lease move in",
      );
      act(
        "Raise a maintenance request",
        "/requests?new=1",
        "wrench",
        "var(--orange)",
        "repair complaint issue new",
      );
      act(
        "Add a property",
        "/more/properties?new=1",
        "building",
        "var(--indigo)",
        "new unit flat house",
      );
      act(
        "Invite someone",
        "/more/invites?new=1",
        "send",
        "var(--teal)",
        "staff tenant join link",
      );
      act(
        "Verify a receipt",
        "/verify",
        "shield",
        "var(--purple)",
        "check qr genuine",
      );
      go("Home", "/", "home", "var(--accent)", "dashboard today");
      go(
        "Collection round",
        "/collect",
        "compass",
        "var(--accent)",
        "collect today round chase promise followup",
      );
      go(
        "Promises & follow-ups",
        "/rent?view=followups",
        "calendar",
        "var(--purple)",
        "promise snooze hold later followup",
      );
      go(
        "Rent",
        "/rent",
        "rupee",
        "var(--green)",
        "ledger due overdue collect payments",
      );
      go(
        "Rent calendar",
        "/rent/calendar",
        "calendar",
        "var(--accent)",
        "calendar month due dates schedule promises",
      );
      go(
        "Overdue rent",
        "/rent?view=overdue",
        "alert",
        "var(--red)",
        "late unpaid pending defaulters chase",
      );
      go(
        "Payments to confirm",
        "/rent?view=awaiting",
        "checkCircle",
        "var(--purple)",
        "awaiting claims i have paid verify",
      );
      go("Tenants", "/tenants", "people", "var(--accent)");
      go("Requests", "/requests", "wrench", "var(--orange)", "maintenance");
      go(
        "Properties and units",
        "/more/properties",
        "building",
        "var(--indigo)",
      );
      go(
        "Expenses",
        "/more/expenses",
        "wallet",
        "var(--brown)",
        "costs bills spend",
      );
      go("Invites", "/more/invites", "send", "var(--teal)");
      go(
        "Receipts and documents",
        "/more/receipts",
        "receipt",
        "var(--purple)",
        "pdf agreement",
      );
      if (features.meterReadings)
        go(
          "Meter readings",
          "/more/meters",
          "gauge",
          "var(--yellow)",
          "electricity water",
        );
      go(
        "Automations",
        "/more/automations",
        "bolt",
        "var(--orange)",
        "reminders late fee",
      );
      go(
        "Reports",
        "/more/reports",
        "chart",
        "var(--accent)",
        "income profit tax",
      );
      go(
        "Recurring charges",
        "/more/recurring",
        "calendar",
        "var(--mint)",
        "maintenance parking",
      );
      go("Statements", "/more/statements", "receipt", "var(--indigo)");
      go("Unit QR codes", "/more/qr", "qr", "var(--label)", "print sticker");
      go(
        "Backup",
        "/more/backup",
        "cloudUp",
        "var(--gray-text)",
        "export json download",
      );
    } else if (role === "staff") {
      act(
        "Scan the bill with AI",
        "/expenses?new=1",
        "sparkle",
        "var(--purple)",
        "ai bill invoice receipt expense photo",
      );
      if (features.meterReadings)
        act(
          "Scan a meter",
          "/meters",
          "sparkle",
          "var(--teal)",
          "ai meter photo electricity water reading",
        );
      act(
        "Raise a maintenance request",
        "/requests?new=1",
        "wrench",
        "var(--orange)",
        "repair new",
      );
      go("Today", "/", "home", "var(--accent)");
      go("Requests", "/requests", "wrench", "var(--orange)", "maintenance");
      go("Units", "/units", "building", "var(--indigo)");
      if (features.meterReadings)
        go(
          "Meter readings",
          "/meters",
          "gauge",
          "var(--yellow)",
          "electricity water",
        );
      go("Expenses", "/expenses", "wallet", "var(--brown)");
    } else {
      act(
        "Report a payment with a screenshot",
        "/scan",
        "sparkle",
        "var(--purple)",
        "ai upi gpay phonepe paytm proof paid utr",
      );
      act(
        "Raise a maintenance request",
        "/requests?new=1",
        "wrench",
        "var(--orange)",
        "repair complaint new",
      );
      go("Home", "/", "home", "var(--accent)", "pay rent due");
      go(
        "Payment history",
        "/history",
        "clock",
        "var(--green)",
        "receipts paid",
      );
      go("Requests", "/requests", "wrench", "var(--orange)");
      go("My lease", "/lease", "key", "var(--indigo)", "agreement");
      go("Statements", "/statements", "receipt", "var(--purple)");
      go("Profile", "/profile", "person", "var(--accent)");
    }
    items.push({
      id: "act:tour",
      group: "Actions",
      title: "Take the platform tour",
      to: "",
      icon: "compass",
      tint: "var(--teal)",
      keywords: "help guide how to start tutorial walkthrough features",
      run: () => startTour(role),
    });
    go("Notifications", "/notifications", "bell", "var(--red)");
    go(
      "Settings",
      "/settings",
      "gear",
      "var(--gray-text)",
      "display theme dark text size contrast language password gestures swipe long press",
    );

    for (const t of tenants.data ?? []) {
      const bits = [
        t.unitLabel &&
          `${t.unitLabel}${t.propertyName ? `, ${t.propertyName}` : ""}`,
      ];
      if (t.overdue && t.balance) bits.push(`${rupees(t.balance)} overdue`);
      else if (t.awaiting) bits.push("payment to confirm");
      else if (!t.active) bits.push("moved out");
      items.push({
        id: `t:${t.id}`,
        group: "Tenants",
        title: t.fullName,
        sub: bits.filter(Boolean).join(" · ") || phoneLabel(t.phone),
        icon: "person",
        tint: t.overdue
          ? "var(--red)"
          : t.awaiting
            ? "var(--purple)"
            : "var(--accent)",
        to: `/tenants/${t.id}`,
        keywords: `${t.phone} ${t.propertyName} ${t.unitLabel}`,
        tel: t.phone || undefined,
      });
    }
    for (const r of requests.data ?? []) {
      items.push({
        id: `r:${r.id}`,
        group: "Requests",
        title: r.title,
        sub: [
          r.unitLabel,
          r.status.replace(/_/g, " "),
          r.priority === "high" ? "urgent" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        icon: "wrench",
        tint: r.priority === "high" ? "var(--red)" : "var(--orange)",
        to: `/requests/${r.id}`,
        keywords: `${r.propertyName} ${r.raisedByName} ${r.assignedName} ${r.status}`,
      });
    }
    return {
      items,
      loading: tenants.loading || requests.loading,
      tenants: tenants.data ?? [],
      role,
    };
  }, [role, tenants.data, tenants.loading, requests.data, requests.loading]);
}

const openLink = (href: string) => {
  if (/^https?:/.test(href)) window.open(href, "_blank", "noopener,noreferrer");
  else window.location.href = href;
};

/**
 * Smart commands (lib/smart/intent.ts): "call ravi", "remind asha", "paid 12000 ravi" become one ready action per
 * matching tenant, listed above everything else.
 */
function smartItems(
  query: string,
  tenants: TenantListItem[],
  owner: string,
  nav: (to: string) => void,
): Item[] {
  const intent = parseIntent(query);
  if (!intent) return [];
  const people = matchPeople(
    intent.name,
    tenants.filter((t) => t.active || intent.verb !== "record"),
  );
  const out: Item[] = [];
  for (const t of people) {
    const base = { group: "Smart actions" as const, to: "", keywords: "" };
    const where = [t.unitLabel, t.propertyName].filter(Boolean).join(", ");
    if (intent.verb === "call" && t.phone)
      out.push({
        ...base,
        id: `s:call:${t.id}`,
        title: tr("Call {name}", { name: t.fullName }),
        sub: phoneLabel(t.phone),
        icon: "phone",
        tint: "var(--accent)",
        run: () => openLink(telLink(t.phone)),
      });
    else if (intent.verb === "whatsapp" && t.phone)
      out.push({
        ...base,
        id: `s:wa:${t.id}`,
        title: tr("WhatsApp {name}", { name: t.fullName }),
        sub: phoneLabel(t.phone),
        icon: "chat",
        tint: "#25d366",
        run: () => openLink(whatsappLink(t.phone, "")),
      });
    else if (intent.verb === "remind" && t.phone)
      out.push({
        ...base,
        id: `s:remind:${t.id}`,
        title: tr("Remind {name} on WhatsApp", { name: t.fullName }),
        sub: t.balance
          ? tr("{amount} pending · message written for you", {
              amount: rupees(t.balance),
            })
          : tr("Nothing due right now · opens a blank message"),
        icon: "chat",
        tint: "#25d366",
        run: () =>
          openLink(
            whatsappLink(
              t.phone,
              t.balance ? balanceReminderText(t, owner) : "",
            ),
          ),
      });
    else if (intent.verb === "promise")
      out.push({
        ...base,
        id: `s:promise:${t.id}`,
        title: tr("Log promise from {name}", { name: t.fullName }),
        sub: t.balance
          ? tr("{amount} due · {where}", { amount: rupees(t.balance), where })
          : where,
        icon: "calendar",
        tint: "var(--purple)",
        run: () => nav(`/rent?tenant=${t.id}&followup=promise`),
      });
    else if (intent.verb === "snooze")
      out.push({
        ...base,
        id: `s:snooze:${t.id}`,
        title: tr("Follow up later with {name}", { name: t.fullName }),
        sub: t.balance
          ? tr("{amount} due · {where}", { amount: rupees(t.balance), where })
          : where,
        icon: "clock",
        tint: "var(--orange)",
        run: () => nav(`/rent?tenant=${t.id}&followup=snooze`),
      });
    else if (intent.verb === "record")
      out.push({
        ...base,
        id: `s:record:${t.id}`,
        title: intent.amount
          ? tr("Record {amount} from {name}", {
              amount: rupees(intent.amount),
              name: t.fullName,
            })
          : tr("Record a payment from {tenantName}", {
              tenantName: t.fullName,
            }),
        sub: t.balance
          ? tr("{amount} due · {where}", { amount: rupees(t.balance), where })
          : where,
        icon: "rupee",
        tint: "var(--green)",
        run: () =>
          nav(
            `/rent?tenant=${t.id}&record=1${intent.amount ? `&amount=${intent.amount}` : ""}`,
          ),
      });
  }
  return out;
}

/** Opens the quick search from anywhere with ⌘K / Ctrl+K or "/" (when not typing in a field). */
function useQuickSearchHotkey(setOpen: (v: boolean) => void) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen(true);
      } else if (
        e.key === "/" &&
        !typing &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);
}

/* A tiny shared open/close store, so the Home button and the global hotkey drive the same dialog. */
let openState = false;
const subs = new Set<(v: boolean) => void>();
export function openQuickSearch(v = true) {
  openState = v;
  subs.forEach((f) => f(v));
}

/** Mounted once per signed-in app (App.tsx). */
export function QuickSearch() {
  const [open, setOpen] = useState(openState);
  useEffect(() => {
    subs.add(setOpen);
    return () => {
      subs.delete(setOpen);
    };
  }, []);
  const set = useCallback((v: boolean) => openQuickSearch(v), []);
  useQuickSearchHotkey(set);
  if (!open) return null;
  return createPortal(<Palette onClose={() => set(false)} />, document.body);
}

function Palette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { items, loading, tenants, role } = useItems(true);
  const { me } = useAuth();
  const owner = me?.profile?.fullName || "Owner";
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(document.activeElement);
  const id = useId();
  const t = useT();
  // Phones browse more than they type: show every screen when the box is empty, not just the first six.
  const touch = useMemo(() => matchMedia("(pointer: coarse)").matches, []);

  useEffect(() => {
    input.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const back = returnTo.current;
    return () => {
      document.body.style.overflow = prev;
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);

  const results = useMemo(() => {
    const query = q.trim();
    if (!query) {
      const recent = readRecent()
        .map((rid) => items.find((i) => i.id === rid))
        .filter((i): i is Item => !!i)
        .map((i) => ({ ...i, group: "Recent" as const }));
      const shown = new Set(recent.map((r) => r.id));
      return [
        ...recent,
        ...items.filter((i) => i.group === "Actions" && !shown.has(i.id)),
        ...items
          .filter((i) => i.group === "Go to" && !shown.has(i.id))
          .slice(0, touch ? undefined : 6),
      ];
    }
    const smart =
      role === "owner" ? smartItems(query, tenants, owner, nav) : [];
    return [
      ...smart,
      ...items
        .map((i) => ({ i, s: score(i, query) }))
        .filter((x) => x.s > 0)
        .sort(
          (a, b) =>
            ORDER.indexOf(a.i.group) - ORDER.indexOf(b.i.group) || b.s - a.s,
        )
        .reduce<Item[]>((acc, x) => {
          // At most 6 per group keeps the list scannable.
          if (acc.filter((y) => y.group === x.i.group).length < 6)
            acc.push(x.i);
          return acc;
        }, []),
    ];
  }, [q, items, touch, role, tenants, owner, nav]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-i="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    haptic();
    if (item.run) {
      onClose();
      item.run();
      return;
    }
    pushRecent(item.id);
    onClose();
    nav(item.to);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Home" && results.length) {
      setActive(0);
    } else if (e.key === "End" && results.length) {
      setActive(results.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(results[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      // Keep focus inside the dialog: the input is the only stop, the list is driven by the arrows.
      e.preventDefault();
    }
  };

  let lastGroup = "";
  return (
    <div
      className="qs-root"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="qs"
        role="dialog"
        aria-modal="true"
        aria-label={t("Quick search")}
      >
        <div className="qs-bar">
          <div className="qs-field">
            <I.search aria-hidden="true" />
            <input
              ref={input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t("Search tenants, requests, screens…")}
              aria-label={t("Search")}
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-list`}
              aria-activedescendant={
                results[active] ? `${id}-${active}` : undefined
              }
              aria-autocomplete="list"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="go"
              type="search"
            />
            {q && (
              <button
                type="button"
                className="qs-clear"
                aria-label={t("Clear search")}
                onClick={() => {
                  setQ("");
                  input.current?.focus();
                }}
              >
                <I.x aria-hidden="true" />
              </button>
            )}
          </div>
          <button
            type="button"
            className="qs-close"
            onClick={onClose}
            aria-label={t("Close search")}
            title={t("Close")}
          >
            <I.x aria-hidden="true" />
            <span className="qs-close-text">{t("Close")}</span>
          </button>
        </div>
        <div
          className="qs-list"
          id={`${id}-list`}
          role="listbox"
          aria-label={t("Results")}
          ref={list}
          // Scrolling the results on a phone puts the keyboard away so more of them fit, as in native apps.
          onTouchMove={() =>
            document.activeElement === input.current && input.current?.blur()
          }
        >
          {results.map((r, i) => {
            const head = r.group !== lastGroup ? r.group : "";
            lastGroup = r.group;
            return (
              <div key={`${r.group}-${r.id}`} role="presentation">
                {head && (
                  <div className="qs-group" role="presentation">
                    {t(head)}
                  </div>
                )}
                <div
                  id={`${id}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={i === active}
                  className={`qs-item ${i === active ? "on" : ""} ${r.group === "Smart actions" ? "smart" : ""}`}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => choose(r)}
                >
                  <span className="qs-ic" style={{ background: r.tint }}>
                    <Icon name={r.icon} />
                  </span>
                  <span className="qs-text">
                    <span className="qs-title">
                      {/^[trs]:/.test(r.id) ? r.title : t(r.title)}
                    </span>
                    {r.sub && <span className="qs-sub">{r.sub}</span>}
                  </span>
                  {r.tel && (
                    <a
                      className="qs-call"
                      href={telLink(r.tel)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={t("Call {name}", { name: r.title })}
                      tabIndex={-1}
                    >
                      <I.phone aria-hidden="true" />
                    </a>
                  )}
                  {i === active && (
                    <span className="qs-enter" aria-hidden="true">
                      ↵
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {!results.length && (
            <div className="qs-empty" role="status">
              {loading
                ? t("Searching…")
                : t(
                    "Nothing matches “{q}”. Try a name, unit, phone number or screen.",
                    { q: q.trim() },
                  )}
              {!loading && role === "owner" && (
                <span style={{ display: "block", marginTop: 8 }}>
                  {t(
                    "Tip: type a command like “call Ravi”, “remind Asha” or “paid 12000 Ravi”.",
                  )}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="qs-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t("move")}
          </span>
          <span>
            <kbd>↵</kbd> {t("open")}
          </span>
          <span>
            <kbd>Esc</kbd> {t("close")}
          </span>
          <span className="qs-tip">
            <kbd>/</kbd> {t("or")} <kbd>Ctrl K</kbd> {t("anywhere")}
          </span>
        </div>
      </div>
    </div>
  );
}
