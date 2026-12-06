/**
 * Restore from backup (POST /api/restore, worker/server/domain/restore.ts): a backup of a busy workspace (the demo
 * data, plus a late fee and a waived fee) comes back in a new, empty account with every rent total, payment and
 * receipt intact, under new ids; a workspace that already has data is refused; and a damaged or tampered file
 * changes nothing.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";

let app: TestApp;
let source: Client;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let backup: any;

before(async () => {
  app = await startApp();
  source = app.signIn({
    id: "owner-src",
    email: "src@example.in",
    name: "Asha",
  });
  assert.equal(
    (
      await source.post("/api/onboard", {
        fullName: "Asha",
        seed: true,
        upiId: "asha@upi",
      })
    ).status,
    200,
  );
  // One unwaived and one waived late fee, written the way the daily cycle writes them (the trigger adds the fee).
  const [c1, c2] = await app.sql<{ id: number }>(
    "select c.id from charges c join tenancies t on t.id = c.tenancy_id join units u on u.id = t.unit_id join properties p on p.id = u.property_id where p.owner_id = 'owner-src' order by c.id limit 2",
  );
  const now = new Date();
  await app.run(
    "insert into charge_adjustments (owner_id, charge_id, kind, period, amount, created_at) values ('owner-src', ?, 'late_fee', 'once', 250, ?)",
    c1.id,
    now,
  );
  await app.run(
    "insert into charge_adjustments (owner_id, charge_id, kind, period, amount, created_at) values ('owner-src', ?, 'late_fee', 'once', 100, ?)",
    c2.id,
    now,
  );
  await app.run(
    "update charge_adjustments set waived_at = ?, waive_reason = 'first time' where charge_id = ?",
    now,
    c2.id,
  );
  const r = await source.get("/api/backup.json");
  assert.equal(r.status, 200);
  backup = r.body;
  assert.ok(
    backup.payments.length > 0 &&
      backup.chargeAdjustments.length === 2 &&
      backup.meterReadings.length > 0,
  );
});

after(async () => {
  await app?.close();
});

async function freshOwner(id: string, extra: Record<string, unknown> = {}) {
  const owner = app.signIn({ id, email: `${id}@example.in`, name: "Meera" });
  assert.equal(
    (await owner.post("/api/onboard", { fullName: "Meera", ...extra })).status,
    200,
  );
  return owner;
}

/** A private copy of the shared backup, so one test's edits never leak into another's. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const copyOfBackup = (): any => structuredClone(backup);

/** The ledger, keyed by what a person sees (property, unit, month), without ids. */
async function ledgerView(owner: Client) {
  const r = await owner.get("/api/ledger");
  assert.equal(r.status, 200);
  type LedgerRow = Record<
    "month" | "status" | "unitLabel" | "tenantName",
    string
  > &
    Record<"amount" | "extra" | "fees" | "paid" | "balance", number> & {
      payments: unknown[];
    };
  return (r.body.rows as LedgerRow[])
    .map(
      (x) =>
        `${x.unitLabel} ${x.tenantName} ${x.month} amount=${x.amount} extra=${x.extra} fees=${x.fees} ` +
        `paid=${x.paid} balance=${x.balance} payments=${x.payments.length} ${x.status}`,
    )
    .sort();
}

test("a backup comes back whole in a new, empty account", async () => {
  const owner = await freshOwner("owner-new");
  const status = await owner.get("/api/backup/status");
  assert.equal(status.body.canRestore, true);
  assert.equal(status.body.lastBackupAt, null);

  const r = await owner.post("/api/restore", backup);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.restored.payments, backup.payments.length);
  assert.equal(r.body.restored.charges, backup.charges.length);

  assert.deepEqual(await ledgerView(owner), await ledgerView(source));

  const copy = (await owner.get("/api/backup.json")).body;
  for (const k of [
    "properties",
    "units",
    "tenants",
    "tenancies",
    "charges",
    "payments",
    "documents",
    "expenses",
  ])
    assert.equal(copy[k].length, backup[k].length, k);
  // Same money, new rows: no id is shared with the original workspace.
  const oldIds = new Set(backup.charges.map((c: { id: number }) => c.id));
  assert.ok(copy.charges.every((c: { id: number }) => !oldIds.has(c.id)));
  const sum = (
    rows: { amount: number; fees?: number }[],
    f: "amount" | "fees" = "amount",
  ) => rows.reduce((s, x) => s + (x[f] ?? 0), 0);
  assert.equal(sum(copy.charges), sum(backup.charges));
  assert.equal(sum(copy.charges, "fees"), sum(backup.charges, "fees"));
  // Tenants come back unlinked from their old accounts; the owner invites them again.
  assert.ok(
    copy.tenants.every((t: { userId: string | null }) => t.userId === null),
  );
  assert.equal(
    copy.owner.upiId,
    "asha@upi",
    "an empty UPI ID is filled in from the backup",
  );

  assert.equal((await owner.get("/api/backup/status")).body.canRestore, false);
  const again = await owner.post("/api/restore", backup);
  assert.equal(
    again.status,
    409,
    "a second restore would duplicate everything",
  );
});

