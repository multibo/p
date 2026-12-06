/**
 * Duplicate properties, units and tenants.
 * A property name is unique per owner and a unit label per property, compared without case, spaces, hyphens/dashes
 * or zero-width characters, so "G-1", " g1 " and "G​-1" are the same unit (refused with a 409, never a 500, even
 * when two requests race). A new tenant whose phone or email matches someone who is renting now is a likely duplicate:
 * 409 `possible_duplicate` until the owner confirms with `confirmDuplicate: true`. Two people may share a name.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type TestApp } from "../helpers/app.ts";
import { setupWorkspace } from "../helpers/workspace.ts";
import { todayIST } from "../../worker/server/core/util.ts";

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

const count = async (query: string, ...params: unknown[]) =>
  (await app.sql<{ n: number }>(query, ...params))[0].n;
const unitsIn = (propertyId: number) =>
  count("select count(*)::int as n from units where property_id = ?", propertyId);

/** A fresh vacant unit in the workspace property, so one accepted tenancy doesn't block the next. */
async function vacantUnit() {
  const u = await ws.owner.post("/api/units", {
    propertyId: ws.propertyId,
    label: `V-${++n}`,
    baseRent: 10000,
  });
  assert.equal(u.status, 200);
  return u.body.id as number;
}
const addTenant = async (extra: Record<string, unknown>) =>
  ws.owner.post("/api/tenants", {
    fullName: `Dup Tenant ${++n}`,
    unitId: await vacantUnit(),
    rent: 10000,
    dueDay: 5,
    startDate: todayIST(),
    ...extra,
  });

/* ---------- properties ---------- */

test("a second property with the same name (any case, spacing or zero-width) is refused", async () => {
  const before = await count(
    "select count(*)::int as n from properties where owner_id = 'owner-1'",
  );
  for (const name of [
    "Lakshmi Nilaya",
    "lakshmi nilaya",
    "  LAKSHMI   NILAYA ",
    "Lakshmi Nil​aya",
  ]) {
    const r = await ws.owner.post("/api/properties", { name });
    assert.equal(r.status, 409, JSON.stringify(name));
    assert.match(r.body.error, /already/i, JSON.stringify(name));
  }
  assert.equal(
    await count("select count(*)::int as n from properties where owner_id = 'owner-1'"),
    before,
  );
  // A different name is fine.
  assert.equal(
    (await ws.owner.post("/api/properties", { name: "Lakshmi Nilaya II" })).status,
    200,
  );
});

test("renaming a property to another property's name is refused; keeping its own name is fine", async () => {
  const p = await ws.owner.post("/api/properties", { name: "Ganga Residency" });
  assert.equal(p.status, 200);
  const clash = await ws.owner.patch(`/api/properties/${p.body.id}`, {
    name: "lakshmi  nilaya",
  });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /already/i);
  const [row] = await app.sql<{ name: string }>(
    "select name from properties where id = ?",
    p.body.id,
  );
  assert.equal(row.name, "Ganga Residency");
  assert.equal(
    (
      await ws.owner.patch(`/api/properties/${p.body.id}`, {
        name: "Ganga Residency",
        address: "MG Road",
      })
    ).status,
    200,
  );
});

test("another owner can use the same property name", async () => {
  const other = app.signIn({ id: "owner-dup2", email: "dup2@example.in", name: "Uma" });
  assert.equal((await other.post("/api/onboard", { fullName: "Uma" })).status, 200);
  assert.equal(
    (await other.post("/api/properties", { name: "Lakshmi Nilaya" })).status,
    200,
  );
});

test("two identical new properties at once: one is saved, the other is a 409 (not a 500)", async () => {
  const rs = await Promise.all([
    ws.owner.post("/api/properties", { name: "Twin Towers" }),
    ws.owner.post("/api/properties", { name: "twin towers" }),
  ]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    await count(
      "select count(*)::int as n from properties where owner_id = 'owner-1' and lower(name) = 'twin towers'",
    ),
    1,
  );
});

/* ---------- units ---------- */

test("a unit label already used in the property is refused, however it is typed", async () => {
  const before = await unitsIn(ws.propertyId);
  for (const label of ["G-1", " G-1 ", "g1", "g-1", "G 1", "G​-1", "G–1", "G_1"]) {
    const r = await ws.owner.post("/api/units", {
      propertyId: ws.propertyId,
      label,
      baseRent: 10000,
    });
    assert.equal(r.status, 409, JSON.stringify(label));
    assert.match(r.body.error, /already/i, JSON.stringify(label));
  }
  assert.equal(await unitsIn(ws.propertyId), before);
  // Not a prefix match: G-10 is a different unit.
  assert.equal(
    (
      await ws.owner.post("/api/units", {
        propertyId: ws.propertyId,
        label: "G-10",
        baseRent: 10000,
      })
    ).status,
    200,
  );
});

