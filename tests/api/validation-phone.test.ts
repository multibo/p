/**
 * Phone numbers and UPI IDs (tenant create/update, onboarding, PATCH /profile).
 * One mobile number per field, stored in one canonical form; nothing is cut short or glued together.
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

async function addTenant(phone: string) {
  const u = await ws.owner.post("/api/units", {
    propertyId: ws.propertyId,
    label: `P-${++n}`,
    baseRent: 10000,
  });
  return ws.owner.post("/api/tenants", {
    fullName: `Phone Tenant ${n}`,
    unitId: u.body.id,
    rent: 10000,
    startDate: todayIST(),
    phone,
    confirmDuplicate: true,
  });
}
const storedPhone = async (id: number) =>
  (await app.sql<{ phone: string }>("select phone from tenants where id = ?", id))[0]
    .phone;

test("two numbers in one field are refused, not glued together", async () => {
  for (const p of [
    "98765 43210 / 98765 43211",
    "98765 43210, 98765 43211",
    "98765 43210; 98765 43211",
    "98765 43210\n98765 43211",
    "98765 43210 ext 5",
    "98765 43210 x5",
  ]) {
    const r = await addTenant(p);
    assert.equal(r.status, 400, JSON.stringify(p));
    assert.equal(r.body.error, "Enter one mobile number.", JSON.stringify(p));
  }
});

test("a doubled country code is refused", async () => {
  assert.equal((await addTenant("+91+91 9876543210")).status, 400);
});

test("every way of writing an Indian mobile is stored the same way", async () => {
  const stored = new Set<string>();
  for (const p of [
    "9876543210",
    "09876543210",
    "+919876543210",
    "+91 98765-43210",
    "91 98765 43210",
    "९८७६५४३२१०",
  ]) {
    const r = await addTenant(p);
    assert.equal(r.status, 200, p);
    stored.add(await storedPhone(r.body.id));
  }
  assert.deepEqual([...stored], ["+919876543210"]);
});

test("foreign E.164 numbers and blank are allowed; short or odd numbers are refused", async () => {
  const r = await addTenant("+1 415 555 2671");
  assert.equal(r.status, 200);
  assert.equal(await storedPhone(r.body.id), "+14155552671");
  const blank = await addTenant("");
  assert.equal(blank.status, 200);
  assert.equal(await storedPhone(blank.body.id), "");
  for (const p of ["12345", "5876543210", "98765432109876543210"])
    assert.equal((await addTenant(p)).status, 400, p);
});

test("editing a tenant's phone uses the same rules", async () => {
  const bad = await ws.owner.patch(`/api/tenants/${ws.tenantId}`, {
    phone: "98765 43210 / 98765 43211",
  });
  assert.equal(bad.status, 400);
  const ok = await ws.owner.patch(`/api/tenants/${ws.tenantId}`, {
    phone: "098765 43210",
  });
  assert.equal(ok.status, 200);
  assert.equal(await storedPhone(ws.tenantId), "+919876543210");
});

test("the owner's own phone at onboarding and in the profile is checked, never cut at 20 characters", async () => {
  const o = app.signIn({ id: "owner-ph", email: "ph@example.in", name: "Meera" });
  const r = await o.post("/api/onboard", {
    fullName: "Meera",
    phone: "+91 98765-43210 (office)",
  });
  assert.equal(r.status, 400);
  assert.equal(
    (await o.post("/api/onboard", { fullName: "Meera", phone: "98765 43210" }))
      .status,
    200,
  );
  const [p] = await app.sql<{ phone: string }>(
    "select phone from profiles where id = 'owner-ph'",
  );
  assert.equal(p.phone, "+919876543210");
  assert.equal(
    (await o.patch("/api/profile", { phone: "98765 43210 ext 5" })).status,
    400,
  );
});

test("a UPI ID is trimmed, lower-cased and must look like name@bank", async () => {
  const o = ws.owner;
  assert.equal(
    (await o.patch("/api/profile", { upiId: "Asha Verma@OKSBI" })).status,
    400,
  );
  assert.equal(
    (await o.patch("/api/profile", { upiId: "asha@oksbi&am=1" })).status,
    400,
  );
  assert.equal(
    (await o.patch("/api/profile", { upiId: "  Asha.Verma@OKSBI " })).status,
    200,
  );
  const [p] = await app.sql<{ upi_id: string }>(
    "select upi_id from profiles where id = 'owner-1'",
  );
  assert.equal(p.upi_id, "asha.verma@oksbi");
  const o2 = app.signIn({ id: "owner-upi", email: "upi@example.in", name: "R" });
  assert.equal(
    (await o2.post("/api/onboard", { fullName: "R", upiId: "r k@ybl" })).status,
    400,
  );
});