test("a workspace that already has data is never restored into", async () => {
  const r = await source.post("/api/restore", backup);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /empty account/);
});

test("a damaged or tampered backup is refused and changes nothing", async () => {
  const owner = await freshOwner("owner-bad");
  const tries: [string, unknown][] = [
    ["not a backup", { hello: "world" }],
    ["newer version", { ...backup, version: 2 }],
    [
      "missing link",
      {
        ...backup,
        units: backup.units.map((u: object) => ({ ...u, propertyId: 999999 })),
      },
    ],
    [
      "bad value",
      {
        ...backup,
        charges: backup.charges.map((c: object) => ({ ...c, amount: "lots" })),
      },
    ],
    [
      "repeated id",
      { ...backup, properties: [backup.properties[0], backup.properties[0]] },
    ],
    [
      "overpaid month",
      {
        ...backup,
        charges: backup.charges.map((c: object) => ({
          ...c,
          amount: 1,
          fees: 0,
          extra: 0,
        })),
      },
    ],
  ];
  for (const [what, doc] of tries) {
    const r = await owner.post("/api/restore", doc);
    assert.equal(r.status, 400, what);
    assert.equal(typeof r.body.error, "string", what);
  }
  assert.equal(
    (await owner.get("/api/backup/status")).body.canRestore,
    true,
    "still empty after every refusal",
  );
  const [{ n }] = await app.sql<{ n: number }>(
    "select count(*) as n from properties where owner_id = 'owner-bad'",
  );
  assert.equal(n, 0);
});

test("only owners can restore", async () => {
  const staffInvite = await source.post("/api/invites", {
    role: "staff",
    name: "Raju",
  });
  const staff = app.signIn({
    id: "staff-r",
    email: "raju@example.in",
    name: "Raju",
  });
  assert.equal(
    (
      await staff.post(`/api/invites/${staffInvite.body.token}/claim`, {
        pin: staffInvite.body.pin,
      })
    ).status,
    200,
  );
  assert.equal((await staff.post("/api/restore", backup)).status, 403);
  assert.equal((await staff.get("/api/backup/status")).status, 403);
});

test("NUL characters in text are stripped and the rest of the backup restores", async () => {
  const owner = await freshOwner("owner-nul-text");
  const doc = copyOfBackup();
  const names = doc.properties.map((p: { name: string }) => p.name).sort();
  // A NUL inside a name and next to a date: Postgres text can't hold one, so it must not fail the whole restore.
  doc.properties[0].name = `${doc.properties[0].name.slice(0, 2)}\u0000${doc.properties[0].name.slice(2)}`;
  doc.payments[0].paidOn = `${doc.payments[0].paidOn}\u0000`;
  const r = await owner.post("/api/restore", doc);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.restored.payments, backup.payments.length);
  const copy = (await owner.get("/api/backup.json")).body;
  assert.deepEqual(
    copy.properties.map((p: { name: string }) => p.name).sort(),
    names,
  );
  assert.ok(!JSON.stringify(copy).includes("\\u0000"), "no NUL is stored");
  assert.deepEqual(
    copy.payments.map((p: { paidOn: string }) => p.paidOn).sort(),
    backup.payments.map((p: { paidOn: string }) => p.paidOn).sort(),
  );
});

test("a NUL inside a JSON value is refused and nothing is restored", async () => {
  const owner = await freshOwner("owner-nul-json");
  const doc = copyOfBackup();
  doc.charges[0].lines = [{ label: "Parking\u0000", amount: 0 }];
  const r = await owner.post("/api/restore", doc);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /charges\.lines/);
  assert.equal(
    (await owner.get("/api/backup/status")).body.canRestore,
    true,
    "still empty after the refusal",
  );
  const [{ n }] = await app.sql<{ n: number }>(
    "select count(*) as n from properties where owner_id = 'owner-nul-json'",
  );
  assert.equal(n, 0);
});

test("an invalid UPI ID in the backup is left out while everything else restores", async () => {
  const owner = await freshOwner("owner-bad-upi");
  const doc = copyOfBackup();
  doc.owner.upiId = "pay me on gpay";
  const r = await owner.post("/api/restore", doc);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.restored.payments, backup.payments.length);
  const copy = (await owner.get("/api/backup.json")).body;
  assert.ok(!copy.owner.upiId, "a bad UPI ID never reaches payment links");
  assert.equal(copy.properties.length, backup.properties.length);
});

test("a UPI ID from an older backup is cleaned up the way Settings would save it", async () => {
  const owner = await freshOwner("owner-old-upi");
  const doc = copyOfBackup();
  doc.owner.upiId = "  Asha@UPI ";
  assert.equal((await owner.post("/api/restore", doc)).status, 200);
  const copy = (await owner.get("/api/backup.json")).body;
  assert.equal(copy.owner.upiId, "asha@upi");
});

test("a UPI ID entered before the restore is never overwritten", async () => {
  const owner = await freshOwner("owner-has-upi", { upiId: "meera@okaxis" });
  const r = await owner.post("/api/restore", copyOfBackup());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const copy = (await owner.get("/api/backup.json")).body;
  assert.equal(copy.owner.upiId, "meera@okaxis");
});
