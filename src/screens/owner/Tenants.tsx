import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ApiError, useApi } from "../../lib/api";
import { parseRentAmount, rupees, todayISO } from "../../lib/format";
import type { TenantListItem, WorkspaceResponse } from "../../lib/types";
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
  SelectField,
  Sheet,
  Skeleton,
  Spinner,
  StatusPill,
  useToast,
} from "../../components/kit";
import { I } from "../../components/icons";
import { Swipeable, type RowAction } from "../../components/Swipeable";
import { telLink, whatsappLink } from "../../lib/links";
import { refreshRent } from "./ChargeSheet";
import { sendOrQueue } from "../../lib/sync/outbox";
import {
  normalizeOptionalEmail,
  normalizePhone,
  parseWhole,
  UNUSUAL_RENT,
  unusualRent,
} from "../../../shared/validate";
import "../../styles/owner.css";
import { useT } from "../../lib/i18n";

export default function Tenants() {
  const tx = useT();
  const { data, error, loading, reload } =
    useApi<TenantListItem[]>("/api/tenants");
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(params.get("new") === "1");
  const [q, setQ] = useState("");
  const nav = useNavigate();

  const { active, past } = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = (data ?? []).filter(
      (t) =>
        !s ||
        [t.fullName, t.unitLabel, t.propertyName, t.phone].some((x) =>
          x.toLowerCase().includes(s),
        ),
    );
    return {
      active: list.filter((t) => t.active),
      past: list.filter((t) => !t.active),
    };
  }, [data, q]);

  const owed = (data ?? []).reduce((s, t) => s + (t.balance ?? 0), 0);
  const close = () => {
    setAdding(false);
    if (params.get("new")) setParams({}, { replace: true });
  };

  return (
    <Page
      title="Tenants"
      eyebrow={
        data
          ? tx("{n} active{value}", {
              n: data.filter((t) => t.active).length,
              value: owed ? ` · ${rupees(owed)} outstanding` : "",
            })
          : undefined
      }
      right={
        <NavButton
          icon="plus"
          label="Add tenant"
          accent
          onClick={() => setAdding(true)}
        />
      }
    >
      {(data?.length ?? 0) > 4 && (
        <div className="pad mb16">
          <label className="search">
            <I.search />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tx("Search name, unit or phone")}
              aria-label={tx("Search tenants")}
            />
          </label>
        </div>
      )}
      {loading ? (
        <Section>
          <Skeleton rows={6} />
        </Section>
      ) : error || !data ? (
        <ErrorState
          error={error ?? { message: "Couldn't load tenants." }}
          retry={reload}
        />
      ) : !data.length ? (
        <Empty
          icon="people"
          title="No tenants yet"
          text="Add a tenant to a unit with their rent and due day. Their monthly charges start right away."
          action={
            <button className="btn md auto" onClick={() => setAdding(true)}>
              <I.userPlus /> {tx("Add tenant")}
            </button>
          }
        />
      ) : !active.length && !past.length ? (
        <Empty
          icon="search"
          title="No matches"
          text={tx("No tenant matches “{q}”.", { q })}
        />
      ) : (
        <>
          {active.length > 0 && (
            <Section title={past.length ? tx("Current") : undefined}>
              <div className="list dense">
                {active.map((t) => (
                  <TenantLine
                    key={t.id}
                    t={t}
                    onOpen={() => nav(`/tenants/${t.id}`)}
                  />
                ))}
              </div>
            </Section>
          )}
          {past.length > 0 && (
            <Section title="Past tenants">
              <div className="list dense">
                {past.map((t) => (
                  <TenantLine
                    key={t.id}
                    t={t}
                    onOpen={() => nav(`/tenants/${t.id}`)}
                  />
                ))}
              </div>
            </Section>
          )}
        </>
      )}
      <AddTenantSheet
        open={adding}
        onClose={close}
        onAdded={(id) => {
          close();
          // null: saved on this phone while offline, so there is no tenant page to open yet.
          if (id) nav(`/tenants/${id}`);
        }}
      />
    </Page>
  );
}

