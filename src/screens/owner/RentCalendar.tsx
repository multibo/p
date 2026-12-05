/**
 * Rent calendar: the month as a grid, with every charge on its due day and every promised payment on the
 * day the tenant promised it. Built on the same /api/ledger response as Rent, so it works offline from the cached
 * copy and needs no new server code. Tapping a charge opens the usual ChargeSheet.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useApi } from "../../lib/api";
import { dateLabel, monthLabel, rupees, todayISO } from "../../lib/format";
import { intlLocale, useLocale, useT } from "../../lib/i18n";
import { haptic } from "../../lib/ui/perf";
import type { ChargeStatus, LedgerResponse, LedgerRow } from "../../lib/types";
import { dayForKey, monthCells, shiftMonth } from "../../lib/calendar";
import {
  Avatar,
  Empty,
  ErrorState,
  NavButton,
  Page,
  Section,
  Skeleton,
  StatusPill,
} from "../../components/kit";
import { I } from "../../components/icons";
import { ChargeSheet } from "./ChargeSheet";
import "../../styles/owner.css";
import "../../styles/calendar.css";

/** Loudest first: a day shows the colours of its most urgent charges. */
const RANK: Record<ChargeStatus, number> = {
  overdue: 0,
  awaiting: 1,
  partial: 2,
  due: 3,
  upcoming: 4,
  paid: 5,
};

interface DayInfo {
  due: LedgerRow[];
  promised: LedgerRow[];
}

