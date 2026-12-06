import { useEffect, useState } from "react";
import { parseAmount } from "../../../shared/validate";
import { api, ApiError, useApi } from "../../lib/api";
import { dateLabel, rupees, todayISO } from "../../lib/format";
import {
  ago,
  dayLabel,
  followBadge,
  KIND,
  logFollowUp,
  logFollowUps,
  quickDates,
  refreshFollowUps,
  type FollowInput,
} from "../../lib/followups";
import { useT } from "../../lib/i18n";
import { haptic } from "../../lib/ui/perf";
import type { FollowKind, FollowUp, FollowUpsResponse } from "../../lib/types";
import {
  Field,
  FormError,
  Section,
  Sheet,
  Skeleton,
  Spinner,
  useToast,
} from "../../components/kit";
import { I, Icon } from "../../components/icons";
import "../../styles/owner.css";

/** The small pill on a ledger line: promise missed, promised Fri 5 Dec, follow up today, on hold, reminded. */
export function FollowBadge({ f }: { f: FollowUp | null | undefined }) {
  const b = followBadge(f);
  if (!b) return null;
  return (
    <span className={`follow-badge ${b.tone}`}>
      <Icon name={b.icon} />
      {b.text}
    </span>
  );
}

const KINDS: FollowKind[] = [
  "promise",
  "call",
  "no_answer",
  "visit",
  "snooze",
  "note",
];

/** Where each outcome sends the month next, unless the owner picks another date. */
function defaultFollowUp(kind: FollowKind, today: string): string {
  if (kind === "no_answer")
    return new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  if (kind === "snooze")
    return new Date(Date.parse(today) + 3 * 86_400_000)
      .toISOString()
      .slice(0, 10);
  return "";
}

export interface LogTarget {
  ids: number[];
  /** For one month: who and how much, shown at the top and used for the promise amount. */
  tenantName?: string;
  balance?: number;
}

/**
 * Log what happened when chasing rent: a promise to pay (with a date and, for one month, an amount), a call, no
 * answer, a visit, a note, or "follow up later". Works for one month or many (bulk on the Rent screen).
 */
