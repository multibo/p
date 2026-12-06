/**
 * Owner Home building blocks: the collapsible bands Home is grouped into, and the compact week strip.
 *
 * - `Band`: a titled group whose open/closed state is remembered per device (localStorage `pos.home.bands`). A closed
 *   band keeps a one-line summary in its header so nothing important disappears.
 * - `WeekStrip`: the next 7 days from the rent ledger (lib/calendar.ts `weekAhead`), each day deep-linking into
 *   `/rent/calendar?day=YYYY-MM-DD`.
 */
import { useId, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { dateLabel, rupees, todayISO } from "../../lib/format";
import { intlLocale, trNode, useLocale, useT } from "../../lib/i18n";
import { haptic } from "../../lib/ui/perf";
import { weekAhead } from "../../lib/calendar";
import type { LedgerRow } from "../../lib/types";
import { I } from "../../components/icons";
import "../../styles/owner.css";

export type BandId = "now" | "month" | "insights";
const KEY = "pos.home.bands";

function readClosed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
function writeClosed(s: Set<string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...s]));
  } catch {
    /* storage blocked: remembered for this visit only */
  }
}

export function Band({
  id,
  title,
  icon,
  count,
  summary,
  action,
  children,
}: {
  id: BandId;
  title: string;
  icon?: ReactNode;
  /** A number pill next to the title (e.g. items that need the owner). */
  count?: number;
  /** One line shown in the header while the band is closed. */
  summary?: ReactNode;
  /** A small text button on the right of the header (shown while open). */
  action?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const body = useId();
  const [open, setOpen] = useState(() => !readClosed().has(id));
  const toggle = () => {
    haptic();
    const closed = readClosed();
    if (open) closed.add(id);
    else closed.delete(id);
    writeClosed(closed);
    setOpen(!open);
  };
  return (
    <section className={`band ${open ? "open" : "closed"}`} data-band={id}>
      <div className="band-head">
        <h2 className="band-h">
          <button
            type="button"
            className="band-toggle"
            aria-expanded={open}
            aria-controls={body}
            onClick={toggle}
          >
            <span className="band-title">
              {icon}
              <span>{t(title)}</span>
              {!!count && <span className="count-pill">{count}</span>}
            </span>
            {!open && summary && (
              <span className="band-summary">{trNode(summary, locale)}</span>
            )}
            <I.chevR className="band-chev" aria-hidden="true" />
          </button>
        </h2>
        {open && action}
      </div>
      <div id={body} className="band-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/** ₹14k / ₹1.2L: short enough for a day cell. */
function short(n: number) {
  if (n >= 100_000) return `₹${(n / 100_000).toFixed(n >= 1_000_000 ? 0 : 1)}L`;
  if (n >= 1000) return `₹${Math.round(n / 1000)}k`;
  return rupees(n);
}

export function WeekStrip({ rows }: { rows: LedgerRow[] }) {
  const t = useT();
  const locale = useLocale();
  const nav = useNavigate();
  const today = todayISO();
  const week = useMemo(() => weekAhead(rows, today, 7), [rows, today]);
  const wd = useMemo(
    () =>
      new Intl.DateTimeFormat(intlLocale(locale), {
        weekday: "short",
        timeZone: "UTC",
      }),
    [locale],
  );
  const total = week.reduce((s, d) => s + d.amount, 0);
  const go = (day?: string) => {
    haptic();
    nav(day ? `/rent/calendar?day=${day}` : "/rent/calendar");
  };
  return (
    <div className="week-card card">
      <div className="between week-head">
        <span className="t-headline">{t("Next 7 days")}</span>
        <button type="button" className="week-all" onClick={() => go()}>
          {total > 0
            ? t("{amount} expected", { amount: rupees(total) })
            : t("Calendar")}
          <I.chevR className="chev" />
        </button>
      </div>
      <ol className="week-strip" aria-label={t("Next 7 days")}>
        {week.map((d) => {
          const n = d.due.length;
          const p = d.promised.length;
          const label = [
            d.day === today ? t("Today") : "",
            // Weekday first, as on the button ("Sat 5"), so the spoken name matches what's visible.
            `${wd.format(new Date(`${d.day}T00:00:00Z`))} ${dateLabel(d.day, true)}`,
            n ? t("{n} due", { n }) : "",
            p ? t("{n} promised", { n: p }) : "",
            d.amount ? rupees(d.amount) : "",
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <li key={d.day}>
              <button
                type="button"
                className={`week-day ${d.day === today ? "today" : ""} ${n || p ? "busy" : ""}`}
                aria-label={label}
                onClick={() => go(d.day)}
              >
                <span className="wd">
                  {wd.format(new Date(`${d.day}T00:00:00Z`))}
                </span>{" "}
                <span className="num">{Number(d.day.slice(8))}</span>
                <span className="cal-dots" aria-hidden="true">
                  {d.due.slice(0, 3).map((r) => (
                    <i key={r.id} className={`dot s-${r.status}`} />
                  ))}
                  {p > 0 && <i className="dot promise" />}
                </span>
                <span className="amt" aria-hidden="true">
                  {d.amount ? short(d.amount) : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
