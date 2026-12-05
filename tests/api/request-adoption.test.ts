/**
 * Request adoption on invite claim (`adoptNamedRequests` in worker/server/routes.ts): maintenance requests and
 * comments recorded under a tenant's name before they had an account become theirs when they join, so they can
 * follow up and comment. Only rows with no account attached, on the tenant's own units, under exactly the tenant's
 * name are adopted; everything else stays as it was.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";
import { addMonths, monthOf, todayIST } from "../../worker/server/core/util.ts";

let app: TestApp;
let owner: Client;
let tenant: Client;
const ids: Record<string, number> = {};

async function addRequest(
  unitId: number,
  title: string,
  raisedBy: string | null,
  raisedByName: string,
) {
  const now = new Date();
  await app.run(
    "insert into maintenance_requests (unit_id, raised_by, raised_by_name, title, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
    unitId,
    raisedBy,
    raisedByName,
    title,
    now,
    now,
  );
  const [row] = await app.sql<{ id: number }>(
    "select id from maintenance_requests where title = ?",
    title,
  );
  return row.id;
}

async function addComment(
  requestId: number,
  authorId: string | null,
  authorName: string,
  body: string,
) {
  await app.run(
    "insert into request_comments (request_id, author_id, author_name, body, created_at) values (?, ?, ?, ?, ?)",
    requestId,
    authorId,
    authorName,
    body,
    new Date(),
  );
}

before(async () => {
  app = await startApp();
  owner = app.signIn({
    id: "owner-adopt",
    email: "owner-adopt@example.in",
    name: "Asha",
  });
  assert.equal(
    (await owner.post("/api/onboard", { fullName: "Asha" })).status,
    200,
  );
  const p = await owner.post("/api/properties", { name: "Ganga Residency" });
  const unitIds: number[] = [];
  for (const label of ["A-1", "A-2"]) {
    const u = await owner.post("/api/units", {
      propertyId: p.body.id,
      label,
      baseRent: 9000,
    });
    assert.equal(u.status, 200);
    unitIds.push(u.body.id);
  }
  const startDate = `${addMonths(monthOf(todayIST()), -1)}-01`;
  const meera = await owner.post("/api/tenants", {
    fullName: "Meera",
    unitId: unitIds[0],
    rent: 9000,
    startDate,
  });
  assert.equal(meera.status, 200);
  const other = await owner.post("/api/tenants", {
    fullName: "Meera",
    unitId: unitIds[1],
    rent: 9000,
    startDate,
  });
  assert.equal(
    other.status,
    200,
    "a second tenant with the same name, on another unit",
  );

  // Recorded before Meera (unit A-1) has an account.
  ids.own = await addRequest(unitIds[0], "Leaking tap", null, "Meera");
  ids.otherName = await addRequest(unitIds[0], "Broken fan", null, "Suresh");
  ids.byOwner = await addRequest(unitIds[0], "Repaint", "owner-adopt", "Meera");
  ids.otherUnit = await addRequest(unitIds[1], "Door lock", null, "Meera");
  await addComment(ids.own, null, "Meera", "It drips all night");
  await addComment(ids.own, "owner-adopt", "Asha", "Plumber on Monday");
  await addComment(ids.otherName, null, "Meera", "Mine is broken too");
  await addComment(ids.otherUnit, null, "Meera", "Key is stuck");

  const inv = await owner.post("/api/invites", {
    role: "tenant",
    tenantId: meera.body.id,
  });
  assert.equal(inv.status, 200);
  tenant = app.signIn({
    id: "tenant-adopt",
    email: "meera@example.in",
    name: "Meera",
  });
  const claimed = await tenant.post(`/api/invites/${inv.body.token}/claim`, {
    pin: inv.body.pin,
  });
  assert.equal(claimed.status, 200);
});

after(async () => {
  await app?.close();
});

const raisedBy = async (id: number) =>
  (
    await app.sql<{ raised_by: string | null }>(
      "select raised_by from maintenance_requests where id = ?",
      id,
    )
  )[0].raised_by;

test("a request recorded under the tenant's name on their unit becomes theirs", async () => {
  assert.equal(await raisedBy(ids.own), "tenant-adopt");
});

test("requests under another name, already linked to an account, or on another unit are left alone", async () => {
  assert.equal(await raisedBy(ids.otherName), null);
  assert.equal(await raisedBy(ids.byOwner), "owner-adopt");
  assert.equal(
    await raisedBy(ids.otherUnit),
    null,
    "the other Meera's request is not taken over",
  );
});

test("only the tenant's own unattributed comments on their unit's requests are adopted", async () => {
  const rows = await app.sql<{
    request_id: number;
    author_id: string | null;
    body: string;
  }>("select request_id, author_id, body from request_comments order by id");
  const by = (body: string) => rows.find((r) => r.body === body)?.author_id;
  assert.equal(by("It drips all night"), "tenant-adopt");
  assert.equal(by("Plumber on Monday"), "owner-adopt");
  assert.equal(
    by("Mine is broken too"),
    "tenant-adopt",
    "a comment on a request for their own unit",
  );
  assert.equal(by("Key is stuck"), null, "a comment on another unit's request");
});

test("the tenant can now comment on the adopted request, but not on one someone else raised", async () => {
  assert.equal(
    (
      await tenant.post(`/api/requests/${ids.own}/comments`, {
        body: "Thank you",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await tenant.post(`/api/requests/${ids.otherName}/comments`, {
        body: "Hello",
      })
    ).status,
    403,
  );
  assert.equal(
    (await tenant.get(`/api/requests/${ids.otherUnit}`)).status,
    404,
  );
});