export function LogFollowUpSheet({
  target,
  initialKind = "promise",
  onClose,
  onSaved,
}: {
  target: LogTarget | null;
  initialKind?: FollowKind;
  onClose: () => void;
  onSaved?: (kind: FollowKind) => void;
}) {
  const t = useT();
  const toast = useToast();
  const today = todayISO();
  const [kind, setKind] = useState<FollowKind>(initialKind);
  const [promiseOn, setPromiseOn] = useState(
    quickDates(today)[1]?.value ?? today,
  );
  const [amount, setAmount] = useState("");
  const [followUpOn, setFollowUpOn] = useState(
    defaultFollowUp(initialKind, today),
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const open = !!target;
  const many = (target?.ids.length ?? 0) > 1;

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setPromiseOn(quickDates(today)[1]?.value ?? today);
    setAmount("");
    setFollowUpOn(defaultFollowUp(initialKind, today));
    setNote("");
    setErr("");
  }, [open, initialKind, today]);

  const pickKind = (k: FollowKind) => {
    haptic("nav");
    setKind(k);
    setFollowUpOn(defaultFollowUp(k, today));
    setErr("");
  };

  async function save() {
    if (!target) return;
    const input: FollowInput = { kind, note: note.trim() };
    if (kind === "promise") {
      input.promiseOn = promiseOn;
      const parsed = parseAmount(amount, { blank: 0 });
      if (!parsed.ok) return setErr(t(parsed.error));
      if (parsed.value > 0 && !many) input.promiseAmount = parsed.value;
    } else if (followUpOn) input.followUpOn = followUpOn;
    if (kind === "snooze" && !followUpOn)
      return setErr(t("Pick when to follow up."));
    if (kind === "note" && !note.trim()) return setErr(t("Write a note."));
    setBusy(true);
    setErr("");
    try {
      if (many) await logFollowUps(target.ids, input);
      else await logFollowUp(target.ids[0], input);
      haptic("success");
      toast(
        many
          ? t("Saved on {n} months", { n: target.ids.length })
          : kind === "promise"
            ? t("Promise saved for {date}", {
                date: dayLabel(promiseOn, today),
              })
            : t("Follow-up saved"),
        "check",
      );
      onSaved?.(kind);
      onClose();
    } catch (e) {
      setErr(
        e instanceof ApiError
          ? e.message
          : t("Couldn't save. Check your connection and try again."),
      );
    } finally {
      setBusy(false);
    }
  }

  const dateChips = (
    value: string,
    set: (v: string) => void,
    withToday: boolean,
    allowNone: boolean,
  ) => (
    <div className="chips follow-dates" role="group">
      {allowNone && (
        <button
          type="button"
          className="chip"
          aria-pressed={!value}
          onClick={() => set("")}
        >
          {t("No date")}
        </button>
      )}
      {quickDates(today, withToday).map((d) => (
        <button
          key={d.value}
          type="button"
          className="chip"
          aria-pressed={value === d.value}
          onClick={() => set(d.value)}
        >
          {d.label}
        </button>
      ))}
    </div>
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        many
          ? t("Follow up on {n} months", { n: target?.ids.length ?? 0 })
          : "Log follow-up"
      }
      onDone={save}
      doneLabel="Save"
      busy={busy}
    >
      {target?.tenantName && (
        <Section>
          <div className="follow-who">
            <b>{target.tenantName}</b>
            {target.balance ? (
              <span className="num">
                {t("{amount} due", { amount: rupees(target.balance) })}
              </span>
            ) : null}
          </div>
        </Section>
      )}
      <Section title="What happened?">
        <div
          className="follow-kinds"
          role="radiogroup"
          aria-label={t("What happened?")}
        >
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              className="follow-kind"
              onClick={() => pickKind(k)}
            >
              <span className="icon-sq" style={{ background: KIND[k].tone }}>
                <Icon name={KIND[k].icon} />
              </span>
              {t(KIND[k].label)}
            </button>
          ))}
        </div>
      </Section>

      {kind === "promise" ? (
        <Section
          title="They'll pay on"
          footer="On that day the month comes back into your collection round. If the money hasn't come by the next day, it shows as a missed promise."
        >
          {dateChips(promiseOn, setPromiseOn, true, false)}
          <div className="list mt8">
            <Field
              label="Date"
              type="date"
              value={promiseOn}
              onChange={setPromiseOn}
            />
            {!many && (
              <Field
                label="Amount"
                value={amount}
                onChange={setAmount}
                inputMode="numeric"
                prefix="₹"
                placeholder={
                  target?.balance
                    ? t("Full {amount}", { amount: rupees(target.balance) })
                    : "Full balance"
                }
              />
            )}
          </div>
        </Section>
      ) : (
        <Section
          title={kind === "snooze" ? "Follow up on" : "Follow up again"}
          footer={
            kind === "snooze"
              ? "The month stays off your collection round until then."
              : "Leave it on No date to keep it in the round as usual."
          }
        >
          {dateChips(followUpOn, setFollowUpOn, false, kind !== "snooze")}
          {(kind === "snooze" || followUpOn) && (
            <div className="list mt8">
              <Field
                label="Date"
                type="date"
                value={followUpOn}
                onChange={setFollowUpOn}
              />
            </div>
          )}
        </Section>
      )}

      <Section>
        <div className="list">
          <Field
            label="Note"
            type="textarea"
            value={note}
            onChange={setNote}
            placeholder={
              kind === "note"
                ? "What was said"
                : "Optional, e.g. salary comes on the 7th"
            }
            maxLength={500}
          />
        </div>
        <FormError text={err} />
        <button className="btn mt12" onClick={save} disabled={busy}>
          {busy ? <Spinner /> : t("Save")}
        </button>
      </Section>
    </Sheet>
  );
}

