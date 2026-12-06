/**
 * Tenancy start and end dates (POST /api/tenants, ensureCharges).
 * Absurd dates are refused by the server; plausible old start dates still bill at most the last 24 months.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type TestApp } from "../helpers/app.ts";
import { setupWorkspace } from "../helpers/workspace.ts";
import { addMonths, monthOf, todayIST } from "../../worker/server/core/util.ts";

let app: TestApp;
let ws: Awaited<ReturnType<typeof setupWorkspace>>;
const today = todayIST();
const cur = monthOf(today);
let n = 0;

before(async () => {
  app = await startApp();
  ws = await setupWorkspace(app);
});
after(async () => {
  await app?.close();
});

/** A fresh vacant unit for each try, so one accepted tenancy doesn't block the next. */
async function vacantUnit() {
  const u = await ws.owner.post("/api/units", {
    propertyId: ws.propertyId,
    label: `D-${++n}`,
    baseRent: 10000,
  });
  assert.equal(u.status, 200);
  return u.body.id as number;
}
const addTenant = async (startDate: string, endDate?: string) =>
  ws.owner.post("/api/tenants", {
    fullName: `Date Tenant ${++n}`,
    unitId: await vacantUnit(),
    rent: 10000,
    dueDay: 5,
    startDate,
    ...(endDate !== undefined ? { endDate } : {}),
    confirmDuplicate: true,
  });

test("start dates before 2000 are refused (typos like 1950 or 0026)", async () => {
  for (const d of ["1950-01-01", "0026-12-01", "1999-12-31"]) {
    const r = await addTenant(d);
    assert.equal(r.status, 400, d);
    assert.match(r.body.error, /2000/, d);
  }
});

test("a start date more than 18 months ahead is refused instead of blocking the unit", async () => {
  const r = await addTenant("2205-01-01");
  assert.equal(r.status, 400);
  assert.match(r.body.error, /18 months/);
  const r2 = await addTenant(`${addMonths(cur, 19)}-01`);
  assert.equal(r2.status, 400);
  // A move-in a few months out is normal.
  assert.equal((await addTenant(`${addMonths(cur, 3)}-01`)).status, 200);
});

test("an end date more than 10 years after the start is refused", async () => {
  const start = `${cur}-01`;
  const r = await addTenant(start, "3000-01-01");
  assert.equal(r.status, 400);
  assert.match(r.body.error, /10 years/);
  assert.equal((await addTenant(start, `${Number(start.slice(0, 4)) + 10}${start.slice(4)}`)).status, 200);
});

test("a plausible old start date is accepted and bills at most the last 24 months", async () => {
  for (const d of ["2025-01-01", "2020-06-01"]) {
    const r = await addTenant(d);
    assert.equal(r.status, 200, d);
    const [{ n: count }] = await app.sql<{ n: number }>(
      "select count(*)::int as n from charges c join tenancies t on t.id = c.tenancy_id where t.tenant_id = ?",
      r.body.id,
    );
    assert.ok(count <= 24, `${d}: ${count} charges`);
  }
});
