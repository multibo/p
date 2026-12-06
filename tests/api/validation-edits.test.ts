/**
 * Create and edit follow the same rules. A name or label that is only spaces or
 * invisible characters is refused when editing just as when creating; a blank usual
 * rent or deposit is 0 either way; amounts, due days, phones, emails and end dates are read by the same strict rules
 * (shared/validate.ts) on both paths.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type TestApp } from "../helpers/app.ts";
import { setupWorkspace } from "../helpers/workspace.ts";
import { todayIST } from "../../worker/server/core/util.ts";
import {
  EMAIL_INVALID_OPTIONAL,
  END_TOO_LATE,
  PHONE_INVALID,
  PHONE_ONE,
  plusYears,
} from "../../shared/validate.ts";

let app: TestApp;
let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let n = 0;

before(async () => {
  app = await startApp();
  ws = await setupWorkspace(app);
});
after(async () => {
  await app?.close();
});

async function row<T = Record<string, unknown>>(query: string, ...params: unknown[]) {
  const [r] = await app.sql<T>(query, ...params);
  assert.ok(r, "no row");
  return r;
}

/* ---------- properties ---------- */

test("a property name that is only spaces or invisible characters is refused on edit as on create", async () => {
  for (const name of ["", "   ", "​​", " \n\t "]) {
    const create = await ws.owner.post("/api/properties", { name });
    assert.equal(create.status, 400, `create ${JSON.stringify(name)}`);
    const edit = await ws.owner.patch(`/api/properties/${ws.propertyId}`, { name });
    assert.equal(edit.status, 400, `edit ${JSON.stringify(name)}`);
    assert.equal(edit.body.error, "Give the property a name.");
  }
  const p = await row<{ name: string }>("select name from properties where id = ?", ws.propertyId);
  assert.equal(p.name, "Lakshmi Nilaya");
});

test("property names are stored as one clean line on edit as on create; leaving the name out keeps it", async () => {
  const created = await ws.owner.post("/api/properties", { name: "  Ganga \n Residency\u0000 " });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.name, "Ganga Residency");
  const id = created.body.id as number;
  const renamed = await ws.owner.patch(`/api/properties/${id}`, { name: " Ganga\t\tResidency  East​ " });
  assert.equal(renamed.status, 200);
  assert.equal((await ws.owner.patch(`/api/properties/${id}`, { address: " 12 MG Road\u0000 " })).status, 200);
  const p = await row<{ name: string; address: string }>(
    "select name, address from properties where id = ?",
    id,
  );
  assert.equal(p.name, "Ganga Residency East");
  assert.equal(p.address, "12 MG Road");
});

/* ---------- units ---------- */

test("a unit's usual rent follows the same rules on edit as on create", async () => {
  const blank = await ws.owner.post("/api/units", {
    propertyId: ws.propertyId,
    label: "E-1",
    baseRent: "",
  });
  assert.equal(blank.status, 200, JSON.stringify(blank.body));
  assert.equal(blank.body.baseRent, 0, "blank usual rent is 0 when creating");
  const id = blank.body.id as number;
  const rentOf = async () =>
    (await row<{ base_rent: number }>("select base_rent from units where id = ?", id)).base_rent;

  assert.equal((await ws.owner.patch(`/api/units/${id}`, { baseRent: "12,000" })).status, 200);
  assert.equal(await rentOf(), 12000);
  assert.equal((await ws.owner.patch(`/api/units/${id}`, { baseRent: "" })).status, 200);
  assert.equal(await rentOf(), 0, "blank usual rent is 0 when editing too");

  const typed = await ws.owner.post("/api/units", {
    propertyId: ws.propertyId,
    label: "E-2",
    baseRent: "12,000",
  });
  assert.equal(typed.status, 200);
  assert.equal(typed.body.baseRent, 12000);

  for (const baseRent of ["1e4", "0x2710", "10.000", "12000.50", "5000 6000", "-500", "abc"]) {
    const create = await ws.owner.post("/api/units", {
      propertyId: ws.propertyId,
      label: `X-${++n}`,
      baseRent,
    });
    assert.equal(create.status, 400, `create ${baseRent}`);
    assert.equal(create.body.error, "Enter a valid usual rent.");
    const edit = await ws.owner.patch(`/api/units/${id}`, { baseRent });
    assert.equal(edit.status, 400, `edit ${baseRent}`);
    assert.equal(edit.body.error, "Enter a valid usual rent.");
  }
  assert.equal(await rentOf(), 0);
});

