import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, invalidate, useApi } from "../../lib/api";
import {
  buildCsv,
  EXPORTS,
  saveText,
  type BackupDoc,
  type ExportKind,
} from "../../lib/share/export";
import type { BackupStatus } from "../../lib/backupStatus";
import { dateLabel, relTime } from "../../lib/format";
import {
  Page,
  Row,
  Section,
  Sheet,
  Spinner,
  useToast,
} from "../../components/kit";
import { I } from "../../components/icons";
import { useT } from "../../lib/i18n";

/*
 * Exports (CSV), the workspace backup (JSON) and restore, owner only. Route: /more/backup
 *
 *  - Everything comes from one read of `GET /api/backup.json`, kept for the visit, so each CSV after the first is
 *    instant and works even if the connection drops.
 *  - Restore (`POST /api/restore`) only works in an empty account (no properties or tenants), so it can never merge
 *    into or overwrite live data. The file is checked and summarised on the phone before anything is sent.
 */

/** Reads a file the owner picked. Returns the backup, or a message saying why it can't be used. */
async function readBackupFile(
  file: File,
): Promise<{ doc: BackupDoc } | { error: string }> {
  if (file.size > 15 * 1024 * 1024)
    return { error: "This file is too large to be a pOS backup." };
  let doc: unknown;
  try {
    doc = JSON.parse(await file.text());
  } catch {
    return { error: "This file isn't a pOS backup." };
  }
  const d = doc as Partial<BackupDoc> | null;
  if (!d || d.app !== "pOS" || !Array.isArray(d.properties))
    return { error: "This file isn't a pOS backup." };
  if (d.version !== 1)
    return {
      error:
        "This backup was made by a newer version of pOS. Update the app first.",
    };
  return { doc: d as BackupDoc };
}

