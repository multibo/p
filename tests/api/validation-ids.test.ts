/**
 * An id that isn't a whole number from 1 to 2,147,483,647 (a word, a decimal, a
 * negative, hex, or a number past Postgres `integer` such as 99999999999) is "not found" or a 400, never a 500. Ids
 * come from the URL (a stale or hand-edited link) and from bodies (an old outbox entry), so both are covered, across
 * the route files that read them through `idParam` (shared/validate.ts).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type Client, type Res, type TestApp } from "../helpers/app.ts";
import { setupWorkspace } from "../helpers/workspace.ts";

let app: TestApp;
let ws: Awaited<ReturnType<typeof setupWorkspace>>;

const BAD_IDS = ["abc", "99999999999", "2147483648", "1.5", "-1", "0", "0x1F", "1e3"];

before(async () => {
  app = await startApp();
  ws = await setupWorkspace(app);
});
after(async () => {
  await app?.close();
});

function refused(r: Res, what: string, allowed: number[]) {
  assert.ok(
    allowed.includes(r.status),
    `${what}: expected ${allowed.join(" or ")}, got ${r.status} ${JSON.stringify(r.body)}`,
  );
  assert.equal(typeof r.body?.error, "string", `${what}: an error message`);
}

const pathCases: [string, (c: Client, id: string) => Promise<Res>][] = [
  ["GET /tenants/:id", (c, id) => c.get(`/api/tenants/${id}`)],
  ["PATCH /tenants/:id", (c, id) => c.patch(`/api/tenants/${id}`, { fullName: "Ravi" })],
  ["PATCH /properties/:id", (c, id) => c.patch(`/api/properties/${id}`, { name: "X" })],
  ["DELETE /properties/:id", (c, id) => c.del(`/api/properties/${id}`)],
  ["PATCH /units/:id", (c, id) => c.patch(`/api/units/${id}`, { label: "X" })],
  ["PATCH /tenancies/:id", (c, id) => c.patch(`/api/tenancies/${id}`, { rent: 10000 })],
  ["POST /tenancies/:id/end", (c, id) => c.post(`/api/tenancies/${id}/end`, {})],
  ["GET /charges/:id", (c, id) => c.get(`/api/charges/${id}`)],
  ["DELETE /payments/:id", (c, id) => c.del(`/api/payments/${id}`)],
  ["GET /requests/:id", (c, id) => c.get(`/api/requests/${id}`)],
  ["DELETE /expenses/:id", (c, id) => c.del(`/api/expenses/${id}`)],
  ["DELETE /meters/:id", (c, id) => c.del(`/api/meters/${id}`)],
  ["PATCH /recurring/:id", (c, id) => c.patch(`/api/recurring/${id}`, { amount: 100 })],
  ["POST /fees/:id/waive", (c, id) => c.post(`/api/fees/${id}/waive`, { reason: "x" })],
  ["PATCH /settlements/:id", (c, id) => c.patch(`/api/settlements/${id}`, {})],
  ["DELETE /followups/:id", (c, id) => c.del(`/api/followups/${id}`)],
];

test("a malformed or out-of-range id in the URL is not found, never a server error", async () => {
  for (const [what, call] of pathCases)
    for (const id of BAD_IDS)
      refused(await call(ws.owner, encodeURIComponent(id)), `${what} ${id}`, [400, 404]);
});

test("a malformed or out-of-range id in a request body is refused, never a server error", async () => {
  for (const id of [...BAD_IDS, 99999999999, -1, 1.5]) {
    refused(
      await ws.owner.post("/api/units", { propertyId: id, label: `U-${String(id)}`, baseRent: 9000 }),
      `POST /units propertyId=${id}`,
      [400, 404],
    );
    refused(
      await ws.owner.post("/api/tenants", {
        fullName: `Nobody ${String(id)}`,
        unitId: id,
        rent: 9000,
        dueDay: 5,
      }),
      `POST /tenants unitId=${id}`,
      [400, 404],
    );
  }
});

test("a malformed page cursor or notification id is ignored rather than failing the inbox", async () => {
  for (const id of BAD_IDS) {
    const r = await ws.owner.get(`/api/notifications?before=${encodeURIComponent(id)}`);
    assert.equal(r.status, 200, `?before=${id}`);
  }
  const r = await ws.owner.post("/api/notifications/read", { ids: ["abc", 99999999999, -1] });
  assert.ok(r.status < 500, `notifications/read: ${r.status}`);
});

test("the ids that exist still work", async () => {
  assert.equal((await ws.owner.get(`/api/tenants/${ws.tenantId}`)).status, 200);
});
