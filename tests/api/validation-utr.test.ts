/**
 * UTRs and duplicate payments. Every path that stores a UTR normalises it the same way,
 * and a UTR already used in the workspace is caught (owner entry: confirm first; tenant claim: flagged for the owner).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";
import { chargeFor, setupWorkspace } from "../helpers/workspace.ts";
import { addMonths, todayIST } from "../../worker/server/core/util.ts";
import { proofWarnings } from "../../worker/server/domain/proofs.ts";

let app: TestApp;
let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: Client;
let tenancy2 = 0;

before(async () => {
  app = await startApp();
  ws = await setupWorkspace(app);
  owner = ws.owner;
  const t = await owner.post("/api/tenants", {
    fullName: "Kiran",
    unitId: ws.unitIds[1],
    rent: 10000,
    dueDay: 5,
    startDate: `${addMonths(ws.cur, -2)}-01`,
  });
  assert.equal(t.status, 200);
  tenancy2 = (await owner.get(`/api/tenants/${t.body.id}`)).body.tenancies[0]
    .id;
});
after(async () => {
  await app?.close();
});

const pay = (chargeId: number, utr: string, extra: object = {}) =>
  owner.post(`/api/charges/${chargeId}/payments`, {
    amount: 1000,
    method: "upi",
    utr,
    ...extra,
  });
const utrOf = async (paymentId: number) =>
  (await app.sql<{ utr: string }>("select utr from payments where id = ?", paymentId))[0]
    .utr;

test("UTRs that can't be a real reference are refused", async () => {
  const c = await chargeFor(owner, ws.tenancyId, addMonths(ws.cur, -2));
  for (const utr of ["abc", "💸💸💸💸💸💸💸", "1234\u00005678", "A".repeat(41), "12345"]) {
    const r = await pay(c.id, utr);
    assert.equal(r.status, 400, JSON.stringify(utr));
  }
});

test("the owner path stores the UTR without spaces or hyphens, in capitals", async () => {
  const c = await chargeFor(owner, ws.tenancyId, addMonths(ws.cur, -2));
  const r = await pay(c.id, "upi-4329 1887 7120 ab");
  assert.equal(r.status, 200);
  assert.equal(await utrOf(r.body.paymentId), "UPI432918877120AB");
});

test("the same UTR on another tenant needs confirming (409 duplicate_utr with the earlier date)", async () => {
  const a = await chargeFor(owner, ws.tenancyId, addMonths(ws.cur, -1));
  const first = await pay(a.id, "511122223333");
  assert.equal(first.status, 200);
  const b = await chargeFor(owner, tenancy2, addMonths(ws.cur, -1));
  const again = await pay(b.id, "5111 2222 3333");
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "duplicate_utr");
  assert.equal(again.body.paidOn, todayIST());
  // Typed again on the same charge, with spaces: still the same UTR.
  assert.equal((await pay(a.id, "5111-2222-3333")).body.code, "duplicate_utr");
  // The multi-month path checks too.
  const multi = await owner.post(`/api/tenancies/${tenancy2}/payments`, {
    amount: 1000,
    method: "upi",
    utr: "511122223333",
    clientKey: "dup-utr-multi-1",
  });
  assert.equal(multi.status, 409);
  assert.equal(multi.body.code, "duplicate_utr");
  const ok = await pay(b.id, "511122223333", { confirmDuplicate: true });
  assert.equal(ok.status, 200);
});

test("void and rejected payments don't count as an earlier use", async () => {
  const c = await chargeFor(owner, tenancy2, addMonths(ws.cur, -2));
  const first = await pay(c.id, "622233334444");
  assert.equal(first.status, 200);
  assert.equal(
    (await owner.post(`/api/payments/${first.body.paymentId}/void`, { reason: "typo" }))
      .status,
    200,
  );
  assert.equal((await pay(c.id, "622233334444")).status, 200);
});

test("a tenant's claim with a used UTR is accepted, and the owner's Confirm card is told", async () => {
  const c = await chargeFor(owner, ws.tenancyId, ws.cur);
  const used = await pay(c.id, "733344445555");
  assert.equal(used.status, 200);
  const claim = await ws.tenant.post(`/api/charges/${c.id}/payments`, {
    utr: "7333 4444 5555",
  });
  assert.equal(claim.status, 200);
  assert.equal(await utrOf(claim.body.paymentId), "733344445555");
  const row = await chargeFor(owner, ws.tenancyId, ws.cur);
  const pending = (
    row as unknown as {
      payments: { id: number; duplicateUtrOn?: string | null }[];
    }
  ).payments.find((p) => p.id === claim.body.paymentId);
  assert.equal(pending?.duplicateUtrOn, todayIST());
});

test("the screenshot scan's duplicate check matches an owner-typed UTR with spaces", async () => {
  // Written the way the owner path stored UTRs before they were normalised.
  const c = await chargeFor(owner, tenancy2, ws.cur);
  await app.run(
    "insert into payments (charge_id, amount, method, utr, status, paid_on, created_at) values (?, 500, 'upi', '4329 1887 7120', 'confirmed', ?, now())",
    c.id,
    todayIST(),
  );
  const w = await proofWarnings(
    "owner-1",
    {
      utr: "432918877120",
      amount: 500,
      paidOn: todayIST(),
    } as Parameters<typeof proofWarnings>[1],
    null,
    null,
  );
  assert.ok(
    w.some((x) => x.startsWith("This UTR was already used")),
    JSON.stringify(w),
  );
});
