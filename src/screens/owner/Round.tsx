import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useApi } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import {
  dateLabel,
  daysFromToday,
  monthLabel,
  rupees,
  todayISO,
} from "../../lib/format";
import { telLink, whatsappLink } from "../../lib/links";
import {
  ago,
  dayLabel,
  KIND,
  logFollowUp,
  markReminded,
  smartReminder,
} from "../../lib/followups";
import { haptic } from "../../lib/ui/perf";
import { useT } from "../../lib/i18n";
import type { FollowKind, RoundReason, RoundResponse } from "../../lib/types";
import {
  Avatar,
  copyText,
  Empty,
  ErrorState,
  Page,
  Section,
  SkeletonPage,
  useToast,
} from "../../components/kit";
import { I } from "../../components/icons";
import { ChargeSheet } from "./ChargeSheet";
import { FollowBadge, LogFollowUpSheet } from "./FollowUps";
import "../../styles/owner.css";
import "../../styles/collect.css";

type Item = RoundResponse["queue"][number];
type Outcome = "paid" | "reminded" | FollowKind | "skipped";

const REASON: Record<RoundReason, { label: string; tone: string }> = {
  broken: { label: "Missed promise", tone: "red" },
  promise_today: { label: "Promised today", tone: "purple" },
  follow_up: { label: "Follow-up due", tone: "orange" },
  overdue: { label: "Overdue", tone: "red" },
  due_today: { label: "Due today", tone: "orange" },
  due_soon: { label: "Due soon", tone: "blue" },
};

const OUTCOME: Record<Outcome, string> = {
  paid: "Paid",
  reminded: "Reminded",
  promise: "Promised",
  call: "Spoke",
  no_answer: "No answer",
  visit: "Visited",
  note: "Noted",
  snooze: "Later",
  skipped: "Skipped",
};

/**
 * The daily collection round: everyone to chase today, one at a time, most urgent first (missed promises, promises
 * due today, follow-ups, overdue, due today, due in two days). For each: call, WhatsApp, record the payment, log a
 * promise or "no answer", or put it off. Ends with a summary of the day that can be shared.
 *
 * The list is fixed when the round starts, so logging a promise (which takes a month off the server's queue) doesn't
 * shuffle the cards; the numbers on each card come from the latest data.
 */