test("a blank unit label is refused on edit as on create", async () => {
  const id = ws.unitIds[1];
  for (const label of ["", "  ", "-", " – ", "​"]) {
    const create = await ws.owner.post("/api/units", {
      propertyId: ws.propertyId,
      label,
      baseRent: 10000,
    });
    assert.equal(create.status, 400, `create ${JSON.stringify(label)}`);
    assert.equal(create.body.error, "Give the unit a name, like A-101.");
    const edit = await ws.owner.patch(`/api/units/${id}`, { label });
    assert.equal(edit.status, 400, `edit ${JSON.stringify(label)}`);
    assert.equal(edit.body.error, "Give the unit a name, like A-101.");
  }
  const u = await row<{ label: string }>("select label from units where id = ?", id);
  assert.equal(u.label, "F-1");
});

/* ---------- tenants ---------- */

test("a tenant's name, phone and email follow the same rules on edit as on create", async () => {
  const url = `/api/tenants/${ws.tenantId}`;
  const tenant = () =>
    row<{ full_name: string; phone: string; email: string }>(
      "select full_name, phone, email from tenants where id = ?",
      ws.tenantId,
    );
  for (const fullName of ["", "  ", "​"]) {
    const r = await ws.owner.patch(url, { fullName });
    assert.equal(r.status, 400, JSON.stringify(fullName));
    assert.equal(r.body.error, "Enter the tenant's name.");
  }

  const ok = await ws.owner.patch(url, { phone: "098765 43210", email: "  Ravi@Example.IN " });
  assert.equal(ok.status, 200);
  assert.deepEqual(await tenant(), {
    full_name: "Ravi",
    phone: "+919876543210",
    email: "ravi@example.in",
  });

  const refused: [Record<string, unknown>, string][] = [
    [{ phone: "12345" }, PHONE_INVALID],
    [{ phone: "98765 43210 / 91234 56789" }, PHONE_ONE],
    [{ email: "ravi@" }, EMAIL_INVALID_OPTIONAL],
  ];
  for (const [patch, error] of refused) {
    const edit = await ws.owner.patch(url, patch);
    assert.equal(edit.status, 400, JSON.stringify(patch));
    assert.equal(edit.body.error, error);
    // Adding a tenant refuses the same value with the same message.
    const create = await ws.owner.post("/api/tenants", {
      fullName: "Someone",
      unitId: ws.unitIds[1],
      rent: 10000,
      startDate: todayIST(),
      ...patch,
    });
    assert.equal(create.status, 400, JSON.stringify(patch));
    assert.equal(create.body.error, error);
  }
  assert.equal((await tenant()).phone, "+919876543210", "a refused edit changes nothing");

  assert.equal((await ws.owner.patch(url, { phone: "", email: "" })).status, 200);
  assert.deepEqual(await tenant(), { full_name: "Ravi", phone: "", email: "" });
});

/* ---------- tenancies ---------- */