export default function Backup() {
  const t = useT();
  const toast = useToast();
  const nav = useNavigate();
  const status = useApi<BackupStatus>("/api/backup/status");
  const [doc, setDoc] = useState<BackupDoc | null>(null);
  const [busy, setBusy] = useState<"" | "backup" | "restore" | ExportKind>("");
  const [picked, setPicked] = useState<{ name: string; doc: BackupDoc } | null>(
    null,
  );
  const file = useRef<HTMLInputElement>(null);

  async function load(): Promise<BackupDoc> {
    if (doc) return doc;
    const d = await api<BackupDoc>("/api/backup.json");
    setDoc(d);
    return d;
  }

  async function run(what: "backup" | ExportKind) {
    setBusy(what);
    try {
      const d = await load();
      if (what === "backup") {
        await saveText(
          JSON.stringify(d, null, 1),
          `pOS-backup-${d.exportedOn}.json`,
          "application/json",
        );
        invalidate("/api/backup/status");
        toast("Backup downloaded");
      } else {
        const { csv, filename } = buildCsv(d, what);
        const r = await saveText(csv, filename, "text/csv", true);
        if (r === "downloaded") toast("CSV downloaded");
      }
    } catch (e) {
      toast(
        e instanceof ApiError
          ? e.message
          : "Couldn't prepare the file. Try again.",
        "alert",
      );
    } finally {
      setBusy("");
    }
  }

  async function pick(f: File | undefined) {
    if (file.current) file.current.value = ""; // the same file can be picked again
    if (!f) return;
    const r = await readBackupFile(f);
    if ("error" in r) toast(r.error, "alert");
    else setPicked({ name: f.name, doc: r.doc });
  }

  async function restore() {
    if (!picked) return;
    setBusy("restore");
    try {
      await api("/api/restore", { method: "POST", body: picked.doc });
      setPicked(null);
      setDoc(null);
      invalidate("/api/");
      toast("Backup restored");
      nav("/", { replace: true });
    } catch (e) {
      toast(
        e instanceof ApiError
          ? e.message
          : "Couldn't restore the backup. Try again.",
        "alert",
      );
    } finally {
      setBusy("");
    }
  }

  const s = status.data;
  const p = picked?.doc;
  const summary: [string, number][] = p
    ? [
        ["Properties", p.properties.length],
        ["Units", p.units.length],
        ["Tenants", p.tenants.length],
        ["Rent months", p.charges.length],
        ["Payments", p.payments.length],
        ["Expenses", p.expenses.length],
        ["Requests", p.maintenanceRequests?.length ?? 0],
      ]
    : [];

  return (
    <Page title="Backup & restore" back tabs={false}>
      <Section
        title="Backup"
        footer={
          doc
            ? t(
                "Last read {date}: {n} properties, {n2} tenants, {n3} payments, {n4} expenses.",
                {
                  date: dateLabel(doc.exportedOn, true),
                  n: doc.properties.length,
                  n2: doc.tenants.length,
                  n3: doc.payments.length,
                  n4: doc.expenses.length,
                },
              )
            : t(
                "One file with everything in your account: properties, tenants, leases, rent, payments, receipts, expenses, requests, meter readings and settlements. It doesn't include passwords or photos.",
              )
        }
      >
        <div className="list icons">
          <Row
            icon="lock"
            iconBg="var(--accent)"
            title="Download full backup"
            sub={
              s?.lastBackupAt
                ? t("Last downloaded {when}", {
                    when: t(relTime(s.lastBackupAt)),
                  })
                : t("JSON file · keep it somewhere private")
            }
            onClick={() => !busy && run("backup")}
            end={
              busy === "backup" ? (
                <Spinner size={18} />
              ) : (
                <I.chevR className="chev" />
              )
            }
          />
        </div>
      </Section>

      <Section
        title="Restore"
        footer={
          s?.canRestore
            ? t(
                "Loads a backup into this account. Tenants and staff join again with new invites, and photos aren't part of a backup.",
              )
            : t(
                "Restore works only in an account with no properties or tenants yet, so it never mixes with or replaces your data. To move to a new pOS address, create a new account there (without demo data) and restore into it.",
              )
        }
      >
        <div className="list icons">
          <Row
            icon="restore"
            iconBg={s?.canRestore ? "var(--orange)" : "var(--label-3)"}
            title="Restore from a backup file"
            sub={
              s?.canRestore
                ? "Choose a pOS backup (.json)"
                : "Available in an empty account"
            }
            onClick={
              s?.canRestore && !busy ? () => file.current?.click() : undefined
            }
            end={
              busy === "restore" ? (
                <Spinner size={18} />
              ) : s?.canRestore ? (
                <I.chevR className="chev" />
              ) : undefined
            }
          />
        </div>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          hidden
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => void pick(e.target.files?.[0])}
        />
      </Section>

      <Section
        title="Export to a spreadsheet"
        footer="CSV files open in Excel, Google Sheets or your accountant's software. Amounts are in rupees."
      >
        <div className="list icons">
          {EXPORTS.map((x) => (
            <Row
              key={x.kind}
              icon="share"
              iconBg="var(--green)"
              title={x.title}
              sub={
                doc
                  ? t("{n} rows · {sub}", { n: x.count(doc), sub: x.sub })
                  : x.sub
              }
              onClick={() => !busy && run(x.kind)}
              end={
                busy === x.kind ? (
                  <Spinner size={18} />
                ) : (
                  <I.chevR className="chev" />
                )
              }
            />
          ))}
        </div>
      </Section>

      <Section>
        <div className="banner blue">
          <I.alert />
          <div className="grow">
            <b>{t("These files hold personal details")}</b>
            <span>
              {t(
                "Tenants' phone numbers, PANs and payment references are inside. Share them only with people you trust, like your CA.",
              )}
            </span>
          </div>
        </div>
      </Section>

      <Sheet
        open={!!picked}
        onClose={() => busy !== "restore" && setPicked(null)}
        title="Restore this backup?"
        onDone={restore}
        doneLabel="Restore"
        busy={busy === "restore"}
      >
        {p && (
          <>
            <Section
              title={t("Backup from {date}", {
                date: dateLabel(p.exportedOn, true),
              })}
              footer={t("File: {name}", { name: picked.name })}
            >
              <div className="list">
                {p.owner?.fullName && (
                  <Row title="Owner" value={p.owner.fullName} />
                )}
                {summary.map(([label, n]) => (
                  <Row key={label} title={label} value={String(n)} />
                ))}
              </div>
            </Section>
            <Section>
              <div className="banner blue">
                <I.alert />
                <div className="grow">
                  <b>{t("After restoring")}</b>
                  <span>
                    {t(
                      "Invite your tenants and staff again from Invites & people. Old receipt QR codes stop verifying; share receipts again from the restored payments.",
                    )}
                  </span>
                </div>
              </div>
            </Section>
          </>
        )}
      </Sheet>
    </Page>
  );
}
