import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router";
import { api, ApiError, prefetch, useApi } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { daysFromToday, monthLabel, rupees, todayISO } from "../../lib/format";
import { telLink, whatsappLink } from "../../lib/links";
import {
  markReminded,
  refreshFollowUps,
  smartReminder,
} from "../../lib/followups";
import { haptic } from "../../lib/ui/perf";
import type {
  ChargeStatus,
  Dashboard,
  LedgerResponse,
  LedgerRow,
} from "../../lib/types";
import {
  Avatar,
  copyText,
  Empty,
  ErrorState,
  Field,
  FormError,
  NavButton,
  Page,
  Section,
  Segmented,
  Sheet,
  Skeleton,
  Spinner,
  StatusPill,
  useToast,
} from "../../components/kit";
import { I } from "../../components/icons";
import { Swipeable, type RowAction } from "../../components/Swipeable";
import { ChargeSheet, chargeSub, refreshRent } from "./ChargeSheet";
import { AwaitingCard, pendingOf, usePaymentDecisions } from "./Confirm";
import { FollowBadge, LogFollowUpSheet, type LogTarget } from "./FollowUps";
import "../../styles/owner.css";
import { useT } from "../../lib/i18n";

type Filter = "all" | "unpaid" | "awaiting" | "paid";
const ORDER: Record<ChargeStatus, number> = {
  overdue: 0,
  awaiting: 1,
  partial: 2,
  due: 3,
  upcoming: 4,
  paid: 5,
};

