/** Launch cache: what the next app launch may paint from, and when it must be ignored. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  clearLaunch,
  hasAuthParams,
  isOld,
  keepStorage,
  MAX_AGE_MS,
  MAX_CHARS,
  OLD_AFTER_MS,
  PERSIST_RETRY_MS,
  readData,
  readMe,
  readSnapshot,
  writeData,
  writeMe,
  type PersistApi,
  type Store,
} from "../../src/lib/sync/launch.ts";

function memoryStore(): Store & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const me = {
  user: { id: "u1", email: "a@example.com", name: "A" },
  profile: { role: "owner" },
};
const NOW = Date.UTC(2026, 10, 24);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

test("a remembered account comes back, and only while it is fresh", () => {
  const s = memoryStore();
  assert.equal(readMe(s, NOW), null);
  writeMe(s, me, NOW);
  assert.deepEqual(readMe(s, NOW + 1000), me);
  assert.deepEqual(readMe(s, NOW + MAX_AGE_MS), me);
  assert.equal(readMe(s, NOW + MAX_AGE_MS + 1), null);
});

test("the remembered session lasts as long as a sign-in does", () => {
  // Sessions last SESSION_DAYS from the last use (worker/server/core/auth.ts); the launch cache must keep up, or a
  // person who is still signed in waits on the network after a few days away.
  const auth = readFileSync(
    new URL("../../worker/server/core/auth.ts", import.meta.url),
    "utf8",
  );
  const days = Number(auth.match(/const SESSION_DAYS = (\d+);/)?.[1]);
  assert.equal(days, 30);
  assert.equal(MAX_AGE_MS, days * DAY);
});

test("after a few days away the app still opens into the last screens", () => {
  const s = memoryStore();
  writeMe(s, me, NOW);
  writeData(s, "u1", { "/api/dashboard": { due: 100 } }, NOW);
  const later = NOW + 3 * DAY;
  assert.deepEqual(readMe(s, later), me);
  assert.deepEqual(readData(s, "u1", later), {
    "/api/dashboard": { due: 100 },
  });
  assert.equal(readMe(s, NOW + 31 * DAY), null);
  assert.deepEqual(readData(s, "u1", NOW + 31 * DAY), {});
});

test("figures from more than an hour ago count as old", () => {
  assert.equal(isOld(NOW, NOW + OLD_AFTER_MS), false);
  assert.equal(isOld(NOW, NOW + OLD_AFTER_MS + 1), true);
  assert.equal(isOld(NOW - 3 * DAY, NOW), true);
});

test("each reply keeps the time it was fetched, not the time the snapshot was saved", () => {
  const s = memoryStore();
  // Home was refreshed today; the tenant list was restored from five days ago and never opened since.
  writeData(s, "u1", { "/api/dashboard": { n: 2 }, "/api/tenants": [1] }, NOW, {
    "/api/tenants": NOW - 5 * DAY,
  });
  const snap = readSnapshot(s, "u1", NOW + HOUR);
  assert.deepEqual(snap?.data, {
    "/api/dashboard": { n: 2 },
    "/api/tenants": [1],
  });
  assert.deepEqual(snap?.times, {
    "/api/dashboard": NOW,
    "/api/tenants": NOW - 5 * DAY,
  });
  // So the never-refreshed reply runs out on its own schedule instead of passing for fresh forever.
  assert.deepEqual(
    Object.keys(readSnapshot(s, "u1", NOW + 26 * DAY)?.data ?? {}),
    ["/api/dashboard"],
  );
});

test("a snapshot saved before per-reply times existed is read with the save time", () => {
  const s = memoryStore();
  s.setItem(
    "pos.launch.data.v1",
    JSON.stringify({ at: NOW, uid: "u1", value: { "/api/ledger": 2 } }),
  );
  assert.deepEqual(readSnapshot(s, "u1", NOW + DAY), {
    data: { "/api/ledger": 2 },
    times: { "/api/ledger": NOW },
  });
  assert.equal(readSnapshot(s, "u2", NOW), null);
});

test("damaged or mismatched records are ignored instead of throwing", () => {
  const s = memoryStore();
  s.setItem("pos.launch.me.v1", "{not json");
  assert.equal(readMe(s, NOW), null);
  s.setItem(
    "pos.launch.me.v1",
    JSON.stringify({ at: NOW, uid: "someone-else", value: me }),
  );
  assert.equal(readMe(s, NOW), null);
  s.setItem(
    "pos.launch.me.v1",
    JSON.stringify({ at: "yesterday", uid: "u1", value: me }),
  );
  assert.equal(readMe(s, NOW), null);
});

test("remembered screens are only handed to the person they belong to", () => {
  const s = memoryStore();
  writeData(s, "u1", { "/api/dashboard": { due: 100 } }, NOW);
  assert.deepEqual(readData(s, "u1", NOW), { "/api/dashboard": { due: 100 } });
  assert.deepEqual(readData(s, "u2", NOW), {});
  assert.deepEqual(readData(s, "u1", NOW + MAX_AGE_MS + 1), {});
});

test("only the known endpoints are stored", () => {
  const s = memoryStore();
  writeData(
    s,
    "u1",
    {
      "/api/dashboard": { ok: 1 },
      "/api/tenants/7": { secret: 1 },
      "/api/photos/x": "signed",
    },
    NOW,
  );
  assert.deepEqual(Object.keys(readData(s, "u1", NOW)), ["/api/dashboard"]);
  // Even a hand-edited record cannot smuggle other keys in.
  s.setItem(
    "pos.launch.data.v1",
    JSON.stringify({
      at: NOW,
      uid: "u1",
      value: { "/api/anything": 1, "/api/ledger": 2 },
    }),
  );
  assert.deepEqual(readData(s, "u1", NOW), { "/api/ledger": 2 });
});

test("an oversized snapshot is skipped and the old one is dropped", () => {
  const s = memoryStore();
  assert.equal(writeData(s, "u1", { "/api/dashboard": { n: 1 } }, NOW), true);
  assert.equal(
    writeData(s, "u1", { "/api/ledger": "x".repeat(MAX_CHARS) }, NOW),
    false,
  );
  assert.deepEqual(readData(s, "u1", NOW), {});
});

test("the meter and expense screens are dropped first when the snapshot would be too big", () => {
  const s = memoryStore();
  const big = "x".repeat(MAX_CHARS);
  assert.equal(
    writeData(s, "u1", { "/api/dashboard": { n: 1 }, "/api/meters": big }, NOW),
    true,
  );
  assert.deepEqual(readData(s, "u1", NOW), { "/api/dashboard": { n: 1 } });
  assert.equal(
    writeData(
      s,
      "u1",
      { "/api/dashboard": { n: 2 }, "/api/expenses": { rows: [] } },
      NOW,
    ),
    true,
  );
  assert.deepEqual(readData(s, "u1", NOW), {
    "/api/dashboard": { n: 2 },
    "/api/expenses": { rows: [] },
  });
});

test("signing out forgets the account and the screens", () => {
  const s = memoryStore();
  writeMe(s, me, NOW);
  writeData(s, "u1", { "/api/dashboard": { due: 1 } }, NOW);
  clearLaunch(s);
  assert.equal(readMe(s, NOW), null);
  assert.deepEqual(readData(s, "u1", NOW), {});
  assert.equal(s.map.size, 0);
});

test("auth links take the normal sign-in path", () => {
  assert.equal(hasAuthParams("", ""), false);
  assert.equal(hasAuthParams("", "?new=1"), false);
  assert.equal(hasAuthParams("#/", "?view=overdue"), false);
  assert.equal(hasAuthParams("#access_token=abc&type=recovery", ""), true);
  assert.equal(hasAuthParams("", "?code=abc123"), true);
  assert.equal(
    hasAuthParams("#error=access_denied&error_description=expired", ""),
    true,
  );
  assert.equal(hasAuthParams("", "?type=signup"), true);
});

function storage(answer: boolean | Error, persisted = false) {
  const calls = { persist: 0 };
  const api: PersistApi = {
    persisted: async () => persisted,
    persist: async () => {
      calls.persist++;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { api, calls };
}

test("persistent storage is asked for once, and a refusal in the browser is respected for a week", async () => {
  const s = memoryStore();
  const no = storage(false);
  assert.equal(await keepStorage(no.api, s, false, NOW), false);
  assert.equal(await keepStorage(no.api, s, false, NOW + DAY), false);
  assert.equal(no.calls.persist, 1);
  assert.equal(
    await keepStorage(no.api, s, false, NOW + PERSIST_RETRY_MS + 1),
    false,
  );
  assert.equal(no.calls.persist, 2);
});

test("the installed app asks on every launch until storage is kept, then stops asking", async () => {
  const s = memoryStore();
  const no = storage(false);
  await keepStorage(no.api, s, true, NOW);
  await keepStorage(no.api, s, true, NOW + HOUR);
  assert.equal(no.calls.persist, 2);
  const yes = storage(true);
  assert.equal(await keepStorage(yes.api, s, true, NOW + 2 * HOUR), true);
  const kept = storage(true, true);
  assert.equal(await keepStorage(kept.api, s, true, NOW + 3 * HOUR), true);
  assert.equal(kept.calls.persist, 0);
});

test("browsers without persistent storage, or that throw, never break the launch", async () => {
  const s = memoryStore();
  assert.equal(await keepStorage(undefined, s, true, NOW), false);
  assert.equal(await keepStorage({}, s, true, NOW), false);
  assert.equal(
    await keepStorage(storage(new Error("SecurityError")).api, s, true, NOW),
    false,
  );
});
