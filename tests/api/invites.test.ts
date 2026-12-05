/**
 * Invite renewal (POST /api/invites/:id/renew): a fresh PIN and seven more days on the same link, so a QR invite
 * card that was already printed or sent keeps working. The old PIN stops working, a locked invite unlocks, and an
 * invite that was used, or belongs to another workspace, can't be renewed.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";
import { setupWorkspace } from "../helpers/workspace.ts";

let app: TestApp;
let owner: Client;
let tenant: Client;

before(async () => {
  app = await startApp();
  ({ owner, tenant } = await setupWorkspace(app, "inv"));
});

after(async () => {
  await app?.close();
});

const claim = (who: Client, token: string, pin: string) =>
  who.post(`/api/invites/${token}/claim`, { pin });

test("renewing keeps the link, replaces the PIN and extends the expiry", async () => {
  const inv = await owner.post("/api/invites", { role: "staff", name: "Raju" });
  assert.equal(inv.status, 200);
  await app.run(
    "update invites set expires_at = ? where id = ?",
    new Date(Date.now() - 1000),
    inv.body.id,
  );

  const r = await owner.post(`/api/invites/${inv.body.id}/renew`);
  assert.equal(r.status, 200);
  assert.equal(
    r.body.token,
    inv.body.token,
    "same link, so a printed QR card still works",
  );
  assert.match(r.body.pin, /^\d{6}$/);
  assert.ok(new Date(r.body.expiresAt).getTime() > Date.now() + 6 * 86400000);
  const [row] = await app.sql<{ pin_hash: string }>(
    "select pin_hash from invites where id = ?",
    inv.body.id,
  );
  assert.ok(
    !row.pin_hash.includes(r.body.pin),
    "the PIN is stored only as a hash",
  );

  const staff = app.signIn({
    id: "staff-renew",
    email: "raju@example.in",
    name: "Raju",
  });
  if (r.body.pin !== inv.body.pin)
    assert.notEqual(
      (await claim(staff, inv.body.token, inv.body.pin)).status,
      200,
    );
  assert.equal((await claim(staff, inv.body.token, r.body.pin)).status, 200);

  const used = await owner.post(`/api/invites/${inv.body.id}/renew`);
  assert.equal(used.status, 409, "a used invite can't be renewed");
});

test("renewing unlocks an invite that was locked by wrong PINs", async () => {
  const inv = await owner.post("/api/invites", { role: "staff", name: "Sita" });
  await app.run("update invites set attempts = 99 where id = ?", inv.body.id);
  const r = await owner.post(`/api/invites/${inv.body.id}/renew`);
  assert.equal(r.status, 200);
  const [row] = await app.sql<{ attempts: number }>(
    "select attempts from invites where id = ?",
    inv.body.id,
  );
  assert.equal(row.attempts, 0);
});

test("only the workspace owner can renew, and a joined tenant's invite can't be renewed", async () => {
  const inv = await owner.post("/api/invites", {
    role: "staff",
    name: "Gopal",
  });
  const other = app.signIn({
    id: "owner-other",
    email: "other@example.in",
    name: "Kiran",
  });
  assert.equal(
    (await other.post("/api/onboard", { fullName: "Kiran" })).status,
    200,
  );
  assert.equal(
    (await other.post(`/api/invites/${inv.body.id}/renew`)).status,
    404,
  );
  assert.equal(
    (await tenant.post(`/api/invites/${inv.body.id}/renew`)).status,
    403,
  );
  assert.equal((await owner.post("/api/invites/999999/renew")).status, 404);

  // The workspace's tenant already joined, so an older unused invite for that tenant stays dead.
  const [t] = await app.sql<{ id: number }>(
    "select id from tenants where user_id is not null limit 1",
  );
  const pin = "$test";
  await app.run(
    "insert into invites (owner_id, role, tenant_id, name, token, pin_hash, expires_at, created_at) values ('owner-inv', 'tenant', ?, 'Ravi', 'stale-token', ?, ?, ?)",
    t.id,
    pin,
    new Date(Date.now() + 86400000),
    new Date(),
  );
  const [stale] = await app.sql<{ id: number }>(
    "select id from invites where token = 'stale-token'",
  );
  assert.equal(
    (await owner.post(`/api/invites/${stale.id}/renew`)).status,
    409,
  );
});
