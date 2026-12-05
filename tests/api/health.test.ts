/**
 * /api/health is a deep check: it answers 200 only while Postgres answers, so an uptime monitor catches a broken database.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type TestApp } from "../helpers/app.ts";
import postgres from "postgres";
import { setClient } from "../../worker/db/index.ts";
import pkg from "../../package.json" with { type: "json" };

let app: TestApp;
before(async () => {
  app = await startApp();
});
after(async () => {
  await app.close();
});

test("health is 200, says the database answered and reports the app version", async () => {
  const r = await app.call(null, "GET", "/api/health");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, db: true, version: pkg.version });
});

test("health is 503 when the database is unreachable, and recovers when it is back", async () => {
  // Nothing listens on port 1: every query fails to connect, as when Supabase is down or the URL is wrong.
  const down = postgres("postgres://postgres:postgres@127.0.0.1:1/postgres", {
    max: 1,
    connect_timeout: 2,
    onnotice: () => {},
  });
  setClient(down);
  try {
    const r = await app.call(null, "GET", "/api/health");
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { ok: false, db: false, version: pkg.version });
  } finally {
    setClient(app.pg.sql);
    await down.end({ timeout: 1 }).catch(() => {});
  }
  assert.equal((await app.call(null, "GET", "/api/health")).status, 200);
});
