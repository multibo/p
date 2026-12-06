import {
  and,
  count,
  eq,
  getTableColumns,
  getTableName,
  inArray,
  sql,
} from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import {
  automations,
  chargeAdjustments,
  charges,
  db,
  documents,
  expenses,
  leaseTerms,
  maintenanceRequests,
  meterReadings,
  paymentBatches,
  payments,
  photoUploads,
  profiles,
  properties,
  recurringExpenses,
  requestComments,
  collectionNotes,
  settlementDeductions,
  settlements,
  tenancies,
  tenancyAddons,
  tenancyCredits,
  tenants,
  transaction,
  units,
} from "../../db/index.ts";
import { isoDate, isoMonth, normalizeUpiId } from "../../../shared/validate.ts";

/*
 * Restore from a backup (`GET /api/backup.json`, worker/server/exportRoutes.ts) into an EMPTY workspace: a new account
 * or a fresh deployment. Nothing is ever merged into or written over live data.
 *
 *  - Every row gets a new id (the backup's ids may already belong to another workspace in this database), and every
 *    reference is rewritten through those new ids. A reference to a row that isn't in the backup rejects the file, so
 *    a hand-edited backup can't link into someone else's data.
 *  - People: the backup's owner becomes the person restoring it. Staff and tenant accounts aren't in a backup, so
 *    "recorded by", "assigned to" and similar links are cleared (the stored names stay) and tenants are re-invited.
 *  - New ids come from each table's own identity sequence (`nextval`), so rows added after the restore never collide
 *    with restored ones, and two restores at once can't pick the same ids.
 *  - Money: `charges.amount` already includes late fees, one-off charges and discounts, and the
 *    `charge_adjustment_add` trigger applies each unwaived adjustment again when its row is inserted. Charges therefore
 *    go in without them and the trigger puts them back, so every total ends up exactly as it was. Meter bills only
 *    move on UPDATE, so they need no special care; the payment triggers check every confirmed payment against its
 *    month, and the credit trigger checks the advance balance never dips below zero, as each row is inserted.
 *  - Columns a backup doesn't have take their defaults.
 *  - Photos aren't in a backup. Photo keys are kept only when the photo is still stored for this workspace.
 *  - Everything is written in one transaction: any failure leaves the workspace empty.
 */

type Row = Record<string, unknown>;

export class RestoreError extends Error {}

/** The workspace has no properties and no tenants (everything else in a backup hangs off those). */
export async function workspaceIsEmpty(ownerId: string): Promise<boolean> {
  const [[p], [t]] = await db.batch([
    db
      .select({ n: count() })
      .from(properties)
      .where(eq(properties.ownerId, ownerId)),
    db.select({ n: count() }).from(tenants).where(eq(tenants.ownerId, ownerId)),
  ]);
  return (p?.n ?? 0) === 0 && (t?.n ?? 0) === 0;
}

/**
 * How a column that points somewhere else is rewritten.
 *  - `owner`   the restoring owner's id
 *  - `person`  the restoring owner if it was the backup's owner, otherwise null
 *  - `clear`   always null (tenant account links, offline idempotency keys)
 *  - `photo` / `photos`  kept only for photos still stored for this workspace
 *  - `{ to }`  the new id of a row in another backup table (`optional`: null is allowed)
 */
type TableKey =
  | "properties"
  | "units"
  | "tenants"
  | "tenancies"
  | "leaseTerms"
  | "charges"
  | "chargeAdjustments"
  | "paymentBatches"
  | "payments"
  | "recurringExpenses"
  | "expenses"
  | "maintenanceRequests"
  | "requestComments"
  | "meterReadings"
  | "documents"
  | "settlements"
  | "settlementDeductions"
  | "automations"
  | "tenancyAddons"
  | "tenancyCredits"
  | "collectionNotes";
type Ref =
  | "owner"
  | "person"
  | "clear"
  | "photo"
  | "photos"
  | { to: TableKey; optional?: boolean };

/** Insert order matters: every table comes after the tables it points at. */