test("the same unit label in a different property is fine", async () => {
  const p = await ws.owner.post("/api/properties", { name: "Dev Residency" });
  assert.equal(p.status, 200);
  const r = await ws.owner.post("/api/units", {
    propertyId: p.body.id,
    label: "G-1",
    baseRent: 9000,
  });
  assert.equal(r.status, 200);
});

test("renaming a unit to another unit's label is refused; restyling its own label is fine", async () => {
  const f1 = ws.unitIds[1];
  const clash = await ws.owner.patch(`/api/units/${f1}`, { label: "g1" });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /already/i);
  const [row] = await app.sql<{ label: string }>("select label from units where id = ?", f1);
  assert.equal(row.label, "F-1");
  assert.equal((await ws.owner.patch(`/api/units/${f1}`, { label: "F 1" })).status, 200);
  assert.equal((await ws.owner.patch(`/api/units/${f1}`, { label: "F-1" })).status, 200);
});

test("two identical new units at once: one is saved, the other is a 409 (not a 500)", async () => {
  const add = (label: string) =>
    ws.owner.post("/api/units", { propertyId: ws.propertyId, label, baseRent: 10000 });
  const rs = await Promise.all([add("R-1"), add("r1")]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    await count(
      "select count(*)::int as n from units where property_id = ? and lower(replace(label, '-', '')) = 'r1'",
      ws.propertyId,
    ),
    1,
  );
});

/* ---------- tenants ---------- */

test("a new tenant with the phone of someone renting now needs confirming", async () => {
  const first = await addTenant({ phone: "98765 01234" });
  assert.equal(first.status, 200);
  const tenantsBefore = await count("select count(*)::int as n from tenants");
  const again = await addTenant({ fullName: "Someone Else", phone: "+91 98765-01234" });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "possible_duplicate");
  assert.equal(again.body.tenantId, first.body.id);
  assert.equal(typeof again.body.error, "string");
  // Nothing was saved, not even a tenant without a tenancy.
  assert.equal(await count("select count(*)::int as n from tenants"), tenantsBefore);
  const ok = await addTenant({
    fullName: "Someone Else",
    phone: "+91 98765-01234",
    confirmDuplicate: true,
  });
  assert.equal(ok.status, 200);
});

test("a new tenant with the email of someone renting now needs confirming", async () => {
  const first = await addTenant({ email: "Kavya.R@Example.in" });
  assert.equal(first.status, 200);
  const again = await addTenant({ email: " kavya.r@example.in " });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "possible_duplicate");
  assert.equal(again.body.tenantId, first.body.id);
});

test("the same name, or no phone and email at all, is not a duplicate", async () => {
  // The workspace tenant Ravi has no phone or email.
  assert.equal((await addTenant({ fullName: "Ravi" })).status, 200);
  assert.equal((await addTenant({ fullName: "Ravi", phone: "" })).status, 200);
});

test("someone who has moved out can be added again without confirming", async () => {
  const first = await addTenant({ phone: "91234 56789" });
  assert.equal(first.status, 200);
  const detail = await ws.owner.get(`/api/tenants/${first.body.id}`);
  const tenancyId = detail.body.tenancies[0].id as number;
  assert.equal((await ws.owner.post(`/api/tenancies/${tenancyId}/end`, {})).status, 200);
  assert.equal((await addTenant({ phone: "9123456789" })).status, 200);
});

test("an outbox replay of a saved tenant returns it again, with no duplicate prompt", async () => {
  const unitId = await vacantUnit();
  const entry = {
    fullName: "Outbox Tenant",
    unitId,
    rent: 10000,
    startDate: todayIST(),
    phone: "99887 76655",
    clientKey: "dup-tenant-replay-1",
  };
  const first = await ws.owner.post("/api/tenants", entry);
  assert.equal(first.status, 200);
  const replay = await ws.owner.post("/api/tenants", entry);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, first.body.id);
});

test("two tenants added to the same vacant unit at once: one tenancy, the other is a 409", async () => {
  const unitId = await vacantUnit();
  const add = (fullName: string) =>
    ws.owner.post("/api/tenants", {
      fullName,
      unitId,
      rent: 10000,
      startDate: todayIST(),
    });
  const rs = await Promise.all([add("Race One"), add("Race Two")]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    await count(
      "select count(*)::int as n from tenancies where unit_id = ? and status = 'active'",
      unitId,
    ),
    1,
  );
  // The refused one leaves no tenant record behind.
  assert.equal(
    await count(
      "select count(*)::int as n from tenants where full_name in ('Race One', 'Race Two')",
    ),
    1,
  );
});
