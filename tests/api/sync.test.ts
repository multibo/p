/**
 * Live sync: every successful write bumps the workspace's `sync_stamps` counter (middleware in
 * worker/server/routes.ts, `bumpSync` in worker/server/domain/proofs.ts), and open apps poll `GET /api/sync`
 * (src/lib/sync/liveSync.ts) to refetch only when it moved. Owner and tenants share one counter per workspace.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type TestApp } from "../helpers/app.ts";
import { setupWorkspace } from "../helpers/workspace.ts";

let app: TestApp;
let w: Awaited<ReturnType<typeof setupWorkspace>>;
let other: Client;

before(async () => {
  app = await startApp();
  w = await setupWorkspace(app, "sync");
  other = app.signIn({
    id: "owner-sync-2",
    email: "owner-sync-2@example.in",
    name: "Dev",
  });
  assert.equal(
    (await other.post("/api/onboard", { fullName: "Dev" })).status,
    200,
  );
});

after(async () => {
  await app?.close();
});

const version = async (who: Client) => {
  const r = await who.get("/api/sync");
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.v, "number");
  return r.body.v as number;
};

/** A fake JPEG (real magic bytes, then padding), small enough for any upload limit. */
const fakeJpeg = () => {
  const b = new Uint8Array(2_000);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  return b;
};

test("owner and tenant read the same counter, which setting up the workspace already moved", async () => {
  const r = await w.owner.get("/api/sync");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.ok(r.body.v > 0);
  assert.equal(await version(w.tenant), r.body.v);
});

test("signing in is required to read the counter", async () => {
  assert.equal((await app.call(null, "GET", "/api/sync")).status, 401);
});

test("reads leave the counter alone", async () => {
  const v = await version(w.owner);
  await w.owner.get("/api/dashboard");
  await w.owner.get("/api/ledger");
  await w.tenant.get("/api/tenant/home");
  assert.equal(await version(w.owner), v);
});

test("an owner's change moves the counter by one for everyone in the workspace", async () => {
  const v = await version(w.owner);
  assert.equal(
    (
      await w.owner.patch(`/api/properties/${w.propertyId}`, {
        name: "Lakshmi Nilaya II",
      })
    ).status,
    200,
  );
  assert.equal(await version(w.owner), v + 1);
  assert.equal(await version(w.tenant), v + 1);
});

test("a tenant's change moves the owner's counter", async () => {
  const v = await version(w.owner);
  const r = await w.tenant.post("/api/requests", {
    unitId: w.unitIds[0],
    title: "Kitchen tap is leaking",
  });
  assert.equal(r.status, 200);
  assert.equal(await version(w.owner), v + 1);
});

test("a refused change does not move the counter", async () => {
  const v = await version(w.owner);
  const r = await w.tenant.post("/api/requests", {
    unitId: w.unitIds[0],
    title: "   ",
  });
  assert.equal(r.status, 400);
  assert.equal(
    (await w.tenant.post("/api/properties", { name: "Not mine" })).status,
    403,
  );
  assert.equal(await version(w.owner), v);
});

test("uploading a photo changes nothing anyone sees, so it does not move the counter", async () => {
  const v = await version(w.owner);
  const up = await w.owner.upload("/api/photos", fakeJpeg(), "image/jpeg");
  assert.equal(up.status, 200);
  assert.equal(await version(w.owner), v);
});

test("each workspace has its own counter", async () => {
  const mine = await version(w.owner);
  const theirs = await version(other);
  assert.equal(
    (await other.post("/api/properties", { name: "Dev Residency" })).status,
    200,
  );
  assert.equal(await version(other), theirs + 1);
  assert.equal(await version(w.owner), mine);
});

test("the daily rent cycle moves the counter, so new charges show up in open apps", async () => {
  const v = await version(w.owner);
  const r = await app.call(null, "POST", "/api/cron/daily", undefined, {
    "x-cron-secret": "test-cron-secret",
  });
  assert.equal(r.status, 200);
  assert.ok((await version(w.owner)) > v);
});
