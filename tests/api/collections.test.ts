/**
 * Rent collection follow-ups, daily round, and bulk actions: tests follow-up logging/deletion, role & workspace
 * boundaries, dashboard round summary, bulk cash settlement, and bulk late-fee waivers against Postgres triggers.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { addDays, addMonths, todayIST } from "../../worker/server/core/util.ts";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";
import { chargeFor, setupWorkspace } from "../helpers/workspace.ts";

let app: TestApp;
let owner: Client;
let tenant: Client;
let otherOwner: Client;
let tenancyId = 0;
let tenantId = 0;
let cur = "";

before(async () => {
  app = await startApp();
  const ws = await setupWorkspace(app, "col");
  ({ owner, tenant, tenancyId, tenantId, cur } = ws);
  otherOwner = app.signIn({
    id: "owner-other-col",
    email: "other-col@example.in",
    name: "Meena",
  });
  assert.equal(
    (await otherOwner.post("/api/onboard", { fullName: "Meena" })).status,
    200,
  );
});

after(async () => {
  await app?.close();
});

test("follow-ups can be logged, read on charge/ledger/round, and deleted; roles and owners are isolated", async () => {
  const prevMonth = addMonths(cur, -1);
  const cPrev = await chargeFor(owner, tenancyId, prevMonth);
  const cCur = await chargeFor(owner, tenancyId, cur);
  const today = todayIST();
  const inThreeDays = addDays(today, 3);

  // Tenants and other owners are blocked.
  assert.equal((await tenant.get("/api/collections/round")).status, 403);
  assert.equal(
    (await tenant.post(`/api/charges/${cPrev.id}/followups`, { kind: "call" }))
      .status,
    403,
  );
  assert.equal(
    (await otherOwner.get(`/api/charges/${cPrev.id}/followups`)).status,
    404,
  );
  assert.equal(
    (
      await otherOwner.post(`/api/charges/${cPrev.id}/followups`, {
        kind: "call",
        note: "nope",
      })
    ).status,
    404,
  );

  // Validation guards.
  assert.equal(
    (
      await owner.post(`/api/charges/${cPrev.id}/followups`, {
        kind: "promise",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await owner.post(`/api/charges/${cPrev.id}/followups`, {
        kind: "promise",
        promiseOn: addDays(today, -1),
      })
    ).status,
    400,
  );
  assert.equal(
    (await owner.post(`/api/charges/${cPrev.id}/followups`, { kind: "snooze" }))
      .status,
    400,
  );
  assert.equal(
    (
      await owner.post(`/api/charges/${cPrev.id}/followups`, {
        kind: "note",
        note: "   ",
      })
    ).status,
    400,
  );

  // Log a promise for 3 days from now -> moves the charge out of queue into `later` (`onHold`).
  const pRes = await owner.post(`/api/charges/${cPrev.id}/followups`, {
    kind: "promise",
    promiseOn: inThreeDays,
    promiseAmount: cPrev.balance,
    note: "Will UPI on Friday",
  });
  assert.equal(pRes.status, 200);
  assert.ok(pRes.body.id);

  // Charge detail includes followUp for the owner, never for the tenant.
  const ownerCharge = await owner.get(`/api/charges/${cPrev.id}`);
  assert.equal(ownerCharge.status, 200);
  assert.equal(ownerCharge.body.charge.followUp.state, "promised");
  assert.equal(ownerCharge.body.charge.followUp.promiseOn, inThreeDays);

  const tenantCharge = await tenant.get(`/api/charges/${cPrev.id}`);
  assert.equal(tenantCharge.status, 200);
  assert.equal(tenantCharge.body.charge.followUp, undefined);

  // Ledger and round reflect the promise and dashboard shows round counts.
  const ledger = await owner.get("/api/ledger");
  const prevRow = ledger.body.rows.find(
    (r: { id: number }) => r.id === cPrev.id,
  );
  assert.equal(prevRow.followUp.state, "promised");

  const round = await owner.get("/api/collections/round");
  assert.equal(round.status, 200);
  assert.ok(round.body.later.some((r: { id: number }) => r.id === cPrev.id));
  assert.ok(!round.body.queue.some((r: { id: number }) => r.id === cPrev.id));

  const dash = await owner.get("/api/dashboard");
  assert.equal(dash.status, 200);
  assert.ok(dash.body.round.onHold >= 1);
  const dashOverdue = dash.body.overdue.find(
    (r: { id: number }) => r.id === cPrev.id,
  );
  assert.equal(dashOverdue?.followUp?.state, "promised");

  const tDetail = await owner.get(`/api/tenants/${tenantId}`);
  assert.equal(tDetail.status, 200);
  const tdRow = tDetail.body.ledger.find(
    (r: { id: number }) => r.id === cPrev.id,
  );
  assert.equal(tdRow?.followUp?.state, "promised");

  // Bulk reminder logs activity and updates remindedAt + done.reminded.
  const rem = await owner.post("/api/charges/bulk/reminded", {
    ids: [cCur.id],
  });
  assert.equal(rem.status, 200);
  assert.equal(rem.body.count, 1);

  const roundAfterRem = await owner.get("/api/collections/round");
  assert.ok(roundAfterRem.body.done.reminded >= 1);
  const curRow = (await owner.get(`/api/charges/${cCur.id}`)).body.charge;
  assert.ok(curRow.followUp?.remindedAt);
  assert.equal(curRow.followUp?.lastKind, "remind");

  // Delete the follow-up (other owner cannot delete it).
  assert.equal(
    (await otherOwner.del(`/api/followups/${pRes.body.id}`)).status,
    404,
  );
  assert.equal((await owner.del(`/api/followups/${pRes.body.id}`)).status, 200);

  const hist = await owner.get(`/api/charges/${cPrev.id}/followups`);
  assert.equal(hist.status, 200);
  assert.equal(hist.body.notes.length, 0);
});

test("bulk follow-ups and bulk cash settlement update charges, skip pending/paid, and enforce rules", async () => {
  const m2 = addMonths(cur, -2);
  const m1 = addMonths(cur, -1);
  const c2 = await chargeFor(owner, tenancyId, m2);
  const c1 = await chargeFor(owner, tenancyId, m1);
  const cCur = await chargeFor(owner, tenancyId, cur);
  const today = todayIST();

  // Bulk snooze across two charges.
  const snoozeDate = addDays(today, 2);
  const bf = await owner.post("/api/charges/bulk/followups", {
    ids: [c2.id, c1.id],
    kind: "snooze",
    followUpOn: snoozeDate,
    note: "Travelling",
  });
  assert.equal(bf.status, 200);
  assert.equal(bf.body.count, 2);

  // Cross-workspace guard on bulk routes.
  assert.equal(
    (await otherOwner.post("/api/charges/bulk/paid", { ids: [c2.id] })).status,
    404,
  );
  assert.equal(
    (
      await owner.post("/api/charges/bulk/paid", {
        ids: [c2.id],
        paidOn: addDays(today, 1),
      })
    ).status,
    400,
  );

  // Tenant submits a pending payment on `cCur` so bulk/paid must skip it while settling c2 and c1.
  const pend = await tenant.post(`/api/charges/${cCur.id}/payments`, {
    amount: cCur.balance,
    method: "upi",
    utr: "412345678901",
  });
  assert.equal(pend.status, 200);

  const paid = await owner.post("/api/charges/bulk/paid", {
    ids: [c2.id, c1.id, cCur.id],
    paidOn: today,
    note: "Cash collected together",
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.count, 2);
  assert.equal(paid.body.skipped, 1);
  assert.equal(paid.body.total, c2.balance + c1.balance);
  assert.equal(paid.body.paymentIds.length, 2);

  // All selected already paid or pending -> 409.
  assert.equal(
    (await owner.post("/api/charges/bulk/paid", { ids: [c2.id, cCur.id] }))
      .status,
    409,
  );

  // Confirm the pending payment so cCur is settled too, and verify today's round summary counts the collected cash.
  assert.equal(
    (await owner.post(`/api/payments/${pend.body.paymentId}/confirm`)).status,
    200,
  );
  const cCurAfter = await chargeFor(owner, tenancyId, cur);
  assert.equal(cCurAfter.balance, 0);
  const round = await owner.get("/api/collections/round");
  assert.equal(round.status, 200);
  assert.ok(round.body.done.collected >= c2.balance + c1.balance);
  assert.ok(round.body.done.payments >= 2);
});

test("bulk waive-fees waives unwaived late fees across charges and skips fees already covered by payments", async () => {
  const ws2 = await setupWorkspace(app, "fee");
  const c1 = await chargeFor(ws2.owner, ws2.tenancyId, addMonths(ws2.cur, -1));
  const c2 = await chargeFor(ws2.owner, ws2.tenancyId, ws2.cur);
  const today = todayIST();

  // Attach two unwaived late fees directly (same way the daily fee automation writes them).
  await app.sql(
    "insert into charge_adjustments (owner_id, charge_id, kind, period, amount, created_at) values (?, ?, 'late_fee', 'once', 250, ?)",
    "owner-fee",
    c1.id,
    today,
  );
  await app.sql(
    "insert into charge_adjustments (owner_id, charge_id, kind, period, amount, created_at) values (?, ?, 'late_fee', 'once', 300, ?)",
    "owner-fee",
    c2.id,
    today,
  );

  // Require a reason, and protect foreign charges.
  assert.equal(
    (
      await ws2.owner.post("/api/charges/bulk/waive-fees", {
        ids: [c1.id],
        reason: " ",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await otherOwner.post("/api/charges/bulk/waive-fees", {
        ids: [c1.id],
        reason: "x",
      })
    ).status,
    404,
  );

  // Pay c1 in full (including its ₹250 fee) so its fee cannot be waived without voiding the payment.
  const c1Live = await chargeFor(
    ws2.owner,
    ws2.tenancyId,
    addMonths(ws2.cur, -1),
  );
  assert.equal(c1Live.balance, 10250);
  assert.equal(
    (
      await ws2.owner.post(`/api/charges/${c1.id}/payments`, {
        amount: c1Live.balance,
        method: "cash",
      })
    ).status,
    200,
  );

  const res = await ws2.owner.post("/api/charges/bulk/waive-fees", {
    ids: [c1.id, c2.id],
    reason: "Festival waiver",
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.waived, 1);
  assert.equal(res.body.skippedPaid, 1);
  assert.equal(res.body.amount, 300);
  assert.equal(res.body.charges, 1);

  const c2After = await chargeFor(ws2.owner, ws2.tenancyId, ws2.cur);
  assert.equal(c2After.balance, 10000);
});