export default function RentCalendar() {
  const t = useT();
  const locale = useLocale();
  const nav = useNavigate();
  const { data, error, loading, reload } =
    useApi<LedgerResponse>("/api/ledger");
  const today = todayISO();
  // `?day=YYYY-MM-DD` (from the week strip on Home) opens the calendar on that day.
  const [params] = useSearchParams();
  const wantDay = /^\d{4}-\d{2}-\d{2}$/.test(params.get("day") ?? "")
    ? params.get("day")!
    : null;
  const [month, setMonth] = useState((wantDay ?? today).slice(0, 7));
  const [prop, setProp] = useState(0);
  const [picked, setPicked] = useState<string | null>(wantDay);
  const [charge, setCharge] = useState<number | null>(null);

  const rows = useMemo(
    () =>
      (data?.rows ?? []).filter((r) => !prop || r.propertyId === prop),
    [data, prop],
  );

  // Every charge due in this month, and every promise that falls in it (a promise can be for an older month).
  const days = useMemo(() => {
    const map = new Map<string, DayInfo>();
    const at = (d: string) => {
      let v = map.get(d);
      if (!v) map.set(d, (v = { due: [], promised: [] }));
      return v;
    };
    for (const r of rows) {
      if (r.dueDate.startsWith(month)) at(r.dueDate.slice(0, 10)).due.push(r);
      const p = r.followUp?.promiseOn;
      if (p && p.startsWith(month) && r.balance > 0)
        at(p.slice(0, 10)).promised.push(r);
    }
    for (const v of map.values())
      v.due.sort((a, b) => RANK[a.status] - RANK[b.status]);
    return map;
  }, [rows, month]);

  // Totals follow the charge month, exactly as on Rent.
  const monthRows = rows.filter((r) => r.month === month);
  const totals = monthRows.reduce(
    (s, r) => ({
      due: s.due + r.amount,
      paid: s.paid + r.paid,
      left: s.left + r.balance,
    }),
    { due: 0, paid: 0, left: 0 },
  );
  const progress = totals.due ? Math.min(1, totals.paid / totals.due) : 0;

  // The day whose list shows below the grid: the one tapped, else today, else the first day with something on it.
  const firstBusy = [...days.keys()].sort()[0] ?? null;
  const selected =
    picked && picked.startsWith(month)
      ? picked
      : today.startsWith(month)
        ? today
        : firstBusy;
  const info = selected ? days.get(selected) : undefined;

  const weekdays = useMemo(() => {
    const f = new Intl.DateTimeFormat(intlLocale(locale), {
      weekday: "narrow",
      timeZone: "UTC",
    });
    // 1 Nov 2026 is a Sunday.
    return Array.from({ length: 7 }, (_, i) =>
      f.format(new Date(Date.UTC(2026, 10, 1 + i))),
    );
  }, [locale]); // eslint-disable-line react-hooks/exhaustive-deps

  const cells = useMemo(() => monthCells(month), [month]);

  const go = (by: number) => {
    haptic();
    setPicked(null);
    setMonth((m) => shiftMonth(m, by));
  };

  // Keyboard: the grid is one tab stop on the selected day (else the 1st). Arrow keys move a day or a
  // week, Home/End to the start/end of the week, PageUp/PageDown a month (Shift: a year); moving past the edge of
  // the month turns the page. Focus follows the new day once it renders.
  const grid = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const focusDay = selected ?? `${month}-01`;
  const onGridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-day]")
      ?.dataset.day;
    if (!from) return;
    const to = dayForKey(from, e.key, e.shiftKey);
    if (!to) return;
    e.preventDefault();
    refocus.current = true;
    if (to.slice(0, 7) !== month) setMonth(to.slice(0, 7));
    setPicked(to);
  };
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    grid.current
      ?.querySelector<HTMLElement>(`[data-day="${focusDay}"]`)
      ?.focus();
  }, [focusDay]);

  return (
    <Page
      title="Rent calendar"
      eyebrow={monthLabel(month, true)}
      back={wantDay ? true : "/rent"}
      right={
        month !== today.slice(0, 7) ? (
          <NavButton
            icon="calendar"
            label="Today"
            onClick={() => {
              setPicked(null);
              setMonth(today.slice(0, 7));
            }}
          />
        ) : undefined
      }
    >
      {loading ? (
        <Section>
          <div className="sk" style={{ height: 320, borderRadius: 24 }} />
          <div style={{ height: 16 }} />
          <Skeleton rows={3} />
        </Section>
      ) : error || !data ? (
        <ErrorState
          error={error ?? { message: "Couldn't load the calendar." }}
          retry={reload}
        />
      ) : !data.rows.length ? (
        <Empty
          icon="calendar"
          title="Nothing on the calendar yet"
          text="Add a tenant with a monthly rent and due day, and each month's due dates and promises show up here."
          action={
            <button
              className="btn md auto"
              onClick={() => nav("/tenants?new=1")}
            >
              <I.userPlus /> {t("Add tenant")}
            </button>
          }
        />
      ) : (
        <>
          {data.properties.length > 1 && (
            <div className="filters">
              <div className="chips" role="group" aria-label={t("Property")}>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={!prop}
                  onClick={() => setProp(0)}
                >
                  {t("All properties")}
                </button>
                {data.properties.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="chip"
                    aria-pressed={prop === p.id}
                    onClick={() => setProp(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <Section>
            <div className="cal-card card">
              <div className="cal-head">
                <button
                  type="button"
                  className="circle-btn plain cal-nav"
                  aria-label={t("Previous month")}
                  onClick={() => go(-1)}
                >
                  <I.back />
                </button>
                <div className="cal-title">
                  <strong>{monthLabel(month, true)}</strong>
                  <span className="t-sub c2">
                    {t("{paid} of {due} collected", {
                      paid: rupees(totals.paid),
                      due: rupees(totals.due),
                    })}
                  </span>
                </div>
                <button
                  type="button"
                  className="circle-btn plain cal-nav"
                  aria-label={t("Next month")}
                  onClick={() => go(1)}
                >
                  <I.chevR />
                </button>
              </div>
              <div
                className="cal-progress"
                role="progressbar"
                aria-label={t("Collected")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress * 100)}
              >
                <span style={{ transform: `scaleX(${progress})` }} />
              </div>

              <div
                ref={grid}
                className="cal-grid"
                role="group"
                aria-label={monthLabel(month, true)}
                aria-describedby="cal-keys"
                onKeyDown={onGridKey}
              >
                <span id="cal-keys" className="vh">
                  {t(
                    "Arrow keys move between days. Page Up and Page Down change the month.",
                  )}
                </span>
                {weekdays.map((w, i) => (
                  <div key={`w${i}`} className="cal-wd" aria-hidden="true">
                    {w}
                  </div>
                ))}
                {cells.map((d, i) => {
                  if (!d) return <div key={`e${i}`} className="cal-day blank" aria-hidden="true" />;
                  const v = days.get(d);
                  const dots = (v?.due ?? []).slice(0, 4);
                  const n = v?.due.length ?? 0;
                  const label = [
                    dateLabel(d, true),
                    n ? t("{n} due", { n }) : "",
                    v?.promised.length
                      ? t("{n} promised", { n: v.promised.length })
                      : "",
                  ]
                    .filter(Boolean)
                    .join(", ");
                  return (
                    <button
                      key={d}
                      type="button"
                      data-day={d}
                      tabIndex={d === focusDay ? 0 : -1}
                      aria-label={label}
                      aria-pressed={d === selected}
                      className={`cal-day ${d === today ? "today" : ""} ${d === selected ? "on" : ""} ${d < today ? "past" : ""} ${n ? "busy" : ""}`}
                      onClick={() => {
                        haptic();
                        setPicked(d);
                      }}
                    >
                      <span className="num">{Number(d.slice(8))}</span>
                      <span className="cal-dots" aria-hidden="true">
                        {dots.map((r) => (
                          <i key={r.id} className={`dot s-${r.status}`} />
                        ))}
                        {!!v?.promised.length && <i className="dot promise" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <ul className="cal-legend" aria-label={t("Legend")}>
                <li>
                  <i className="dot s-overdue" /> {t("Overdue")}
                </li>
                <li>
                  <i className="dot s-due" /> {t("Due")}
                </li>
                <li>
                  <i className="dot s-awaiting" /> {t("To confirm")}
                </li>
                <li>
                  <i className="dot s-paid" /> {t("Paid")}
                </li>
                <li>
                  <i className="dot promise" /> {t("Promise")}
                </li>
              </ul>
            </div>
          </Section>

          <div className="cal-stats">
            <div className="card tight">
              <div className="k">{t("Due")}</div>
              <div className="v money">{rupees(totals.due)}</div>
            </div>
            <div className="card tight">
              <div className="k c-green">{t("Collected")}</div>
              <div className="v money">{rupees(totals.paid)}</div>
            </div>
            <div className="card tight">
              <div className={`k ${totals.left > 0 ? "c-orange" : ""}`}>
                {t("Left")}
              </div>
              <div className="v money">{rupees(totals.left)}</div>
            </div>
          </div>

          <Section
            title={
              selected
                ? selected === today
                  ? t("Today · {date}", { date: dateLabel(selected) })
                  : dateLabel(selected, true)
                : t("This month")
            }
          >
            {!info || (!info.due.length && !info.promised.length) ? (
              <div className="card tight t-sub c2 center-text">
                {t("Nothing due or promised on this day.")}
              </div>
            ) : (
              <div className="list dense">
                {info.due.map((r) => (
                  <CalRow
                    key={`d${r.id}`}
                    r={r}
                    sub={`${r.unitLabel} · ${r.propertyName}`}
                    onOpen={() => setCharge(r.id)}
                  />
                ))}
                {info.promised.map((r) => (
                  <CalRow
                    key={`p${r.id}`}
                    r={r}
                    promise
                    sub={t("Promised {amount} for {month}", {
                      amount: rupees(r.followUp?.promiseAmount || r.balance),
                      month: monthLabel(r.month),
                    })}
                    onOpen={() => setCharge(r.id)}
                  />
                ))}
              </div>
            )}
          </Section>
        </>
      )}

      <ChargeSheet chargeId={charge} onClose={() => setCharge(null)} />
    </Page>
  );
}

function CalRow({
  r,
  sub,
  promise,
  onOpen,
}: {
  r: LedgerRow;
  sub: string;
  promise?: boolean;
  onOpen: () => void;
}) {
  const t = useT();
  return (
    <button type="button" className="row" onClick={onOpen}>
      <Avatar name={r.tenantName} />
      <span className="grow">
        <span className="title" style={{ display: "block" }}>
          {r.tenantName}
        </span>
        <span className="sub" style={{ display: "block" }}>
          {sub}
        </span>
      </span>
      <span className="end">
        <span className="stack">
          <span className="num w6">
            {rupees(r.balance > 0 ? r.balance : r.amount)}
          </span>
          {promise ? (
            <span className="pill blue">{t("Promise")}</span>
          ) : (
            <StatusPill status={r.status} />
          )}
        </span>
        <I.chevR className="chev" />
      </span>
    </button>
  );
}