export default function Rent() {
  const t = useT();
  const { data, error, loading, reload } =
    useApi<LedgerResponse>("/api/ledger");
  const dash = useApi<Dashboard>("/api/dashboard");
  const [params, setParams] = useSearchParams();
  const view = params.get("view"); // "overdue" | "awaiting" | null
  const [month, setMonth] = useState("");
  const [prop, setProp] = useState(0);
  const [filter, setFilter] = useState<Filter>(
    view === "awaiting" ? "awaiting" : "all",
  );
  const [charge, setCharge] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [prefill, setPrefill] = useState<number | undefined>();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [remindAll, setRemindAll] = useState(false);
  const [bulkRemind, setBulkRemind] = useState(false);
  const [followTarget, setFollowTarget] = useState<{
    target: LogTarget;
    kind: "promise" | "snooze";
  } | null>(null);
  const [bulkSettle, setBulkSettle] = useState(false);
  const decide = usePaymentDecisions();
  const nav = useNavigate();
  const toast = useToast();
  const { me } = useAuth();
  const owner = me?.profile?.fullName || "Owner";
  const openCharge = (id: number, record = false) => {
    if (!record) setPrefill(undefined);
    setRecording(record);
    setCharge(id);
  };

  // `?tenant=12&record=1` (from quick search, a tenant row or a smart insight): open that tenant's oldest unpaid
  // charge, ready to record the payment. `?followup=promise|snooze` opens the follow-up sheet directly.
  const wantTenant = Number(params.get("tenant")) || 0;
  const wantRecord = params.get("record") === "1";
  const wantAmount = Number(params.get("amount")) || 0;
  const wantFollow = params.get("followup");
  useEffect(() => {
    if (!wantTenant || !data) return;
    const open = data.rows
      .filter((r) => r.tenantId === wantTenant && r.balance > 0)
      .sort(
        (a, b) =>
          Number(b.overdue) - Number(a.overdue) ||
          a.month.localeCompare(b.month),
      );
    const target = open.find((r) => r.pending === 0) ?? open[0];
    setParams({}, { replace: true });
    setPrefill(wantAmount > 0 ? wantAmount : undefined);
    if (!target)
      toast("Nothing left to collect from this tenant", "checkCircle");
    else if (wantFollow === "promise" || wantFollow === "snooze")
      setFollowTarget({
        target: {
          ids: [target.id],
          tenantName: target.tenantName,
          balance: target.balance,
        },
        kind: wantFollow,
      });
    else openCharge(target.id, wantRecord && target.pending === 0);
  }, [wantTenant, wantRecord, wantFollow, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const overdueMode = view === "overdue";
  const awaitingAll = view === "awaiting";
  const followMode = view === "followups";
  // Open on this month, not the newest one: a tenant paying ahead creates next month's charge early, and the screen
  // jumped to it (only that one tenant, ₹0 collected). Months are newest first.
  const thisMonth = todayISO().slice(0, 7);
  const m =
    month ||
    data?.months?.find((x) => x <= thisMonth) ||
    data?.months?.[0] ||
    "";
  // Future months (paid ahead) sit before this one in the newest-first row, so on first load scroll the row to the
  // selected chip; it was off screen at the right edge. Picked chips are already in view.
  const monthChips = useRef<HTMLDivElement>(null);
  const hasData = !!data;
  const defaultIsNewest = !data || m === data.months?.[0];
  useEffect(() => {
    if (month || defaultIsNewest) return;
    const row = monthChips.current;
    const chip = row?.querySelector<HTMLElement>(`[data-month="${m}"]`);
    if (!row || !chip) return;
    row.scrollLeft +=
      chip.getBoundingClientRect().left - row.getBoundingClientRect().left - 56;
  }, [hasData, m, month, defaultIsNewest]);

  const all = data?.rows ?? [];
  const overdueRows = all.filter((r) => r.overdue);
  const overdueTotal = overdueRows.reduce((s, r) => s + r.balance, 0);
  const awaitingCount = all.filter((r) => r.status === "awaiting").length;
  const followRows = all.filter((r) => r.balance > 0 && !!r.followUp?.state);
  const followTotal = followRows.reduce((s, r) => s + r.balance, 0);

  const rows = useMemo(() => {
    let rs = overdueMode
      ? overdueRows
      : awaitingAll
        ? all.filter((r) => r.status === "awaiting")
        : followMode
          ? followRows
          : all.filter((r) => r.month === m);
    if (prop) rs = rs.filter((r) => r.propertyId === prop);
    if (!overdueMode && !awaitingAll && !followMode) {
      if (filter === "unpaid")
        rs = rs.filter((r) => r.balance > 0 && r.status !== "awaiting");
      if (filter === "awaiting") rs = rs.filter((r) => r.status === "awaiting");
      if (filter === "paid") rs = rs.filter((r) => r.status === "paid");
    }
    return [...rs].sort(
      (a, b) =>
        ORDER[a.status] - ORDER[b.status] ||
        a.month.localeCompare(b.month) ||
        a.unitLabel.localeCompare(b.unitLabel),
    );
  }, [all, m, prop, filter, overdueMode, awaitingAll, followMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Claims waiting for the owner are shown as confirm cards, not ledger lines.
  const showCards =
    awaitingAll || (!overdueMode && !followMode && filter === "awaiting");
  const claimRows = showCards
    ? rows.filter((r) => pendingOf(r).length > 0)
    : [];
  const picked = claimRows.filter((r) => selected.has(r.id));
  const pickedTotal = picked.reduce((s, r) => s + pendingOf(r)[0].amount, 0);
  const selectableRows = !showCards
    ? rows.filter((r) => r.balance > 0 && r.pending === 0)
    : [];
  const pickedRows = !showCards
    ? selectableRows.filter((r) => selected.has(r.id))
    : [];
  const pickedBalance = pickedRows.reduce((s, r) => s + r.balance, 0);
  const toggle = (id: number) =>
    setSelected((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  async function confirmPicked() {
    await decide.confirmMany(
      picked.map((r) => ({ payment: pendingOf(r)[0], who: r.tenantName })),
    );
    stopSelecting();
  }

  const monthRows = all.filter(
    (r) => r.month === m && (!prop || r.propertyId === prop),
  );
  const sum = (k: "amount" | "paid" | "balance") =>
    monthRows.reduce((s, r) => s + r[k], 0);

  const pickMonth = (v: string) => {
    stopSelecting();
    setMonth(v);
    if (view) setParams({}, { replace: true });
  };

  return (
    <Page
      title="Rent"
      wide
      right={
        <NavButton
          icon="calendar"
          label="Rent calendar"
          onClick={() => nav("/rent/calendar")}
        />
      }
      eyebrow={
        overdueMode
          ? t("Overdue")
          : awaitingAll
            ? t("To confirm")
            : followMode
              ? t("Follow-ups")
              : m
                ? monthLabel(m, true)
                : undefined
      }
    >
      {/* Wide screens: the ledger on the left, the open charge docked beside it on the right. */}
      <div className="split">
      <div className="split-main">
      {loading ? (
        <>
          <div className="filters">
            <div
              className="sk"
              style={{ height: 34, width: "70%", borderRadius: 17 }}
            />
          </div>
          <Section>
            <div className="sk" style={{ height: 74, borderRadius: 18 }} />
          </Section>
          <Section>
            <Skeleton rows={5} />
          </Section>
        </>
      ) : error || !data ? (
        <ErrorState
          error={error ?? { message: "Couldn't load the ledger." }}
          retry={reload}
        />
      ) : !all.length ? (
        <Empty
          icon="rupee"
          title="No rent yet"
          text="Add a tenant with a monthly rent and due day. pOS creates one charge per month automatically, without duplicates."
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
          <div className="filters">
            {/* Shortcuts and months were one row, so "Overdue · 1" read as a month and, on computers, the shortcuts
                and a year of month chips wrapped into one three-line block. Each is its own labelled row now. */}
            {(overdueRows.length > 0 ||
              awaitingCount > 0 ||
              followRows.length > 0) && (
            <div className="chips" role="group" aria-label={t("Needs attention")}>
              {overdueRows.length > 0 && (
                <button
                  type="button"
                  className="chip danger"
                  aria-pressed={overdueMode}
                  onClick={() => {
                    stopSelecting();
                    setParams(overdueMode ? {} : { view: "overdue" }, {
                      replace: true,
                    });
                  }}
                >
                  {t("Overdue · {n}", { n: overdueRows.length })}
                </button>
              )}
              {awaitingCount > 0 && (
                <button
                  type="button"
                  className="chip purple"
                  aria-pressed={awaitingAll}
                  onClick={() => {
                    stopSelecting();
                    setParams(awaitingAll ? {} : { view: "awaiting" }, {
                      replace: true,
                    });
                  }}
                >
                  {t("To confirm · {awaitingCount}", { awaitingCount })}
                </button>
              )}
              {followRows.length > 0 && (
                <button
                  type="button"
                  className="chip"
                  aria-pressed={followMode}
                  onClick={() => {
                    stopSelecting();
                    setParams(followMode ? {} : { view: "followups" }, {
                      replace: true,
                    });
                  }}
                >
                  {t("Follow-ups · {n}", { n: followRows.length })}
                </button>
              )}
            </div>
            )}
            <div
              className="chips month-chips"
              role="group"
              aria-label={t("Month")}
              ref={monthChips}
            >
              {data.months.map((x) => (
                <button
                  key={x}
                  type="button"
                  className="chip"
                  data-month={x}
                  aria-pressed={!view && x === m}
                  onClick={() => pickMonth(x)}
                >
                  {monthLabel(x)}
                </button>
              ))}
            </div>
            {data.properties.length > 1 && (
              <div className="chips" role="group" aria-label={t("Property")}>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={!prop}
                  onClick={() => {
                    stopSelecting();
                    setProp(0);
                  }}
                >
                  {t("All properties")}
                </button>
                {data.properties.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="chip"
                    aria-pressed={prop === p.id}
                    onClick={() => {
                      stopSelecting();
                      setProp(p.id);
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {overdueMode ? (
            <Section>
              <div className="banner">
                <I.alert />
                <div className="grow">
                  <b>
                    {t("{amount} overdue", { amount: rupees(overdueTotal) })}
                  </b>
                  <span>
                    {t(
                      "Tap a charge to record a payment, or remind everyone in one go.",
                    )}
                  </span>
                </div>
                {overdueRows.some((r) => r.tenantPhone) && (
                  <button
                    className="btn sm whatsapp"
                    onClick={() => setRemindAll(true)}
                  >
                    <I.chat /> {t("Remind all")}
                  </button>
                )}
              </div>
            </Section>
          ) : followMode ? (
            <Section>
              <div className="banner blue">
                <I.calendar />
                <div className="grow">
                  <b>
                    {t("{amount} in follow-ups", {
                      amount: rupees(followTotal),
                    })}
                  </b>
                  <span>
                    {t(
                      "Months with a promise, follow-up date or snooze across your properties.",
                    )}
                  </span>
                </div>
              </div>
            </Section>
          ) : awaitingAll ? (
            <Section>
              <div className="banner purple">
                <I.clock />
                <div className="grow">
                  <b>{t("Payments to confirm")}</b>
                  <span>
                    {t(
                      "UPI can't confirm payments automatically. Match the amount or UTR in your bank app, then confirm. Several paid the same day? Tap Select.",
                    )}
                  </span>
                </div>
              </div>
            </Section>
          ) : (
            <>
              <Section>
                <div className="summary-strip">
                  <div className="stat">
                    <div className="k">{t("Due")}</div>
                    <div className="v">{rupees(sum("amount"))}</div>
                  </div>
                  <div className="stat">
                    <div className="k c-green">{t("Collected")}</div>
                    <div className="v">{rupees(sum("paid"))}</div>
                  </div>
                  <div className="stat">
                    <div className={`k ${sum("balance") ? "c-orange" : ""}`}>
                      {t("Left")}
                    </div>
                    <div className="v">{rupees(sum("balance"))}</div>
                  </div>
                </div>
              </Section>
              <Section>
                <Segmented
                  label="Status"
                  value={filter}
                  onChange={(v) => {
                    stopSelecting();
                    setFilter(v);
                  }}
                  options={[
                    { value: "all", label: "All" },
                    { value: "unpaid", label: "Unpaid" },
                    { value: "awaiting", label: "To confirm" },
                    { value: "paid", label: "Paid" },
                  ]}
                />
              </Section>
            </>
          )}

          {!selecting &&
            !awaitingAll &&
            dash.data?.round &&
            dash.data.round.count > 0 && (
              <Section>
                <button
                  type="button"
                  className="round-cta"
                  onClick={() => nav("/collect")}
                  onPointerDown={() => prefetch("/api/collections/round")}
                >
                  <span className="icon-sq">
                    <I.compass />
                  </span>
                  <span className="grow">
                    <b>{t("Start collection round")}</b>
                    <span className="sub">
                      {dash.data.round.count === 1
                        ? t("1 to chase today · {amount}", {
                            amount: rupees(dash.data.round.amount),
                          })
                        : t("{n} to chase today · {amount}", {
                            n: dash.data.round.count,
                            amount: rupees(dash.data.round.amount),
                          })}
                      {dash.data.round.broken > 0 &&
                        ` · ${
                          dash.data.round.broken === 1
                            ? t("1 missed promise")
                            : t("{n} missed promises", {
                                n: dash.data.round.broken,
                              })
                        }`}
                    </span>
                  </span>
                  <I.chevR className="chev" />
                </button>
              </Section>
            )}

          {showCards ? (
            <Section
              title={
                claimRows.length
                  ? t("{n} to confirm", { n: claimRows.length })
                  : undefined
              }
              action={
                claimRows.length > 1 ? (
                  selecting ? (
                    <button onClick={stopSelecting}>{t("Cancel")}</button>
                  ) : (
                    <button
                      onClick={() => {
                        haptic();
                        setSelecting(true);
                      }}
                    >
                      {t("Select")}
                    </button>
                  )
                ) : undefined
              }
            >
              {selecting && (
                <div
                  className="hstack mb8"
                  style={{ justifyContent: "flex-end" }}
                >
                  <button
                    className="t-sub c-accent"
                    onClick={() =>
                      setSelected(
                        picked.length === claimRows.length
                          ? new Set()
                          : new Set(claimRows.map((r) => r.id)),
                      )
                    }
                  >
                    {picked.length === claimRows.length
                      ? t("Clear all")
                      : t("Select all")}
                  </button>
                </div>
              )}
              {claimRows.length ? (
                claimRows.map((r) => (
                  <AwaitingCard
                    key={r.id}
                    row={r}
                    onOpen={() => openCharge(r.id)}
                    showMonth
                    selectable={selecting}
                    selected={selected.has(r.id)}
                    onSelect={() => toggle(r.id)}
                  />
                ))
              ) : (
                <div className="card">
                  <Empty
                    icon="checkCircle"
                    title="Nothing to confirm"
                    text="When a tenant taps “I have paid”, it lands here for you to check against your bank app."
                  />
                </div>
              )}
            </Section>
          ) : (
            <Section
              title={selecting ? t("Select months") : undefined}
              action={
                selectableRows.length > 0 ? (
                  selecting ? (
                    <button onClick={stopSelecting}>{t("Cancel")}</button>
                  ) : (
                    <button
                      onClick={() => {
                        haptic();
                        setSelecting(true);
                      }}
                    >
                      {t("Select")}
                    </button>
                  )
                ) : undefined
              }
            >
              {selecting && (
                <div
                  className="hstack mb8"
                  style={{ justifyContent: "flex-end" }}
                >
                  <button
                    className="t-sub c-accent"
                    onClick={() =>
                      setSelected(
                        pickedRows.length === selectableRows.length
                          ? new Set()
                          : new Set(selectableRows.map((r) => r.id)),
                      )
                    }
                  >
                    {pickedRows.length === selectableRows.length
                      ? t("Clear all")
                      : t("Select all")}
                  </button>
                </div>
              )}
              {rows.length ? (
                <div className="list dense">
                  {rows.map((r) => {
                    const isSelectable = r.balance > 0 && r.pending === 0;
                    return (
                      <LedgerLine
                        key={r.id}
                        r={r}
                        showMonth={overdueMode || awaitingAll || followMode}
                        selecting={selecting}
                        selectable={isSelectable}
                        selected={selected.has(r.id)}
                        onSelect={() => toggle(r.id)}
                        onOpen={() => openCharge(r.id)}
                        actions={ledgerActions(r, {
                          owner,
                          record: () => openCharge(r.id, true),
                          open: () => openCharge(r.id),
                          tenant: () => nav(`/tenants/${r.tenantId}`),
                          copied: (ok) =>
                            toast(
                              ok ? "Phone number copied" : "Couldn't copy",
                              ok ? "copy" : "alert",
                            ),
                        })}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="card">
                  <Empty
                    icon="checkCircle"
                    title="Nothing here"
                    text={
                      filter === "paid"
                        ? t("No charges are fully paid for this month yet.")
                        : t("Every charge in this view is settled.")
                    }
                  />
                </div>
              )}
            </Section>
          )}
        </>
      )}
      </div>
      {!charge && (
        <aside className="split-side" aria-hidden="true">
          <div className="split-empty card">
            <span className="cu-ic">
              <I.receipt />
            </span>
            <b>{t("Pick a tenant to see their rent here")}</b>
            <span className="t-sub c2">
              {t(
                "Payments, reminders and the receipt for any charge open beside the list.",
              )}
            </span>
          </div>
        </aside>
      )}
      </div>
      {selecting &&
        showCards &&
        picked.length > 0 &&
        createPortal(
          <div
            className="bulk-bar"
            role="region"
            aria-label={t("Confirm selected payments")}
          >
            <span className="grow">
              <b>{t("{n} selected", { n: picked.length })}</b>
              <br />
              <span className="c2 num">{rupees(pickedTotal)}</span>
            </span>
            <button
              className="btn green md"
              disabled={decide.busy === "many"}
              onClick={confirmPicked}
            >
              {decide.busy === "many" ? (
                <Spinner />
              ) : (
                <>
                  <I.check /> {t("Confirm")} {picked.length}
                </>
              )}
            </button>
          </div>,
          document.body,
        )}
      {selecting &&
        !showCards &&
        pickedRows.length > 0 &&
        createPortal(
          <div
            className="bulk-bar multi"
            role="region"
            aria-label={t("Bulk actions for selected months")}
          >
            <span className="grow">
              <b>{t("{n} selected", { n: pickedRows.length })}</b>
              <span className="c2 num">{rupees(pickedBalance)}</span>
            </span>
            <div className="acts">
              <button
                type="button"
                className="btn whatsapp"
                disabled={!pickedRows.some((r) => r.tenantPhone)}
                onClick={() => setBulkRemind(true)}
              >
                <I.chat /> {t("Remind")}
              </button>
              <button
                type="button"
                className="btn tinted"
                onClick={() =>
                  setFollowTarget({
                    target: {
                      ids: pickedRows.map((r) => r.id),
                      tenantName:
                        pickedRows.length === 1
                          ? pickedRows[0].tenantName
                          : undefined,
                      balance:
                        pickedRows.length === 1
                          ? pickedRows[0].balance
                          : undefined,
                    },
                    kind: "promise",
                  })
                }
              >
                <I.calendar /> {t("Promise")}
              </button>
              <button
                type="button"
                className="btn gray"
                onClick={() =>
                  setFollowTarget({
                    target: {
                      ids: pickedRows.map((r) => r.id),
                      tenantName:
                        pickedRows.length === 1
                          ? pickedRows[0].tenantName
                          : undefined,
                      balance:
                        pickedRows.length === 1
                          ? pickedRows[0].balance
                          : undefined,
                    },
                    kind: "snooze",
                  })
                }
              >
                <I.clock /> {t("Later")}
              </button>
              <button
                type="button"
                className="btn green"
                onClick={() => setBulkSettle(true)}
              >
                <I.rupee /> {t("Record")}
              </button>
            </div>
          </div>,
          document.body,
        )}
      <RemindAllSheet
        open={remindAll}
        rows={overdueRows}
        onClose={() => setRemindAll(false)}
      />
      <RemindAllSheet
        open={bulkRemind}
        rows={pickedRows}
        title="Send reminders"
        onClose={() => {
          setBulkRemind(false);
          stopSelecting();
        }}
      />
      <LogFollowUpSheet
        target={followTarget?.target ?? null}
        initialKind={followTarget?.kind ?? "promise"}
        onClose={() => setFollowTarget(null)}
        onSaved={() => {
          stopSelecting();
        }}
      />
      <BulkSettleSheet
        open={bulkSettle}
        rows={pickedRows}
        onClose={() => setBulkSettle(false)}
        onDone={() => {
          setBulkSettle(false);
          stopSelecting();
        }}
      />
      <ChargeSheet
        chargeId={charge}
        record={recording}
        amount={prefill}
        dock
        onClose={() => {
          setCharge(null);
          setRecording(false);
          setPrefill(undefined);
        }}
      />
    </Page>
  );
}

/**
 * Swipe actions for a ledger line (components/Swipeable.tsx): swipe right to record the payment (or review a claim),
 * left to send a WhatsApp reminder or call; hold for everything, including the tenant's page and copying the number.
 */
function ledgerActions(
  r: LedgerRow,
  h: {
    owner: string;
    record: () => void;
    open: () => void;
    tenant: () => void;
    copied: (ok: boolean) => void;
  },
) {
  const start: RowAction[] = [];
  const end: RowAction[] = [];
  const menu: RowAction[] = [];
  if (r.pending > 0)
    start.push({
      key: "review",
      label: "Review",
      icon: "checkCircle",
      tone: "var(--purple-fill)",
      full: true,
      run: h.open,
    });
  else if (r.balance > 0)
    start.push({
      key: "record",
      label: "Paid",
      icon: "rupee",
      tone: "var(--green-fill)",
      full: true,
      run: h.record,
    });
  if (r.tenantPhone) {
    if (r.balance > 0 && r.pending === 0)
      end.push({
        key: "remind",
        label: "Remind",
        icon: "chat",
        tone: "#1c9d4f",
        href: whatsappLink(r.tenantPhone, smartReminder(r, h.owner)),
        run: () => markReminded([r.id]),
      });
    end.push({
      key: "call",
      label: "Call",
      icon: "phone",
      tone: "var(--accent-fill)",
      href: telLink(r.tenantPhone),
    });
  }
  menu.push({
    key: "tenant",
    label: "Open tenant",
    icon: "person",
    tone: "var(--indigo)",
    run: h.tenant,
  });
  if (r.tenantPhone)
    menu.push({
      key: "copy",
      label: "Copy phone number",
      icon: "copy",
      tone: "var(--gray-text)",
      run: () => void copyText(r.tenantPhone).then(h.copied),
    });
  return { start, end, menu };
}

function LedgerLine({
  r,
  onOpen,
  showMonth,
  selecting,
  selectable,
  selected,
  onSelect,
  actions,
}: {
  r: LedgerRow;
  onOpen: () => void;
  showMonth: boolean;
  selecting: boolean;
  selectable: boolean;
  selected: boolean;
  onSelect: () => void;
  actions: { start: RowAction[]; end: RowAction[]; menu: RowAction[] };
}) {
  if (selecting) {
    return (
      <LedgerButton
        r={r}
        showMonth={showMonth}
        selecting
        selectable={selectable}
        selected={selected}
        onOpen={selectable ? onSelect : onOpen}
      />
    );
  }
  return (
    <Swipeable title={`${r.tenantName} · ${monthLabel(r.month)}`} {...actions}>
      <LedgerButton
        r={r}
        onOpen={onOpen}
        showMonth={showMonth}
        selecting={false}
        selectable={false}
        selected={false}
      />
    </Swipeable>
  );
}

function LedgerButton({
  r,
  onOpen,
  showMonth,
  selecting,
  selectable,
  selected,
}: {
  r: LedgerRow;
  onOpen: () => void;
  showMonth: boolean;
  selecting: boolean;
  selectable: boolean;
  selected: boolean;
}) {
  return (
    <button
      type="button"
      className="row"
      disabled={selecting && !selectable}
      aria-pressed={selecting && selectable ? selected : undefined}
      onClick={onOpen}
    >
      {selecting && selectable && (
        <span className="pick" aria-hidden="true">
          {selected && <I.check />}
        </span>
      )}
      <Avatar name={r.tenantName} />
      <span className="grow">
        <span className="title" style={{ display: "block" }}>
          {r.tenantName}
        </span>
        <span className="sub" style={{ display: "block" }}>
          {showMonth ? `${monthLabel(r.month)} · ` : ""}
          {r.unitLabel} · {chargeSub(r)}
        </span>
        <FollowBadge f={r.followUp} />
      </span>
      <span className="end">
        <span className="stack">
          <span className={`num money ${r.overdue ? "c-red" : ""}`}>
            {rupees(r.balance > 0 ? r.balance : r.amount)}
          </span>
          <StatusPill status={r.status} />
        </span>
        {!selecting && <I.chevR className="chev" />}
      </span>
    </button>
  );
}

/**
 * WhatsApp can't send in bulk, so this is a queue: one tap per tenant opens the prefilled message, and each sent
 * reminder is ticked off and logged so nobody gets two.
 */
function RemindAllSheet({
  open,
  rows,
  title = "Remind overdue tenants",
  onClose,
}: {
  open: boolean;
  rows: LedgerRow[];
  title?: string;
  onClose: () => void;
}) {
  const t = useT();
  const { me } = useAuth();
  const owner = me?.profile?.fullName || "Owner";
  const [sent, setSent] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (open) setSent(new Set());
  }, [open]);
  const withPhone = rows.filter((r) => r.tenantPhone);
  const left = withPhone.filter((r) => !sent.has(r.id)).length;
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <Section
        footer={
          left
            ? t(
                "{left} still to send. Each tap opens WhatsApp with the message written; send it and come back for the next.",
                { left },
              )
            : t(
                "All reminders sent. Payments show up under To confirm as tenants respond.",
              )
        }
      >
        <div className="list dense">
          {withPhone.map((r) => {
            const done = sent.has(r.id);
            const late = -daysFromToday(r.dueDate);
            return (
              <a
                key={r.id}
                className="row"
                href={whatsappLink(r.tenantPhone, smartReminder(r, owner))}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  haptic();
                  setSent((cur) => new Set(cur).add(r.id));
                  markReminded([r.id]);
                }}
              >
                <Avatar name={r.tenantName} />
                <span className="grow">
                  <span className="title" style={{ display: "block" }}>
                    {r.tenantName}
                  </span>
                  <span className="sub" style={{ display: "block" }}>
                    {r.overdue
                      ? t("{value} · {amount} · {late} {value2} late", {
                          value: monthLabel(r.month),
                          amount: rupees(r.balance),
                          late,
                          value2: late === 1 ? t("day") : t("days"),
                        })
                      : `${monthLabel(r.month)} · ${rupees(r.balance)} · ${chargeSub(r)}`}
                  </span>
                </span>
                <span className="end">
                  {done ? (
                    <StatusPill status="done" label="Sent" />
                  ) : (
                    <span className="mini-btn wa-btn">
                      <I.chat /> {t("Send")}
                    </span>
                  )}
                </span>
              </a>
            );
          })}
        </div>
      </Section>
    </Sheet>
  );
}

/** Mark several unpaid months paid in cash at once, or waive unwaived late fees on them together. */
function BulkSettleSheet({
  open,
  rows,
  onClose,
  onDone,
}: {
  open: boolean;
  rows: LedgerRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const [paidOn, setPaidOn] = useState(todayISO());
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"" | "paid" | "waive">("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    setPaidOn(todayISO());
    setNote("");
    setReason("");
    setBusy("");
    setErr("");
  }, [open]);

  const total = rows.reduce((s, r) => s + r.balance, 0);
  const feeRows = rows.filter((r) => (r.fees ?? 0) > 0);
  const feeTotal = feeRows.reduce((s, r) => s + (r.fees ?? 0), 0);

  async function markPaid() {
    if (!rows.length) return;
    if (paidOn > todayISO())
      return setErr(t("The payment date can't be in the future."));
    setBusy("paid");
    setErr("");
    try {
      const res = await api<{
        ok: true;
        count: number;
        skipped: number;
        total: number;
      }>("/api/charges/bulk/paid", {
        body: { ids: rows.map((r) => r.id), paidOn, note: note.trim() },
      });
      haptic("money");
      refreshRent();
      refreshFollowUps();
      toast(
        res.skipped > 0
          ? t("{count} marked paid ({skipped} skipped)", {
              count: res.count,
              skipped: res.skipped,
            })
          : res.count === 1
            ? t("1 month marked paid")
            : t("{n} months marked paid", { n: res.count }),
        "checkCircle",
      );
      onDone();
    } catch (e) {
      setErr(
        e instanceof ApiError
          ? e.message
          : t("That didn't work. Please try again."),
      );
    } finally {
      setBusy("");
    }
  }

  async function waiveFees() {
    if (!feeRows.length) return;
    if (!reason.trim()) return setErr(t("Say why the fees are being waived."));
    setBusy("waive");
    setErr("");
    try {
      const res = await api<{
        ok: true;
        waived: number;
        skippedPaid: number;
        amount: number;
      }>("/api/charges/bulk/waive-fees", {
        body: { ids: feeRows.map((r) => r.id), reason: reason.trim() },
      });
      haptic("success");
      refreshRent();
      refreshFollowUps();
      toast(
        res.waived > 0
          ? t("Waived {amount} in late fees", { amount: rupees(res.amount) })
          : res.skippedPaid > 0
            ? t("Those fees are already covered by payments")
            : t("No unwaived late fees found"),
        res.waived > 0 ? "checkCircle" : "alert",
      );
      if (res.waived > 0) onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : t("Couldn't waive the fees."));
    } finally {
      setBusy("");
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("Record {n} payments", { n: rows.length })}
    >
      <Section>
        <div className="follow-who">
          <b>
            {rows.length === 1
              ? t("1 month selected")
              : t("{n} months selected", { n: rows.length })}
          </b>
          <span className="num">{rupees(total)}</span>
        </div>
      </Section>

      <Section
        title="Mark all paid in cash"
        footer="Records a confirmed cash payment for the remaining balance of each selected month and issues receipts when enabled."
      >
        <div className="list">
          <Field
            label="Received on"
            type="date"
            value={paidOn}
            onChange={setPaidOn}
          />
          <Field
            label="Note"
            value={note}
            onChange={setNote}
            placeholder="Optional"
            maxLength={200}
          />
        </div>
        <button
          className="btn green mt12"
          disabled={!!busy || !rows.length}
          onClick={markPaid}
        >
          {busy === "paid" ? (
            <Spinner />
          ) : (
            <>
              <I.check /> {t("Mark paid · {amount}", { amount: rupees(total) })}
            </>
          )}
        </button>
      </Section>

      {feeTotal > 0 && (
        <Section
          title="Waive late fees"
          footer={t("{amount} in late fees across {n} selected {value}.", {
            amount: rupees(feeTotal),
            n: feeRows.length,
            value: feeRows.length === 1 ? t("month") : t("months"),
          })}
        >
          <div className="list">
            <Field
              label="Reason"
              value={reason}
              onChange={setReason}
              placeholder="e.g. Bank holiday, agreed discount"
              maxLength={200}
            />
          </div>
          <button
            className="btn tinted mt12"
            disabled={!!busy || !reason.trim()}
            onClick={waiveFees}
          >
            {busy === "waive" ? (
              <Spinner />
            ) : (
              t("Waive {amount} in late fees", { amount: rupees(feeTotal) })
            )}
          </button>
        </Section>
      )}

      <FormError text={err} />
    </Sheet>
  );
}
