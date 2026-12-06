import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  charges,
  db,
  payments,
  properties,
  tenancies,
  units,
} from "../../db/index.ts";
import { UTR_SQL_KEY } from "../../../shared/validate.ts";

/*
 * UTRs already used in a workspace. A UTR is compared the way `normalizeUtr` (shared/validate.ts) stores it, and
 * rows written with spaces or lower case (a restored backup, a manual edit) match too (`UTR_SQL_KEY`). Only payments that count are an earlier use:
 * pending and confirmed, not void or rejected. The months of one multi-month payment share a UTR, so a batch never
 * counts against itself.
 */

const utrKey = sql.raw(UTR_SQL_KEY(`"payments"."utr"`));

function usesOf(ownerId: string, keys: string[]) {
  return db
    .select({
      id: payments.id,
      key: sql<string>`${utrKey}`,
      batchId: payments.batchId,
      paidOn: payments.paidOn,
    })
    .from(payments)
    .innerJoin(charges, eq(payments.chargeId, charges.id))
    .innerJoin(tenancies, eq(charges.tenancyId, tenancies.id))
    .innerJoin(units, eq(tenancies.unitId, units.id))
    .innerJoin(properties, eq(units.propertyId, properties.id))
    .where(
      and(
        eq(properties.ownerId, ownerId),
        inArray(payments.status, ["pending", "confirmed"]),
        sql`${payments.utr} <> ''`,
        inArray(utrKey, keys),
      ),
    )
    .orderBy(asc(payments.createdAt), asc(payments.id));
}

/** The first payment in the workspace that already used `utr` (normalised), or null. */
export async function earlierUtrUse(
  ownerId: string,
  utr: string,
): Promise<{ id: number; paidOn: string } | null> {
  if (!utr) return null;
  const [first] = await usesOf(ownerId, [utr]).limit(1);
  return first ? { id: first.id, paidOn: first.paidOn } : null;
}

/**
 * For each payment given, the date of another payment in the workspace with the same UTR (the earliest one), so the
 * owner's Confirm card can say "this UTR was already used on …". Payments without a UTR, or whose UTR is only used
 * by their own multi-month payment, are left out.
 */
export async function duplicateUtrDates(
  ownerId: string,
  rows: { id: number; utr: string; batchId: number | null }[],
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const keyOf = (u: string) => u.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const wanted = rows.filter((r) => keyOf(r.utr));
  if (!wanted.length) return out;
  const uses = await usesOf(ownerId, [...new Set(wanted.map((r) => keyOf(r.utr)))]);
  for (const r of wanted) {
    const k = keyOf(r.utr);
    const other = uses.find(
      (u) =>
        u.key === k &&
        u.id !== r.id &&
        (r.batchId === null || u.batchId !== r.batchId),
    );
    if (other) out.set(r.id, other.paidOn);
  }
  return out;
}
