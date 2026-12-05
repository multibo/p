/*
 * Smart insights on the server: the same cards owner Home works out on the phone (shared/smart/insights.ts), cached
 * per workspace in `insight_cache`, plus the daily cycle's push alerts ("due tomorrow", "late again").
 *
 *  - `workspaceInsights` serves `GET /api/insights`. A cached set is reused while the workspace's sync stamp hasn't
 *    moved and it is the same day (IST); otherwise the ledger is read again and the cache replaced.
 *  - `runInsightAlerts` runs once a day per workspace (worker/server/domain/daily.ts): it refreshes the cache and
 *    raises one inbox row per alert for the owner. The notification table's unique dedupe key makes a second run on
 *    the same day (a retried queue message) a no-op; `announce` pushes what is new.
 */
import { eq } from "drizzle-orm";
import { db, insightCache } from "../../db/index.ts";
import {
  buildInsights,
  insightAlerts,
  type Insight,
} from "../../../shared/smart/insights.ts";
import {
  loadLedger,
  loadWorkspace,
  type LedgerRow,
  type Workspace,
} from "./data.ts";
import { syncVersion } from "./proofs.ts";
import { announce } from "./notifications.ts";
import { monthOf, todayIST } from "../core/util.ts";

/** What a card needs of a charge (a WhatsApp heads-up, a link to the tenant), without payments or proof links. */
export interface SlimInsightRow {
  id: number;
  month: string;
  balance: number;
  dueDate: string;
  tenantId: number;
  tenantName: string;
  tenantPhone: string;
  unitLabel: string;
}
export type ServerInsight = Omit<Insight, "rows"> & { rows?: SlimInsightRow[] };

const slimRow = (r: LedgerRow): SlimInsightRow => ({
  id: r.id,
  month: r.month,
  balance: r.balance,
  dueDate: r.dueDate,
  tenantId: r.tenantId,
  tenantName: r.tenantName,
  tenantPhone: r.tenantPhone,
  unitLabel: r.unitLabel,
});

function slim(list: Insight<LedgerRow>[]): ServerInsight[] {
  return list.map(({ rows, ...rest }) =>
    rows ? { ...rest, rows: rows.map(slimRow) } : rest,
  );
}

/** How many cards are cached; Home shows the first three that the owner hasn't hidden. */
const LIMIT = 6;

export interface InsightSet {
  day: string;
  month: string;
  version: number;
  cached: boolean;
  insights: ServerInsight[];
}

async function compute(ownerId: string, ws?: Workspace) {
  const today = todayIST();
  const month = monthOf(today);
  const rows = await loadLedger(ws ?? (await loadWorkspace(ownerId)));
  return {
    today,
    month,
    rows,
    insights: slim(buildInsights(rows, month, today, LIMIT)),
  };
}

async function store(
  ownerId: string,
  day: string,
  version: number,
  data: ServerInsight[],
) {
  try {
    await db
      .insert(insightCache)
      .values({ ownerId, day, version, data, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: insightCache.ownerId,
        set: { day, version, data, updatedAt: new Date() },
      });
  } catch (e) {
    // A cache that can't be written only costs a recomputation next time.
    console.error("insight cache write failed", e);
  }
}

/** The workspace's insight cards, from the cache when nothing has changed since they were worked out today. */
export async function workspaceInsights(
  ownerId: string,
  opts: { fresh?: boolean } = {},
): Promise<InsightSet> {
  const day = todayIST();
  const version = await syncVersion(ownerId);
  if (!opts.fresh) {
    const [hit] = await db
      .select()
      .from(insightCache)
      .where(eq(insightCache.ownerId, ownerId));
    if (hit && hit.day === day && hit.version === version)
      return {
        day,
        month: monthOf(day),
        version,
        cached: true,
        insights: hit.data as ServerInsight[],
      };
  }
  const r = await compute(ownerId);
  await store(ownerId, day, version, r.insights);
  return { day, month: r.month, version, cached: false, insights: r.insights };
}

/**
 * The daily cycle's insight step: refreshes the cache and raises "due tomorrow" / "late again" alerts for the owner.
 * Returns how many alerts were raised (before de-duplication).
 */
export async function runInsightAlerts(ownerId: string): Promise<number> {
  const r = await compute(ownerId);
  await store(ownerId, r.today, await syncVersion(ownerId), r.insights);
  const alerts = insightAlerts(r.rows, r.month, r.today);
  if (!alerts.length) return 0;
  await announce(
    null,
    alerts.map((a) => ({
      ownerId,
      recipientId: ownerId,
      kind:
        a.kind === "dueTomorrow"
          ? ("insight_due" as const)
          : ("insight_late" as const),
      title: a.title,
      body: a.body,
      url: `/tenants/${a.row.tenantId}`,
      entity: "charge",
      entityId: a.row.id,
      dedupe: a.dedupe,
    })),
  );
  return alerts.length;
}