/** One month's follow-up history inside the charge sheet, with the button that logs a new one. */
export function FollowUpSection({
  chargeId,
  tenantName,
  balance,
}: {
  chargeId: number;
  tenantName: string;
  balance: number;
}) {
  const t = useT();
  const toast = useToast();
  const { data, loading, reload } = useApi<FollowUpsResponse>(
    `/api/charges/${chargeId}/followups`,
  );
  const [logging, setLogging] = useState<FollowKind | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const notes = data?.notes ?? [];

  async function remove(id: number) {
    if (removing !== id) return setRemoving(id);
    try {
      await api(`/api/followups/${id}`, { method: "DELETE" });
      refreshFollowUps();
      reload();
      toast(t("Follow-up removed"), "trash");
    } catch (e) {
      toast(
        e instanceof ApiError ? e.message : t("Couldn't remove it"),
        "alert",
      );
    } finally {
      setRemoving(null);
    }
  }

  return (
    <Section
      title="Follow-ups"
      action={
        <button type="button" onClick={() => setLogging("promise")}>
          {t("Log")}
        </button>
      }
    >
      {loading && !data ? (
        <Skeleton rows={1} avatar={false} />
      ) : (
        <>
          {data?.summary && followBadge(data.summary) && (
            <div className="mb8">
              <FollowBadge f={data.summary} />
            </div>
          )}
          <div className="follow-quick">
            <button
              className="btn tinted md"
              onClick={() => setLogging("promise")}
            >
              <I.calendar /> {t("Promised to pay")}
            </button>
            <button
              className="btn gray md"
              onClick={() => setLogging("no_answer")}
            >
              <I.phone /> {t("No answer")}
            </button>
            <button
              className="btn gray md"
              onClick={() => setLogging("snooze")}
            >
              <I.clock /> {t("Later")}
            </button>
          </div>
          {notes.length > 0 ? (
            <ol className="follow-timeline mt12">
              {notes.map((n) => (
                <li key={n.id}>
                  <span
                    className="f-dot"
                    style={{ background: KIND[n.kind].tone }}
                  >
                    <Icon name={KIND[n.kind].icon} />
                  </span>
                  <div className="grow">
                    <div className="what">
                      {t(KIND[n.kind].label)}
                      {n.kind === "promise" && n.promiseOn && (
                        <>
                          {" · "}
                          {dayLabel(n.promiseOn)}
                          {n.promiseAmount
                            ? ` · ${rupees(n.promiseAmount)}`
                            : ""}
                        </>
                      )}
                      {n.kind !== "promise" && n.followUpOn && (
                        <>
                          {" "}
                          ·{" "}
                          {t("again {date}", { date: dateLabel(n.followUpOn) })}
                        </>
                      )}
                    </div>
                    {n.note && <div className="note">{n.note}</div>}
                    <div className="when">
                      {ago(n.createdAt)}
                      {n.byName ? ` · ${n.byName}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`follow-del ${removing === n.id ? "armed" : ""}`}
                    aria-label={
                      removing === n.id ? t("Tap again to remove") : t("Remove")
                    }
                    onClick={() => void remove(n.id)}
                    onBlur={() => setRemoving((r) => (r === n.id ? null : r))}
                  >
                    {removing === n.id ? t("Remove?") : <I.x />}
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <div className="t-sub c2 mt8">
              {data?.summary?.remindedAt
                ? t(
                    "Reminded on WhatsApp {when}. Log a promise or call here so you know when to chase next.",
                    {
                      when: ago(data.summary.remindedAt),
                    },
                  )
                : t(
                    "Log promises and calls here so you know when to chase next.",
                  )}
            </div>
          )}
        </>
      )}
      <LogFollowUpSheet
        target={logging ? { ids: [chargeId], tenantName, balance } : null}
        initialKind={logging ?? "promise"}
        onClose={() => setLogging(null)}
        onSaved={() => reload()}
      />
    </Section>
  );
}