const SPECS: Record<TableKey, { table: PgTable; refs: Record<string, Ref> }> = {
  properties: { table: properties, refs: { ownerId: "owner" } },
  units: { table: units, refs: { propertyId: { to: "properties" } } },
  tenants: {
    table: tenants,
    refs: { ownerId: "owner", userId: "clear", clientKey: "clear" },
  },
  tenancies: {
    table: tenancies,
    refs: { unitId: { to: "units" }, tenantId: { to: "tenants" } },
  },
  leaseTerms: {
    table: leaseTerms,
    refs: {
      ownerId: "owner",
      tenancyId: { to: "tenancies" },
      createdBy: "person",
    },
  },
  charges: { table: charges, refs: { tenancyId: { to: "tenancies" } } },
  chargeAdjustments: {
    table: chargeAdjustments,
    refs: { ownerId: "owner", chargeId: { to: "charges" }, waivedBy: "person" },
  },
  paymentBatches: {
    table: paymentBatches,
    refs: {
      ownerId: "owner",
      tenancyId: { to: "tenancies" },
      recordedBy: "person",
      voidedBy: "person",
    },
  },
  payments: {
    table: payments,
    refs: {
      chargeId: { to: "charges" },
      batchId: { to: "paymentBatches", optional: true },
      recordedBy: "person",
      voidedBy: "person",
    },
  },
  recurringExpenses: {
    table: recurringExpenses,
    refs: {
      ownerId: "owner",
      propertyId: { to: "properties" },
      createdBy: "person",
    },
  },
  expenses: {
    table: expenses,
    refs: {
      propertyId: { to: "properties" },
      submittedBy: "person",
      recurringId: { to: "recurringExpenses", optional: true },
      clientKey: "clear",
    },
  },
  maintenanceRequests: {
    table: maintenanceRequests,
    refs: {
      unitId: { to: "units" },
      raisedBy: "person",
      assignedTo: "person",
      photoKeys: "photos",
      clientKey: "clear",
    },
  },
  requestComments: {
    table: requestComments,
    refs: {
      requestId: { to: "maintenanceRequests" },
      authorId: "person",
      photoPath: "photo",
      clientKey: "clear",
    },
  },
  meterReadings: {
    table: meterReadings,
    refs: {
      unitId: { to: "units", optional: true },
      chargeId: { to: "charges", optional: true },
      recordedBy: "person",
      approvedBy: "person",
      photoPath: "photo",
      clientKey: "clear",
    },
  },
  documents: {
    table: documents,
    refs: {
      ownerId: "owner",
      tenancyId: { to: "tenancies", optional: true },
      paymentId: { to: "payments", optional: true },
      batchId: { to: "paymentBatches", optional: true },
    },
  },
  settlements: {
    table: settlements,
    refs: {
      ownerId: "owner",
      tenancyId: { to: "tenancies" },
      finalizedBy: "person",
    },
  },
  settlementDeductions: {
    table: settlementDeductions,
    refs: { settlementId: { to: "settlements" } },
  },
  automations: { table: automations, refs: { ownerId: "owner" } },
  tenancyAddons: {
    table: tenancyAddons,
    refs: {
      ownerId: "owner",
      tenancyId: { to: "tenancies" },
      createdBy: "person",
    },
  },
  tenancyCredits: {
    table: tenancyCredits,
    refs: {
      ownerId: "owner",
      tenancyId: { to: "tenancies" },
      paymentId: { to: "payments", optional: true },
      createdBy: "person",
      clientKey: "clear",
    },
  },
  collectionNotes: {
    table: collectionNotes,
    refs: {
      ownerId: "owner",
      chargeId: { to: "charges" },
      createdBy: "person",
    },
  },
};

const ORDER = Object.keys(SPECS) as TableKey[];

/** Rows a restore accepts in one go. Far above a real workspace, low enough to stay inside one request. */
const MAX_ROWS = 25_000;
const MAX_TEXT = 20_000;
/** Rows per INSERT: far below Postgres's 65,535 bound parameters, and small statements for the pooler. */
const MAX_CHUNK_ROWS = 40;
const MAX_CHUNK_CHARS = 40_000;

export type { TableKey };
export type RestoreCounts = Record<TableKey, number>;