export default function Round() {
  const t = useT();
  const nav = useNavigate();
  const toast = useToast();
  const { me } = useAuth();
  const owner = me?.profile?.fullName || "Owner";
  const { data, error, loading, reload } = useApi<RoundResponse>(
    "/api/collections/round",
  );
  const [order, setOrder] = useState<number[] | null>(null);
  const [snap, setSnap] = useState<Map<number, Item>>(new Map());
  const [at, setAt] = useState(0);
  const [prop, setProp] = useState(0);
  const [urgentOnly, setUrgentOnly] = useState(false);
  const [outcomes, setOutcomes] = useState<Map<number, Outcome>>(new Map());
  const [paying, setPaying] = useState<number | null>(null);
  const [inspecting, setInspecting] = useState<number | null>(null);
  const [logging, setLogging] = useState<{
    id: number;
    kind: FollowKind;
  } | null>(null);
  const [afterCall, setAfterCall] = useState<number | null>(null);
  const [editingMsg, setEditingMsg] = useState(false);
  const [msgText, setMsgText] = useState("");
  const [busy, setBusy] = useState(false);
  const top = useRef<HTMLDivElement>(null);

  // Fix the order on first load.
  useEffect(() => {
    if (!data || order) return;
    const queue = data.queue ?? [];
    setOrder(queue.map((r) => r.id));
    setSnap(new Map(queue.map((r) => [r.id, r])));
  }, [data, order]);

  const live = useMemo(() => {
    const m = new Map<number, Item>();
    for (const r of data?.queue ?? []) m.set(r.id, r);
    return m;
  }, [data]);
  const later = useMemo(
    () => new Map((data?.later ?? []).map((r) => [r.id, r])),
    [data],
  );
  const allIds = order ?? [];
  const item = (id: number): Item | undefined => {
    const base = snap.get(id);
    const now = live.get(id) ?? (later.get(id) as Item | undefined);
    return now ? { ...now, reason: base?.reason ?? now.reason } : base;
  };
  const properties = useMemo(() => {
    const m = new Map<number, string>();
    for (const id of allIds) {
      const r = item(id);
      if (r) m.set(r.propertyId, r.propertyName);
    }
    return [...m.entries()].map(([id, name]) => ({ id, name }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, data]);
  const ids = useMemo(
    () =>
      allIds.filter((id) => {
        const r = item(id);
        if (!r) return false;
        if (prop && r.propertyId !== prop) return false;
        if (
          urgentOnly &&
          r.reason !== "broken" &&
          r.reason !== "promise_today" &&
          r.reason !== "overdue"
        )
          return false;
        return true;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allIds, prop, urgentOnly, data],
  );
  const hasUrgentAndSoft = useMemo(() => {
    let u = false;
    let s = false;
    for (const id of allIds) {
      const r = item(id);
      if (!r || (prop && r.propertyId !== prop)) continue;
      if (
        r.reason === "broken" ||
        r.reason === "promise_today" ||
        r.reason === "overdue"
      )
        u = true;
      else s = true;
    }
    return u && s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allIds, prop, data]);
  const current = at < ids.length ? item(ids[at]) : undefined;

  useEffect(() => {
    setEditingMsg(false);
    if (current) setMsgText(smartReminder(current, owner));
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (id: number, o: Outcome) =>
    setOutcomes((cur) => new Map(cur).set(id, o));
  const next = () => {
    setAfterCall(null);
    setEditingMsg(false);
    // Skip anything already settled (paid from another screen, or reported by the tenant) while the round was open.
    let j = at + 1;
    const settled: number[] = [];
    while (
      j < ids.length &&
      !live.has(ids[j]) &&
      !later.has(ids[j]) &&
      !outcomes.has(ids[j])
    )
      settled.push(ids[j++]);
    if (settled.length)
      setOutcomes((cur) => {
        const n = new Map(cur);
        for (const id of settled) n.set(id, "paid");
        return n;
      });
    setAt(j);
    top.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  // A payment recorded from the charge sheet takes the month off the queue: count it as paid and move on.
  const wasPaying = useRef<number | null>(null);
  useEffect(() => {
    const id = wasPaying.current;
    if (paying !== null || id === null || !data) return;
    const r = live.get(id) ?? later.get(id);
    if (!r || r.balance <= 0 || r.pending > 0) {
      wasPaying.current = null;
      set(id, "paid");
      if (current?.id === id) next();
    }
  }, [data, paying]); // eslint-disable-line react-hooks/exhaustive-deps

  async function quick(id: number, kind: FollowKind, followUpOn?: string) {
    setBusy(true);
    try {
      await logFollowUp(id, { kind, followUpOn });
      haptic("success");
      set(id, kind);
      next();
    } catch {
      toast(t("Couldn't save. Check your connection and try again."), "alert");
    } finally {
      setBusy(false);
    }
  }

  function summaryText() {
    const d = data?.done;
    const lines = [`Rent round · ${dateLabel(todayISO(), true)}`];
    if (d)
      lines.push(
        `Collected today: ${rupees(d.collected)} (${d.payments} payment${d.payments === 1 ? "" : "s"})`,
      );
    for (const id of ids) {
      const r = item(id);
      const o = outcomes.get(id);
      if (!r) continue;
      const extra =
        o === "promise" && r.followUp?.promiseOn
          ? ` (${dateLabel(r.followUp.promiseOn)})`
          : "";
      lines.push(
        `• ${r.tenantName}, ${r.unitLabel}: ${rupees(r.balance)} · ${o ? OUTCOME[o] + extra : "Not reached"}`,
      );
    }
    return lines.join("\n");
  }

  if (loading && !data) return <SkeletonPage variant="list" />;
  if (error || !data)
    return (
      <Page title="Collection round" back="/rent" tabs={false}>
        <ErrorState
          error={error ?? { message: "Couldn't load today's round." }}
          retry={reload}
        />
      </Page>
    );

  const total = ids.reduce((s, id) => s + (snap.get(id)?.balance ?? 0), 0);
  const doneCount = Math.min(at, ids.length);
  const finished = order !== null && at >= ids.length;

  return (
    <Page
      title="Collection round"
      eyebrow={dayLabel(todayISO())}
      back="/rent"
      tabs={false}
    >
      <div ref={top} />
      {(properties.length > 1 || hasUrgentAndSoft) && allIds.length > 0 && (
        <div className="filters round-filters">
          <div className="chips" role="group" aria-label={t("Filter round")}>
            {properties.length > 1 && (
              <>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={!prop}
                  onClick={() => {
                    setProp(0);
                    setAt(0);
                  }}
                >
                  {t("All properties")}
                </button>
                {properties.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="chip"
                    aria-pressed={prop === p.id}
                    onClick={() => {
                      setProp(p.id);
                      setAt(0);
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </>
            )}
            {hasUrgentAndSoft && (
              <button
                type="button"
                className="chip danger"
                aria-pressed={urgentOnly}
                onClick={() => {
                  setUrgentOnly((v) => !v);
                  setAt(0);
                }}
              >
                {t("Urgent only")}
              </button>
            )}
          </div>
        </div>
      )}
      {ids.length === 0 ? (
        <Section>
          <div className="card">
            <Empty
              icon="checkCircle"
              title={
                allIds.length > 0
                  ? "Nothing in this filter"
                  : "Nobody to chase today"
              }
              text={
                allIds.length > 0
                  ? "No items match the current property or urgency filter."
                  : "No overdue rent, no promises due and nothing due in the next two days. Enjoy the quiet."
              }
              action={
                allIds.length > 0 ? (
                  <button
                    className="btn md auto"
                    onClick={() => {
                      setProp(0);
                      setUrgentOnly(false);
                      setAt(0);
                    }}
                  >
                    {t("Show all")}
                  </button>
                ) : (
                  <button className="btn md auto" onClick={() => nav("/rent")}>
                    {t("Back to Rent")}
                  </button>
                )
              }
            />
          </div>
        </Section>
      ) : (
        <Section>
          <div className="round-progress" aria-live="polite">
            <span className="num">
              {t("{done} of {n}", {
                done: Math.min(doneCount + (finished ? 0 : 1), ids.length),
                n: ids.length,
              })}
            </span>
            <span className="bar" aria-hidden>
              <i style={{ width: `${(doneCount / ids.length) * 100}%` }} />
            </span>
            <span className="num">{rupees(total)}</span>
          </div>
        </Section>
      )}

      {current && !finished && (
        <Section>
          <div className="round-card" key={current.id}>
            <div className="who">
              <Avatar name={current.tenantName} />
              <span className="grow">
                <b>{current.tenantName}</b>
                <span>
                  {current.unitLabel} · {current.propertyName}
                </span>
              </span>
              <button
                type="button"
                className="mini-btn"
                onClick={() => nav(`/tenants/${current.tenantId}`)}
                aria-label={t("Open tenant")}
              >
                <I.person />
              </button>
            </div>
            <div className="amt">
              {rupees(current.balance)}
              <small>{monthLabel(current.month, true)}</small>
            </div>
            <div className="why">
              <span className={`pill ${REASON[current.reason].tone}`}>
                {t(REASON[current.reason].label)}
              </span>
              <span className="pill gray">{dueText(current.dueDate, t)}</span>
              {current.followUp?.broken ? (
                <span className="pill red">
                  {t("{n} missed", { n: current.followUp.broken })}
                </span>
              ) : null}
            </div>
            {current.followUp?.lastAt && (
              <div className="last">
                <b>{t(KIND[current.followUp.lastKind ?? "note"].label)}</b> ·{" "}
                {ago(current.followUp.lastAt)}
                {current.followUp.promiseOn &&
                  current.followUp.lastKind !== "promise" && (
                    <>
                      {" "}
                      ·{" "}
                      {t("promised {date}", {
                        date: dateLabel(current.followUp.promiseOn),
                      })}
                    </>
                  )}
                {current.followUp.lastNote && (
                  <>
                    <br />“{current.followUp.lastNote}”
                  </>
                )}
              </div>
            )}

            {afterCall === current.id ? (
              <div className="round-after">
                <p>{t("How did the call go?")}</p>
                <div className="btn-row">
                  <button
                    className="btn md"
                    onClick={() =>
                      setLogging({ id: current.id, kind: "promise" })
                    }
                  >
                    {t("Promised")}
                  </button>
                  <button
                    className="btn gray md"
                    disabled={busy}
                    onClick={() =>
                      void quick(current.id, "no_answer", tomorrow())
                    }
                  >
                    {t("No answer")}
                  </button>
                  <button
                    className="btn gray md"
                    onClick={() => setLogging({ id: current.id, kind: "call" })}
                  >
                    {t("Spoke")}
                  </button>
                  <button
                    className="btn gray md"
                    onClick={() =>
                      setLogging({ id: current.id, kind: "visit" })
                    }
                  >
                    {t("Visited")}
                  </button>
                  <button
                    className="btn gray md"
                    onClick={() => setLogging({ id: current.id, kind: "note" })}
                  >
                    {t("Note")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="round-acts">
                {current.tenantPhone ? (
                  <a
                    className="btn gray"
                    href={telLink(current.tenantPhone)}
                    onClick={() => {
                      haptic();
                      setAfterCall(current.id);
                    }}
                  >
                    <I.phone />
                    {t("Call")}
                  </a>
                ) : (
                  <button className="btn gray" disabled>
                    <I.phone />
                    {t("No phone")}
                  </button>
                )}
                {current.tenantPhone ? (
                  <a
                    className="btn whatsapp"
                    href={whatsappLink(
                      current.tenantPhone,
                      smartReminder(current, owner),
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      haptic();
                      markReminded([current.id]);
                      set(current.id, "reminded");
                      setTimeout(next, 400);
                    }}
                  >
                    <I.chat />
                    {t("Remind")}
                  </a>
                ) : (
                  <button className="btn whatsapp" disabled>
                    <I.chat />
                    {t("Remind")}
                  </button>
                )}
                <button
                  className="btn green"
                  onClick={() => {
                    wasPaying.current = current.id;
                    setPaying(current.id);
                  }}
                >
                  <I.rupee />
                  {t("Paid")}
                </button>
              </div>
            )}
            <div className="round-skip">
              <button
                className="btn tinted md"
                onClick={() => setLogging({ id: current.id, kind: "promise" })}
              >
                <I.calendar /> {t("Promise")}
              </button>
              <button
                className="btn plain md"
                onClick={() => setLogging({ id: current.id, kind: "snooze" })}
              >
                <I.clock /> {t("Later")}
              </button>
              <button
                className="btn plain md"
                onClick={() => setEditingMsg((v) => !v)}
              >
                <I.pencil /> {editingMsg ? t("Hide draft") : t("Message")}
              </button>
              <button
                className="btn plain md"
                onClick={() => {
                  set(current.id, "skipped");
                  next();
                }}
              >
                {t("Skip")} <I.chevR />
              </button>
            </div>
            {editingMsg && (
              <div className="round-draft">
                <textarea
                  rows={3}
                  value={msgText}
                  onChange={(e) => setMsgText(e.target.value)}
                  aria-label={t("Reminder message")}
                />
                <div className="round-draft-actions">
                  <button
                    type="button"
                    className="btn gray sm"
                    onClick={() =>
                      void copyText(msgText).then((ok) =>
                        toast(
                          ok ? t("Message copied") : t("Couldn't copy"),
                          ok ? "copy" : "alert",
                        ),
                      )
                    }
                  >
                    <I.copy /> {t("Copy")}
                  </button>
                  {current.tenantPhone && (
                    <a
                      className="btn whatsapp sm"
                      href={whatsappLink(current.tenantPhone, msgText)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        haptic();
                        markReminded([current.id]);
                        set(current.id, "reminded");
                        setTimeout(next, 400);
                      }}
                    >
                      <I.chat /> {t("Send on WhatsApp")}
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        </Section>
      )}

      {finished && ids.length > 0 && (
        <Section>
          <div className="round-done">
            <span className="icon-sq">
              <I.checkCircle />
            </span>
            <b>{t("Round done")}</b>
            <div className="big">{rupees(data.done.collected)}</div>
            <div className="t-sub c2">{t("collected today")}</div>
            <div className="round-stats">
              <div>
                <b>{data.done.reminded}</b>
                <span>{t("Reminded")}</span>
              </div>
              <div>
                <b>{data.done.promises}</b>
                <span>{t("Promises")}</span>
              </div>
              <div>
                <b>{data.done.calls}</b>
                <span>{t("Spoke")}</span>
              </div>
              <div>
                <b>{data.done.noAnswer}</b>
                <span>{t("No answer")}</span>
              </div>
            </div>
            <div className="btn-row mt16">
              <button
                className="btn gray md"
                onClick={() =>
                  void copyText(summaryText()).then((ok) =>
                    toast(
                      ok ? t("Summary copied") : t("Couldn't copy"),
                      ok ? "copy" : "alert",
                    ),
                  )
                }
              >
                <I.copy /> {t("Copy")}
              </button>
              <a
                className="btn whatsapp md"
                href={`https://wa.me/?text=${encodeURIComponent(summaryText())}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <I.share /> {t("Share")}
              </a>
            </div>
            <button className="btn plain md mt8" onClick={() => nav("/rent")}>
              {t("Back to Rent")}
            </button>
          </div>
        </Section>
      )}

      {ids.length > 0 && (
        <Section title={finished ? "Today's round" : "In this round"}>
          <div className="list dense">
            {ids.map((id, i) => {
              const r = item(id);
              if (!r) return null;
              const o = outcomes.get(id);
              return (
                <button
                  key={id}
                  type="button"
                  className="row"
                  aria-current={i === at ? "step" : undefined}
                  onClick={() => {
                    setAfterCall(null);
                    setAt(i);
                    top.current?.scrollIntoView({
                      block: "start",
                      behavior: "smooth",
                    });
                  }}
                >
                  <Avatar name={r.tenantName} />
                  <span className="grow">
                    <span className="title" style={{ display: "block" }}>
                      {r.tenantName}
                    </span>
                    <span className="sub" style={{ display: "block" }}>
                      {r.unitLabel} · {t(REASON[r.reason].label)}
                    </span>
                  </span>
                  <span className="end">
                    <span className="stack">
                      <span className="num money">{rupees(r.balance)}</span>
                      {o ? (
                        <span className="outcome">{t(OUTCOME[o])}</span>
                      ) : i === at && !finished ? (
                        <span className="outcome c-accent">{t("Now")}</span>
                      ) : null}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </Section>
      )}

      {(data.later ?? []).filter((r) => !prop || r.propertyId === prop).length >
        0 && (
        <Section
          title="On hold"
          footer="Promised or put off for later. Each comes back into the round on its date."
        >
          <div className="list dense">
            {(data.later ?? [])
              .filter(
                (r) =>
                  (!prop || r.propertyId === prop) &&
                  (!ids.includes(r.id) || finished),
              )
              .map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="row"
                  onClick={() => setInspecting(r.id)}
                >
                  <Avatar name={r.tenantName} />
                  <span className="grow">
                    <span className="title" style={{ display: "block" }}>
                      {r.tenantName}
                    </span>
                    <span className="sub" style={{ display: "block" }}>
                      {r.unitLabel} · {monthLabel(r.month)}
                    </span>
                    <FollowBadge f={r.followUp} />
                  </span>
                  <span className="end">
                    <span className="num money">{rupees(r.balance)}</span>
                    <I.chevR className="chev" />
                  </span>
                </button>
              ))}
          </div>
        </Section>
      )}

      <ChargeSheet chargeId={paying} record onClose={() => setPaying(null)} />
      <ChargeSheet chargeId={inspecting} onClose={() => setInspecting(null)} />
      <LogFollowUpSheet
        target={
          logging
            ? {
                ids: [logging.id],
                tenantName: item(logging.id)?.tenantName,
                balance: item(logging.id)?.balance,
              }
            : null
        }
        initialKind={logging?.kind ?? "promise"}
        onClose={() => setLogging(null)}
        onSaved={(kind) => {
          if (!logging) return;
          set(logging.id, kind);
          if (current?.id === logging.id) next();
        }}
      />
    </Page>
  );
}

function tomorrow() {
  return new Date(Date.parse(todayISO()) + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function dueText(
  due: string,
  t: (s: string, v?: Record<string, string | number>) => string,
) {
  const d = daysFromToday(due);
  if (d === 0) return t("Due today");
  if (d > 0) return t("Due {date}", { date: dateLabel(due) });
  return -d === 1 ? t("1 day late") : t("{n} days late", { n: -d });
}
