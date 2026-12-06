/**
 * Dates on payments, expenses, meter readings and recurring expenses are bounded, and
 * a date that was given but can't be read is a 400, never silently today.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";
import { chargeFor, setupWorkspace } from "../helpers/workspace.ts";
import { addDays, addMonths, todayIST } from "../../worker/server/core/util.ts";

let app: TestApp;
let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: Client;
const today = todayIST();
const tomorrow = addDays(today, 1);

before(async () => {
  app = await startApp();
  ws = await setupWorkspace(app);
  owner = ws.owner;
});
after(async () => {
  await app?.close();
});

/** The workspace tenancy starts on the 1st, two months back. */
const start = () => `${addMonths(ws.cur, -2)}-01`;

test("a payment can't be dated in 1900 or long before the tenancy started", async () => {
  const c = await chargeFor(owner, ws.tenancyId, addMonths(ws.cur, -2));
  const pay = (paidOn: string) =>
    owner.post(`/api/charges/${c.id}/payments`, {
      amount: 100,
      method: "cash",
      paidOn,
    });
  assert.equal((await pay("1900-01-01")).status, 400);
  const early = await pay(addDays(start(), -32));
  assert.equal(early.status, 400);
  assert.match(early.body.error, /tenancy started/);
  assert.equal((await pay("not a date")).status, 400);
  assert.equal((await pay(tomorrow)).status, 400);
  // An advance paid a few weeks before moving in is fine.
  assert.equal((await pay(addDays(start(), -31))).status, 200);
});

test("multi-month and bulk payments use the same date bounds", async () => {
  const multi = await owner.post(`/api/tenancies/${ws.tenancyId}/payments`, {
    amount: 100,
    method: "cash",
    paidOn: "1900-01-01",
    clientKey: "date-multi-1",
  });
  assert.equal(multi.status, 400);
  const c = await chargeFor(owner, ws.tenancyId, addMonths(ws.cur, -1));
  const bulk = await owner.post("/api/charges/bulk/paid", {
    ids: [c.id],
    paidOn: "1900-01-01",
  });
  assert.equal(bulk.status, 400);
});

test("expense dates: not in the future, not older than 5 years, and never silently today", async () => {
  const add = (date: unknown) =>
    owner.post("/api/expenses", {
      propertyId: ws.propertyId,
      amount: 500,
      category: "Repairs",
      date,
    });
  for (const d of ["1900-01-01", "2099-01-01", tomorrow, "yesterday", "2026-02-30"])
    assert.equal((await add(d)).status, 400, String(d));
  const old = `${Number(today.slice(0, 4)) - 5}${today.slice(4)}`;
  assert.equal((await add(addDays(old, -1))).status, 400);
  const ok = await add(addDays(today, -3));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.date, addDays(today, -3));
  const none = await add(undefined);
  assert.equal(none.status, 200);
  assert.equal(none.body.date, today);
});

test("meter readings can't be dated in the future, and a bad date is a 400", async () => {
  const read = (readOn: string, reading: number) =>
    owner.post("/api/meters", {
      unitId: ws.unitIds[0],
      kind: "electricity",
      reading,
      readOn,
    });
  assert.equal((await read(tomorrow, 100)).status, 400);
  assert.equal((await read("soon", 100)).status, 400);
  assert.equal((await read(today, 100)).status, 200);
});

test("a recurring expense's next date is at most 2 years ahead", async () => {
  const add = (nextDate: string) =>
    owner.post("/api/recurring", {
      propertyId: ws.propertyId,
      category: "Internet",
      amount: 800,
      frequency: "monthly",
      nextDate,
    });
  assert.equal((await add("2205-01-01")).status, 400);
  const twoYears = `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`;
  assert.equal((await add(addDays(twoYears, 1))).status, 400);
  assert.equal((await add(addDays(today, 10))).status, 200);
});