/** Checks the outer shape and returns each table's rows. Shared by the restore and its preview. */
export function readBackup(doc: unknown): {
  owner: Row;
  rows: Record<TableKey, Row[]>;
} {
  if (!doc || typeof doc !== "object")
    throw new RestoreError("This file isn't a pOS backup.");
  const d = doc as Row;
  if (d.app !== "pOS") throw new RestoreError("This file isn't a pOS backup.");
  if (d.version !== 1)
    throw new RestoreError(
      "This backup was made by a newer version of pOS. Update the app first.",
    );
  if (
    !d.owner ||
    typeof d.owner !== "object" ||
    typeof (d.owner as Row).id !== "string"
  )
    throw new RestoreError(
      "This backup has no owner, so it can't be restored.",
    );
  const rows = {} as Record<TableKey, Row[]>;
  let total = 0;
  for (const key of ORDER) {
    const list = d[key] ?? [];
    if (
      !Array.isArray(list) ||
      list.some((r) => !r || typeof r !== "object" || Array.isArray(r))
    )
      throw new RestoreError(`The backup's ${key} list is damaged.`);
    rows[key] = list as Row[];
    total += list.length;
  }
  if (total > MAX_ROWS)
    throw new RestoreError("This backup is too large to restore in the app.");
  return { owner: d.owner as Row, rows };
}

/** One column value, checked against the column's type. Throws on anything the app would never have written. */
type Col = {
  columnType: string;
  notNull: boolean;
  hasDefault: boolean;
  name: string;
};

/**
 * Text columns that hold a calendar day (YYYY-MM-DD) or a month (YYYY-MM), by database name. Postgres stores them as
 * text, so without this check a damaged or hand-edited backup could restore "2026-02-30" or "05/11/2026" and break
 * every screen and report that reads the row later.
 */
const DAY_COLUMNS = new Set([
  "move_in_date",
  "start_date",
  "end_date",
  "move_out_date",
  "next_escalation_date",
  "notice_given_on",
  "due_date",
  "paid_on",
  "date",
  "next_date",
  "read_on",
  "refund_paid_on",
  "promise_on",
  "follow_up_on",
]);
const MONTH_COLUMNS = new Set(["month", "from_month", "to_month"]);
/** Years a real pOS row can have; anything else is a typo or damage (0026, 20266). */
const yearOk = (v: string) => v >= "1900" && v < "2200";

/**
 * A day or month from a backup, or null when it isn't one. Older exports sometimes carried a full timestamp
 * ("2026-11-05T00:00:00.000Z"); the day is kept.
 */
export function backupDay(v: string): string | null {
  const day = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/.test(v) ? v.slice(0, 10) : v;
  return isoDate(day) && yearOk(day) ? day : null;
}
export const backupMonth = (v: string): string | null =>
  isoMonth(v) && yearOk(v) ? v : null;

/** Marks a column the backup doesn't have: the row is inserted without it, so the column's default applies. */
const SKIP = Symbol("skip");

const throwIt = (e: Error): never => {
  throw e;
};

function columnValue(key: TableKey, col: Col, v: unknown): unknown {
  const bad = () =>
    new RestoreError(
      `The backup has an unexpected value in ${key}.${col.name}.`,
    );
  if (v === undefined && col.hasDefault) return SKIP;
  if (v === null || v === undefined) {
    if (col.notNull) throw bad();
    return null;
  }
  switch (col.columnType) {
    case "PgInteger":
      if (
        typeof v !== "number" ||
        !Number.isSafeInteger(v) ||
        Math.abs(v) > 2_147_483_647
      )
        throw bad();
      return v;
    case "PgDoublePrecision":
      if (typeof v !== "number" || !Number.isFinite(v)) throw bad();
      return v;
    case "PgBoolean":
      if (typeof v !== "boolean") throw bad();
      return v;
    case "PgTimestamp": {
      const t =
        typeof v === "string" || typeof v === "number" ? new Date(v) : null;
      if (!t || Number.isNaN(t.getTime())) throw bad();
      return t;
    }
    case "PgJsonb": {
      if (typeof v !== "object") throw bad();
      const json = JSON.stringify(v);
      // Postgres can't store NUL in jsonb either; the app never writes one.
      if (json.length > MAX_TEXT || json.includes("\\u0000")) throw bad();
      return v;
    }
    case "PgText": {
      if (typeof v !== "string" || v.length > MAX_TEXT) throw bad();
      // NUL can't be stored in Postgres text (it would fail the whole restore); nothing the app saved has one.
      const text = v.replace(/\u0000/g, "");
      if (DAY_COLUMNS.has(col.name)) {
        // An optional day saved blank by an older version is simply no day.
        if (text === "" && !col.notNull) return null;
        return backupDay(text) ?? throwIt(bad());
      }
      if (MONTH_COLUMNS.has(col.name)) {
        if (text === "" && !col.notNull) return null;
        return backupMonth(text) ?? throwIt(bad());
      }
      return text;
    }
    default:
      throw bad();
  }
}