test("adding a tenant: blank deposit is 0, a blank due day is the 5th, and bad numbers are refused", async () => {
  const base = { fullName: "Meera", unitId: ws.unitIds[1], startDate: todayIST() };
  for (const extra of [
    { rent: "10.000" },
    { rent: "1e4" },
    { rent: "" },
    { rent: 10000, deposit: "abc" },
    { rent: 10000, deposit: "10.000" },
    { rent: 10000, dueDay: "0x5" },
    { rent: 10000, dueDay: 29 },
  ]) {
    const r = await ws.owner.post("/api/tenants", { ...base, ...extra });
    assert.equal(r.status, 400, JSON.stringify(extra));
  }
  const ok = await ws.owner.post("/api/tenants", { ...base, rent: "12,000", deposit: "", dueDay: "" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const tn = await row<{ rent: number; deposit: number; due_day: number }>(
    "select rent, deposit, due_day from tenancies where tenant_id = ?",
    ok.body.id,
  );
  assert.deepEqual(tn, { rent: 12000, deposit: 0, due_day: 5 });
});

test("a tenancy's rent, deposit and due day follow the same rules on edit as on create", async () => {
  const url = `/api/tenancies/${ws.tenancyId}`;
  const tn = () =>
    row<{ rent: number; deposit: number; due_day: number }>(
      "select rent, deposit, due_day from tenancies where id = ?",
      ws.tenancyId,
    );
  assert.equal((await ws.owner.patch(url, { deposit: "25,000" })).status, 200);
  assert.equal((await tn()).deposit, 25000);
  assert.equal((await ws.owner.patch(url, { deposit: "" })).status, 200);
  assert.equal((await tn()).deposit, 0, "blank deposit is 0, as when the tenant was added");
  assert.equal((await ws.owner.patch(url, { rent: "12,500" })).status, 200);
  assert.equal((await tn()).rent, 12500);

  for (const rent of ["", "0", "10.000", "1e4", "12500.50", "5000 6000"]) {
    const r = await ws.owner.patch(url, { rent });
    assert.equal(r.status, 400, JSON.stringify(rent));
    assert.equal(r.body.error, "Enter a valid monthly rent.");
  }
  for (const deposit of ["abc", "1e5", "10.000", "-1"]) {
    const r = await ws.owner.patch(url, { deposit });
    assert.equal(r.status, 400, JSON.stringify(deposit));
    assert.equal(r.body.error, "Enter a valid deposit.");
  }
  for (const dueDay of [0, 29, "1e1", "0x5", 5.5]) {
    const r = await ws.owner.patch(url, { dueDay });
    assert.equal(r.status, 400, JSON.stringify(dueDay));
    assert.equal(r.body.error, "The due day must be between 1 and 28.");
  }
  assert.equal((await ws.owner.patch(url, { dueDay: "" })).status, 200);
  assert.equal((await tn()).due_day, 5, "a blank due day keeps the current one");
  assert.equal((await ws.owner.patch(url, { dueDay: "12" })).status, 200);
  assert.deepEqual(await tn(), { rent: 12500, deposit: 0, due_day: 12 });
});

test("a tenancy's end date is checked on edit as on create", async () => {
  const url = `/api/tenancies/${ws.tenancyId}`;
  const { start_date: start } = await row<{ start_date: string }>(
    "select start_date from tenancies where id = ?",
    ws.tenancyId,
  );
  const endOf = async () =>
    (await row<{ end_date: string | null }>("select end_date from tenancies where id = ?", ws.tenancyId))
      .end_date;
  for (const endDate of ["2026-02-30", "05/11/2026", "soon", 0, false]) {
    const r = await ws.owner.patch(url, { endDate });
    assert.equal(r.status, 400, JSON.stringify(endDate));
    assert.equal(r.body.error, "Enter a valid end date.");
  }
  const early = await ws.owner.patch(url, { endDate: plusYears(start, -1) });
  assert.equal(early.status, 400);
  assert.equal(early.body.error, "The end date must be after the start date.");
  const late = await ws.owner.patch(url, { endDate: plusYears(start, 11) });
  assert.equal(late.status, 400);
  assert.equal(late.body.error, END_TOO_LATE);
  assert.equal(await endOf(), null, "refused edits change nothing");

  assert.equal((await ws.owner.patch(url, { endDate: plusYears(start, 1) })).status, 200);
  assert.equal(await endOf(), plusYears(start, 1));
  assert.equal((await ws.owner.patch(url, { endDate: "" })).status, 200);
  assert.equal(await endOf(), null, "a blank end date clears it");
});