/** Swipe right to record rent, left to WhatsApp or call; hold for every action (components/Swipeable.tsx). */
function TenantLine({ t, onOpen }: { t: TenantListItem; onOpen: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const start: RowAction[] = [];
  const end: RowAction[] = [];
  if (t.active && (t.balance ?? 0) > 0)
    start.push({
      key: "record",
      label: t.awaiting ? "Review" : "Paid",
      icon: t.awaiting ? "checkCircle" : "rupee",
      tone: t.awaiting ? "var(--purple-fill)" : "var(--green-fill)",
      full: true,
      run: () => nav(`/rent?tenant=${t.id}&record=1`),
    });
  if (t.phone) {
    end.push({
      key: "wa",
      label: "WhatsApp",
      icon: "chat",
      tone: "#1c9d4f",
      href: whatsappLink(t.phone, ""),
    });
    end.push({
      key: "call",
      label: "Call",
      icon: "phone",
      tone: "var(--accent-fill)",
      href: telLink(t.phone),
    });
  }
  const menu: RowAction[] = [
    {
      key: "open",
      label: "Open tenant",
      icon: "person",
      tone: "var(--indigo)",
      run: onOpen,
    },
  ];
  if (t.phone)
    menu.push({
      key: "copy",
      label: "Copy phone number",
      icon: "copy",
      tone: "var(--gray-text)",
      run: () =>
        void copyText(t.phone).then((ok) =>
          toast(
            ok ? "Phone number copied" : "Couldn't copy",
            ok ? "copy" : "alert",
          ),
        ),
    });
  return (
    <Swipeable title={t.fullName} start={start} end={end} menu={menu}>
      <TenantButton t={t} onOpen={onOpen} />
    </Swipeable>
  );
}

function TenantButton({
  t,
  onOpen,
}: {
  t: TenantListItem;
  onOpen: () => void;
}) {
  const tx = useT();
  let end;
  if (!t.active) end = <span className="pill gray">{tx("Moved out")}</span>;
  else if (t.awaiting)
    end = (
      <span className="stack">
        <span className="num money">{rupees(t.balance)}</span>
        <StatusPill status="awaiting" />
      </span>
    );
  else if (t.overdue)
    end = (
      <span className="stack">
        <span className="num money c-red">{rupees(t.balance)}</span>
        <StatusPill status="overdue" />
      </span>
    );
  else if (t.balance)
    end = (
      <span className="stack">
        <span className="num money">{rupees(t.balance)}</span>
        <StatusPill status="due" />
      </span>
    );
  else end = <StatusPill status="paid" label="Paid up" />;
  return (
    <button type="button" className="row" onClick={onOpen}>
      <Avatar name={t.fullName} />
      <span className="grow">
        <span className="title" style={{ display: "block" }}>
          {t.fullName}
        </span>
        <span className="sub" style={{ display: "block" }}>
          {[t.unitLabel, t.propertyName].filter(Boolean).join(" · ") ||
            tx("No unit")}
          {t.active && !t.linked && tx(" · not on app")}
        </span>
      </span>
      <span className="end">
        {end}
        <I.chevR className="chev" />
      </span>
    </button>
  );
}

const blank = {
  fullName: "",
  phone: "",
  email: "",
  rent: "",
  dueDay: "5",
  deposit: "",
  startDate: todayISO(),
  endDate: "",
  idNote: "",
  emergencyContact: "",
};

export function AddTenantSheet({
  open,
  onClose,
  onAdded,
  unitId,
}: {
  open: boolean;
  onClose: () => void;
  /** The new tenant's id, or null when it was saved on this phone to send later (offline). */
  onAdded: (id: number | null) => void;
  unitId?: number;
}) {
  const tx = useT();
  const ws = useApi<WorkspaceResponse>(open ? "/api/workspace" : null);
  const toast = useToast();
  const [f, setF] = useState(blank);
  const [unit, setUnit] = useState<number>(unitId ?? 0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  /** What the owner already saw and chose to save anyway: an unusual rent, or someone already renting. */
  const [confirmed, setConfirmed] = useState<{
    unusual?: string;
    duplicate?: boolean;
  }>({});
  const again = !!(confirmed.unusual || confirmed.duplicate);
  const set = (k: keyof typeof blank) => (v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setConfirmed({});
  };

  const vacant = (ws.data?.properties ?? []).flatMap((p) =>
    p.units
      .filter((u) => !u.tenancy)
      .map((u) => ({ ...u, propertyName: p.name })),
  );

  function chooseUnit(id: number) {
    setUnit(id);
    setConfirmed({});
    const u = vacant.find((x) => x.id === id);
    if (u?.baseRent)
      setF((x) => ({
        ...x,
        rent: String(u.baseRent),
        deposit: x.deposit || String(u.baseRent * 2),
      }));
  }

  async function save() {
    const rent = parseRentAmount(f.rent, 1);
    const deposit = parseRentAmount(f.deposit);
    if (!f.fullName.trim()) return setErr("Enter the tenant's name.");
    if (!unit) return setErr("Choose a vacant unit.");
    if (rent === null) return setErr("Enter a valid monthly rent.");
    if (deposit === null) return setErr("Enter a valid deposit.");
    const due = parseWhole(f.dueDay, 1, 28);
    if (due === null)
      return setErr("The due day must be between 1 and 28.");
    const phone = normalizePhone(f.phone);
    if (!phone.ok) return setErr(phone.error);
    const email = normalizeOptionalEmail(f.email);
    if (!email.ok) return setErr(email.error);
    // A rent of ₹50 or a deposit of 5 years' rent is usually a typo: say so once, save on the second tap.
    const unusual = unusualRent(rent, deposit);
    if (unusual && confirmed.unusual !== `${rent}/${deposit}`) {
      setConfirmed((x) => ({ ...x, unusual: `${rent}/${deposit}` }));
      return setErr(UNUSUAL_RENT[unusual]);
    }
    setBusy(true);
    setErr("");
    try {
      const u = vacant.find((x) => x.id === unit);
      const r = await sendOrQueue<{ id: number }>({
        kind: "tenant",
        body: {
          ...f,
          phone: phone.value,
          email: email.value,
          unitId: unit,
          rent,
          dueDay: due,
          deposit,
          endDate: f.endDate || null,
          ...(confirmed.duplicate ? { confirmDuplicate: true } : {}),
        },
        title: f.fullName.trim(),
        detail: [u?.propertyName, u?.label, `${rupees(rent)}/month`]
          .filter(Boolean)
          .join(" · "),
      });
      if (r.queued)
        toast(
          tx("Saved on this phone. It's sent when you're back online."),
          "cloudUp",
        );
      else {
        refreshRent();
        ws.reload();
        toast(`${f.fullName.trim().split(" ")[0]} added`);
      }
      setF(blank);
      setUnit(0);
      setConfirmed({});
      onAdded(r.queued ? null : r.data.id);
    } catch (e) {
      // Someone renting now has this phone or email: the owner checks, then taps again to add a second record.
      if (e instanceof ApiError && e.code === "possible_duplicate")
        setConfirmed((x) => ({ ...x, duplicate: true }));
      setErr(e instanceof ApiError ? e.message : "Couldn't add the tenant.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New tenant"
      onDone={save}
      doneLabel={again ? "Add anyway" : "Add tenant"}
      busy={busy}
    >
      {ws.loading ? (
        <Section>
          <Skeleton rows={3} avatar={false} />
        </Section>
      ) : !vacant.length ? (
        <Empty
          icon="key"
          title="No vacant units"
          text="Every unit has an active tenant. Add a unit, or end a tenancy first."
        />
      ) : (
        <>
          <Section title="Tenant">
            <div className="list">
              <Field
                label="Name"
                value={f.fullName}
                onChange={set("fullName")}
                placeholder="Full name"
                autoComplete="off"
                maxLength={80}
              />
              <Field
                label="Mobile"
                value={f.phone}
                onChange={set("phone")}
                type="tel"
                inputMode="tel"
                placeholder="98450 12345"
                maxLength={20}
              />
              <Field
                label="Email"
                value={f.email}
                onChange={set("email")}
                type="email"
                inputMode="email"
                placeholder="Optional"
                maxLength={120}
              />
            </div>
          </Section>
          <Section
            title="Tenancy"
            footer="Charges are created for each month from the start date. Due days are capped at 28 so every month has one."
          >
            <div className="list">
              <SelectField
                label="Unit"
                value={unit}
                onChange={chooseUnit}
                options={[
                  { value: 0, label: "Choose…" },
                  ...vacant.map((u) => ({
                    value: u.id,
                    label: `${u.label} · ${u.propertyName}`,
                  })),
                ]}
              />
              <Field
                label="Monthly rent"
                value={f.rent}
                onChange={set("rent")}
                inputMode="numeric"
                prefix="₹"
                placeholder="0"
              />
              <Field
                label="Due day"
                value={f.dueDay}
                onChange={set("dueDay")}
                inputMode="numeric"
                placeholder="5"
                maxLength={2}
              />
              <Field
                label="Deposit"
                value={f.deposit}
                onChange={set("deposit")}
                inputMode="numeric"
                prefix="₹"
                placeholder="0"
              />
              <Field
                label="Start date"
                type="date"
                value={f.startDate}
                onChange={set("startDate")}
              />
              <Field
                label="End date"
                type="date"
                value={f.endDate}
                onChange={set("endDate")}
              />
            </div>
          </Section>
          <Section title="Records">
            <div className="list">
              <Field
                label="ID note"
                value={f.idNote}
                onChange={set("idNote")}
                placeholder="e.g. Aadhaar ending 4417"
                maxLength={200}
              />
              <Field
                label="Emergency"
                value={f.emergencyContact}
                onChange={set("emergencyContact")}
                placeholder="Name and phone"
                maxLength={120}
              />
            </div>
            <FormError text={err} />
            <button className="btn mt16" onClick={save} disabled={busy}>
              {busy ? <Spinner /> : tx(again ? "Add anyway" : "Add tenant")}
            </button>
          </Section>
        </>
      )}
    </Sheet>
  );
}