/**
 * Takes `n` fresh ids from `table`'s identity sequence. The sequence is first moved past any id already in the table
 * (rows inserted with an explicit id don't advance it), then `nextval` hands out ids no one else can get, even when
 * another restore or insert runs at the same moment. Must run inside the restore's transaction.
 */
async function reserveIds(table: PgTable, n: number): Promise<number[]> {
  if (!n) return [];
  const name = getTableName(table);
  const t = sql.identifier(name);
  await db.run(sql`select setval(pg_get_serial_sequence(${name}, 'id'), m)
    from (select max(id) as m from ${t}) s
    where m > coalesce(pg_sequence_last_value(pg_get_serial_sequence(${name}, 'id')::regclass), 0)`);
  const rows = await db.all<{ id: number }>(
    sql`select nextval(pg_get_serial_sequence(${name}, 'id'))::int as id from generate_series(1, ${n}::int)`,
  );
  return rows.map((r) => Number(r.id));
}

/** Splits rows into INSERT statements of a reasonable size. */
function chunks(rows: Row[]): Row[][] {
  const out: Row[][] = [];
  let cur: Row[] = [];
  let size = 0;
  for (const r of rows) {
    const s = JSON.stringify(r).length;
    if (
      cur.length &&
      (cur.length >= MAX_CHUNK_ROWS || size + s > MAX_CHUNK_CHARS)
    ) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(r);
    size += s;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Restores `doc` into `ownerId`'s workspace, which must be empty. Returns how many rows went into each table. */
export async function restoreBackup(
  ownerId: string,
  doc: unknown,
): Promise<RestoreCounts> {
  const { owner, rows } = readBackup(doc);
  if (!(await workspaceIsEmpty(ownerId)))
    throw new RestoreError(
      "Restore only works in an empty account. This account already has properties or tenants.",
    );
  const backupOwner = owner.id as string;

  // Photos still stored for this workspace (same database); any other photo key is dropped.
  const keys = new Set<string>();
  for (const r of rows.maintenanceRequests)
    if (Array.isArray(r.photoKeys)) r.photoKeys.forEach((k) => keys.add(k));
  for (const r of [...rows.requestComments, ...rows.meterReadings])
    if (typeof r.photoPath === "string") keys.add(r.photoPath);
  const strKeys = [...keys].filter((k): k is string => typeof k === "string");
  const kept = new Set(
    strKeys.length
      ? (
          await db
            .select({ key: photoUploads.key })
            .from(photoUploads)
            .where(
              and(
                inArray(photoUploads.key, strKeys),
                eq(photoUploads.ownerId, ownerId),
              ),
            )
        ).map((r) => r.key)
      : [],
  );

  for (const k of ORDER) {
    const seen = new Set<number>();
    for (const r of rows[k]) {
      if (
        typeof r.id !== "number" ||
        !Number.isSafeInteger(r.id) ||
        seen.has(r.id)
      )
        throw new RestoreError(
          `The backup's ${k} list has a missing or repeated id.`,
        );
      seen.add(r.id);
    }
  }

  // Unwaived adjustments per (old) charge id: the charge goes in without them and the adjustment trigger puts them
  // back. Late fees sit in `fees`, one-off charges (+) and discounts (-) in `other`; all are part of `amount`.
  const lateFees = new Map<number, number>();
  const others = new Map<number, number>();
  for (const a of rows.chargeAdjustments) {
    if (
      a.waivedAt != null ||
      typeof a.chargeId !== "number" ||
      typeof a.amount !== "number"
    )
      continue;
    const kind = a.kind ?? "late_fee";
    if (kind === "late_fee")
      lateFees.set(a.chargeId, (lateFees.get(a.chargeId) ?? 0) + a.amount);
    else if (kind === "charge")
      others.set(a.chargeId, (others.get(a.chargeId) ?? 0) + a.amount);
    else if (kind === "discount")
      others.set(a.chargeId, (others.get(a.chargeId) ?? 0) - a.amount);
  }

  const backupOwnerSettings = owner;
  const counts = {} as RestoreCounts;
  try {
    await transaction(async () => {
      // Two restores into the same account at once: the second waits here, then finds the workspace no longer empty.
      await db.run(
        sql`select 1 from ${profiles} where ${profiles.id} = ${ownerId} for update`,
      );
      if (!(await workspaceIsEmpty(ownerId)))
        throw new RestoreError(
          "Restore only works in an empty account. This account already has properties or tenants.",
        );
      // New ids from each table's sequence (see reserveIds).
      const ids = {} as Record<TableKey, Map<number, number>>;
      for (const k of ORDER) {
        const fresh = await reserveIds(SPECS[k].table, rows[k].length);
        ids[k] = new Map(rows[k].map((r, i) => [r.id as number, fresh[i]]));
      }

      for (const k of ORDER) {
        const { table, refs } = SPECS[k];
        const cols = getTableColumns(table) as unknown as Record<string, Col>;
        const out: Row[] = rows[k].map((src) => {
          const row: Row = {};
          for (const [field, col] of Object.entries(cols)) {
            const ref = refs[field];
            const v = src[field];
            if (field === "id") row.id = ids[k].get(v as number);
            else if (!ref) {
              const value = columnValue(k, col, v);
              if (value !== SKIP) row[field] = value;
            } else if (ref === "owner") row[field] = ownerId;
            else if (ref === "person")
              row[field] = v === backupOwner ? ownerId : null;
            else if (ref === "clear") row[field] = null;
            else if (ref === "photo")
              row[field] = typeof v === "string" && kept.has(v) ? v : null;
            else if (ref === "photos")
              row[field] = Array.isArray(v) ? v.filter((x) => kept.has(x)) : [];
            else if (v === null || v === undefined) {
              if (!ref.optional)
                throw new RestoreError(
                  `The backup's ${k} list has a row without its ${ref.to} link.`,
                );
              row[field] = null;
            } else {
              const to = ids[ref.to].get(v as number);
              if (to === undefined)
                throw new RestoreError(
                  `The backup's ${k} list points at a missing ${ref.to} row.`,
                );
              row[field] = to;
            }
          }
          if (k === "charges") {
            const f = lateFees.get(src.id as number) ?? 0;
            const o = others.get(src.id as number) ?? 0;
            row.amount = (row.amount as number) - f - o;
            row.fees = ((row.fees as number | undefined) ?? 0) - f;
            row.other = ((row.other as number | undefined) ?? 0) - o;
            if ((row.amount as number) < 0 || (row.fees as number) < 0)
              throw new RestoreError("The backup's late fees don't add up.");
          }
          return row;
        });
        counts[k] = out.length;
        if (k === "automations")
          await db.delete(automations).where(eq(automations.ownerId, ownerId));
        for (const part of chunks(out))
          await db.insert(table).values(part as never);
      }
      await restoreOwnerSettings(ownerId, backupOwnerSettings);
    });
  } catch (e) {
    if (e instanceof RestoreError) throw e;
    console.error("restore failed", e);
    const msg =
      String((e as Error)?.message ?? e) +
      String((e as { cause?: unknown })?.cause ?? "");
    if (msg.includes("pos:payment"))
      throw new RestoreError(
        "The backup's payments don't add up, so nothing was restored.",
      );
    if (msg.includes("pos:credit") || msg.includes("pos:discount"))
      throw new RestoreError(
        "The backup's balances don't add up, so nothing was restored.",
      );
    if (/duplicate key|unique constraint/i.test(msg))
      throw new RestoreError(
        "Something changed in the account while restoring. Nothing was restored; try again.",
      );
    throw new RestoreError(
      "This backup couldn't be restored. Nothing was changed.",
    );
  }
  return counts;
}

/** The owner's own settings come back too, without overwriting a UPI ID or PAN entered since. */
async function restoreOwnerSettings(ownerId: string, owner: Row) {
  const rate = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000
      ? v
      : null;
  const [me] = await db.select().from(profiles).where(eq(profiles.id, ownerId));
  const set: Partial<typeof profiles.$inferInsert> = {};
  // Checked like a UPI ID typed in Settings: one that isn't valid is left out rather than put into payment links.
  const upi = normalizeUpiId(owner.upiId);
  if (me && !me.upiId && upi.ok && upi.value) set.upiId = upi.value;
  if (
    me &&
    !me.pan &&
    typeof owner.pan === "string" &&
    /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(owner.pan)
  )
    set.pan = owner.pan;
  if (rate(owner.electricityRate) !== null)
    set.electricityRate = rate(owner.electricityRate)!;
  if (rate(owner.waterRate) !== null) set.waterRate = rate(owner.waterRate)!;
  if (Object.keys(set).length)
    await db.update(profiles).set(set).where(eq(profiles.id, ownerId));
}
