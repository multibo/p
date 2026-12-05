/** Collection follow-up summaries and the daily collection round ordering. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRound,
  summarize,
  type FollowUp,
} from "../../worker/server/domain/collections.ts";
import type { LedgerRow } from "../../worker/server/domain/data.ts";

const TODAY = "2026-11-10";

function makeNote(
  over: Partial<{
    id: number;
    ownerId: string;
    chargeId: number;
    kind: string;
    note: string;
    promiseOn: string | null;
    promiseAmount: number | null;
    followUpOn: string | null;
    createdBy: string;
    createdAt: Date;
  }> = {},
) {
  return {
    id: 1,
    ownerId: "owner-1",
    chargeId: 1,
    kind: "note",
    note: "",
    promiseOn: null,
    promiseAmount: null,
    followUpOn: null,
    createdBy: "owner-1",
    createdAt: new Date("2026-11-05T10:00:00Z"),
    ...over,
  };
}

function makeRow(over: Partial<LedgerRow> = {}): LedgerRow {
  return {
    id: 1,
    month: "2026-11",
    amount: 10000,
    extra: 0,
    fees: 0,
    rentPart: null,
    proratedDays: null,
    dueDate: "2026-11-05",
    status: "overdue",
    paid: 0,
    pending: 0,
    balance: 10000,
    overdue: true,
    tenancyId: 1,
    tenantId: 1,
    tenantName: "Asha",
    tenantPhone: "9876500001",
    unitId: 1,
    unitLabel: "G-1",
    propertyId: 1,
    propertyName: "Nilaya",
    payments: [],
    ...over,
  };
}

function makePayment(
  over: Partial<LedgerRow["payments"][number]> = {},
): LedgerRow["payments"][number] {
  return {
    id: 1,
    amount: 10000,
    method: "cash",
    utr: "",
    status: "confirmed",
    paidOn: "2026-11-08",
    note: "",
    createdAt: "2026-11-08T10:00:00Z",
    voidReason: "",
    voidedAt: null,
    batchId: null,
    batch: null,
    proofUrl: null,
    ...over,
  };
}

test("summarize returns null state when there are no notes or reminders", () => {
  const f = summarize(
    { balance: 10000, pending: 0, payments: [] },
    [],
    undefined,
    TODAY,
  );
  assert.deepEqual(f, {
    state: null,
    promiseOn: null,
    promiseAmount: null,
    followUpOn: null,
    lastKind: null,
    lastNote: "",
    lastAt: null,
    remindedAt: null,
    count: 0,
    broken: 0,
  });
});

test("summarize marks future promises as promised and past unpaid promises as broken", () => {
  const future = makeNote({
    kind: "promise",
    promiseOn: "2026-11-12",
    promiseAmount: 10000,
    note: "Salary on Thursday",
  });
  const sFuture = summarize(
    { balance: 10000, pending: 0, payments: [] },
    [future],
    undefined,
    TODAY,
  );
  assert.equal(sFuture.state, "promised");
  assert.equal(sFuture.followUpOn, "2026-11-12");
  assert.equal(sFuture.broken, 0);

  const missed = makeNote({
    kind: "promise",
    promiseOn: "2026-11-08",
    promiseAmount: 10000,
  });
  const sBroken = summarize(
    { balance: 10000, pending: 0, payments: [] },
    [missed],
    undefined,
    TODAY,
  );
  assert.equal(sBroken.state, "broken");
  assert.equal(sBroken.broken, 1);
});

test("summarize treats a promise as kept when sufficient confirmed or pending payment arrives after it", () => {
  const missed = makeNote({
    kind: "promise",
    promiseOn: "2026-11-08",
    promiseAmount: 5000,
    createdAt: new Date("2026-11-06T10:00:00Z"),
  });
  const keptWithConfirmed = summarize(
    {
      balance: 5000,
      pending: 0,
      payments: [
        makePayment({
          amount: 5000,
          status: "confirmed",
          createdAt: "2026-11-07T10:00:00Z",
        }),
      ],
    },
    [missed],
    undefined,
    TODAY,
  );
  assert.equal(keptWithConfirmed.broken, 0);
  assert.equal(keptWithConfirmed.state, "follow_up");

  const settled = summarize(
    {
      balance: 0,
      pending: 0,
      payments: [
        makePayment({
          amount: 10000,
          status: "confirmed",
          createdAt: "2026-11-07T10:00:00Z",
        }),
      ],
    },
    [missed],
    undefined,
    TODAY,
  );
  assert.equal(settled.broken, 0);
  assert.equal(settled.state, null);

  // An earlier payment (before the promise was logged) does not keep the newer promise.
  const earlierPay = summarize(
    {
      balance: 5000,
      pending: 0,
      payments: [
        makePayment({
          amount: 5000,
          status: "confirmed",
          createdAt: "2026-11-05T10:00:00Z",
        }),
      ],
    },
    [missed],
    undefined,
    TODAY,
  );
  assert.equal(earlierPay.broken, 1);
  assert.equal(earlierPay.state, "broken");

  // Pending tenant payment suppresses the active chase state until owner reviews it.
  const withPending = summarize(
    {
      balance: 5000,
      pending: 5000,
      payments: [
        makePayment({
          amount: 5000,
          status: "pending",
          createdAt: "2026-11-07T10:00:00Z",
        }),
      ],
    },
    [missed],
    undefined,
    TODAY,
  );
  assert.equal(withPending.broken, 0);
  assert.equal(withPending.state, null);
});

test("summarize distinguishes waiting vs follow_up dates and newer WhatsApp reminders", () => {
  const snoozed = makeNote({
    id: 2,
    kind: "snooze",
    followUpOn: "2026-11-12",
    createdAt: new Date("2026-11-09T10:00:00Z"),
  });
  const sWait = summarize(
    { balance: 10000, pending: 0, payments: [] },
    [snoozed],
    undefined,
    TODAY,
  );
  assert.equal(sWait.state, "waiting");

  const dueFollowUp = makeNote({
    id: 3,
    kind: "no_answer",
    followUpOn: "2026-11-10",
    createdAt: new Date("2026-11-09T10:00:00Z"),
  });
  const newerRemind = new Date("2026-11-10T08:00:00Z");
  const sFollow = summarize(
    { balance: 10000, pending: 0, payments: [] },
    [dueFollowUp],
    newerRemind,
    TODAY,
  );
  assert.equal(sFollow.state, "follow_up");
  assert.equal(sFollow.lastKind, "remind");
  assert.equal(sFollow.remindedAt, newerRemind.toISOString());
});

test("buildRound sorts queue by urgency, puts future promises/snoozes in later, and excludes pending or paid rows", () => {
  const rows: LedgerRow[] = [
    makeRow({
      id: 1,
      tenantName: "DueSoon",
      dueDate: "2026-11-12",
      overdue: false,
    }),
    makeRow({
      id: 2,
      tenantName: "DueToday",
      dueDate: "2026-11-10",
      overdue: false,
    }),
    makeRow({
      id: 3,
      tenantName: "Overdue",
      dueDate: "2026-11-05",
      overdue: true,
    }),
    makeRow({
      id: 4,
      tenantName: "FollowUp",
      dueDate: "2026-11-06",
      overdue: true,
    }),
    makeRow({
      id: 5,
      tenantName: "PromiseToday",
      dueDate: "2026-11-07",
      overdue: true,
    }),
    makeRow({
      id: 6,
      tenantName: "Broken",
      dueDate: "2026-11-08",
      overdue: true,
    }),
    makeRow({
      id: 7,
      tenantName: "Waiting",
      dueDate: "2026-11-04",
      overdue: true,
    }),
    makeRow({
      id: 8,
      tenantName: "FuturePromise",
      dueDate: "2026-11-03",
      overdue: true,
    }),
    makeRow({
      id: 9,
      tenantName: "Pending",
      dueDate: "2026-11-01",
      overdue: true,
      pending: 10000,
    }),
    makeRow({
      id: 10,
      tenantName: "Paid",
      dueDate: "2026-11-01",
      overdue: false,
      balance: 0,
      status: "paid",
    }),
    makeRow({
      id: 11,
      tenantName: "FarFuture",
      dueDate: "2026-11-20",
      overdue: false,
    }),
  ];

  const baseFollow: FollowUp = {
    state: null,
    promiseOn: null,
    promiseAmount: null,
    followUpOn: null,
    lastKind: null,
    lastNote: "",
    lastAt: null,
    remindedAt: null,
    count: 1,
    broken: 0,
  };

  const follow = new Map<number, FollowUp>([
    [4, { ...baseFollow, state: "follow_up", followUpOn: TODAY }],
    [
      5,
      { ...baseFollow, state: "promised", promiseOn: TODAY, followUpOn: TODAY },
    ],
    [
      6,
      {
        ...baseFollow,
        state: "broken",
        promiseOn: "2026-11-08",
        followUpOn: "2026-11-08",
        broken: 1,
      },
    ],
    [7, { ...baseFollow, state: "waiting", followUpOn: "2026-11-13" }],
    [
      8,
      {
        ...baseFollow,
        state: "promised",
        promiseOn: "2026-11-11",
        followUpOn: "2026-11-11",
      },
    ],
  ]);

  const { queue, later } = buildRound(rows, follow, TODAY);
  assert.deepEqual(
    queue.map((r) => `${r.reason}:${r.tenantName}`),
    [
      "broken:Broken",
      "promise_today:PromiseToday",
      "follow_up:FollowUp",
      "overdue:Overdue",
      "due_today:DueToday",
      "due_soon:DueSoon",
    ],
  );
  assert.deepEqual(
    later.map((r) => `${r.followUp.followUpOn}:${r.tenantName}`),
    ["2026-11-11:FuturePromise", "2026-11-13:Waiting"],
  );
});

test("a whole-balance promise is not kept by a part payment", () => {
  const promise = makeNote({
    kind: "promise",
    promiseOn: "2026-11-12",
    promiseAmount: null,
    createdAt: new Date("2026-11-06T10:00:00Z"),
  });
  const part = makePayment({
    amount: 5000,
    status: "confirmed",
    createdAt: "2026-11-07T10:00:00Z",
  });
  // ₹10,000 was due when the promise was made; ₹5,000 came in, so it is still a live promise, not a kept one.
  const before = summarize(
    { balance: 5000, pending: 0, payments: [part] },
    [promise],
    undefined,
    TODAY,
  );
  assert.equal(before.state, "promised");
  // Once the date passes with money still owed, it's a missed promise.
  const after = summarize(
    { balance: 5000, pending: 0, payments: [part] },
    [promise],
    undefined,
    "2026-11-13",
  );
  assert.equal(after.state, "broken");
  assert.equal(after.broken, 1);
});
