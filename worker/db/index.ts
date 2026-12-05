import { AsyncLocalStorage } from "node:async_hooks";
import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { SQL } from "drizzle-orm";
import { env } from "../server/core/bindings.ts";

/*
 * Supabase Postgres through Drizzle and postgres.js.
 *
 * DATABASE_URL is the Supabase connection string. On Vercel use the pooled one (Supavisor, transaction mode, port
 * 6543): serverless functions open and drop connections all the time. Prepared statements are turned off because the
 * transaction pooler can't keep them between queries.
 *
 * Transactions: `db.batch([...])` runs its statements in order inside one transaction, and `transaction(fn)` runs a
 * whole function in one. Inside either, every query built from `db` uses the transaction's connection (an
 * AsyncLocalStorage holds it), so domain code doesn't have to pass a `tx` around.
 */

type Sql = postgres.Sql;
type TxSql = postgres.TransactionSql;

const txStore = new AsyncLocalStorage<TxSql>();

/** int8 (counts, sums of integers) and numeric come back as JS numbers; amounts are whole rupees, far below 2^53. */
const numberType = (oid: number) => ({
  to: oid,
  from: [oid],
  serialize: (v: unknown) => String(v),
  parse: (v: string) => Number(v),
});

let client: Sql | null = null;
let override: Sql | null = null;

/**
 * Query parameters some providers add for other drivers (Vercel's Supabase integration adds `supa=base-pooler.x`,
 * Prisma-style URLs carry `pgbouncer=true`). postgres.js would send them to the server as settings, which the
 * pooler refuses, so they are dropped. `sslmode` stays (it decides TLS below).
 */
const FOREIGN_PARAMS = ["supa", "pgbouncer", "connection_limit", "pool_timeout"];

export function cleanDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    let changed = false;
    for (const p of FOREIGN_PARAMS)
      if (u.searchParams.has(p)) {
        u.searchParams.delete(p);
        changed = true;
      }
    return changed ? u.toString() : url;
  } catch {
    return url;
  }
}

function connectionString(): string {
  const url =
    env("DATABASE_URL") ?? env("POSTGRES_URL") ?? env("SUPABASE_DB_URL");
  if (!url)
    throw new Error(
      "DATABASE_URL is not set (the Supabase Postgres connection string).",
    );
  return cleanDatabaseUrl(url);
}

function baseClient(): Sql {
  if (override) return override;
  if (!client) {
    const url = connectionString();
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    client = postgres(url, {
      // One serverless instance serves a handful of requests at a time; the pooler does the rest.
      max: Number(env("DATABASE_POOL_MAX")) || 5,
      idle_timeout: 20,
      connect_timeout: 15,
      prepare: false,
      ssl: local || /sslmode=disable/.test(url) ? false : "require",
      types: { int8: numberType(20), numeric: numberType(1700) },
      onnotice: () => {},
      connection: { application_name: "pos" },
    });
  }
  return client;
}

/**
 * The client Drizzle talks to. `unsafe` (every query Drizzle runs) goes to the open transaction when there is one,
 * otherwise to the pool, and never prepares statements.
 */
function routedClient(base: () => Sql): Sql {
  return new Proxy(function () {} as unknown as Sql, {
    get(_t, prop) {
      if (prop === "unsafe") {
        return (
          query: string,
          params?: unknown[],
          opts?: Record<string, unknown>,
        ) =>
          (txStore.getStore() ?? base()).unsafe(query, params as never, {
            ...opts,
            prepare: false,
          });
      }
      const target = base() as unknown as Record<PropertyKey, unknown>;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function"
        ? (v as (...a: unknown[]) => unknown).bind(target)
        : v;
    },
  });
}

type Base = PostgresJsDatabase;

/** Results of a batch, in order (each element is what awaiting that query on its own would give). */
type BatchResult<T extends readonly unknown[]> = {
  -readonly [K in keyof T]: Awaited<T[K]>;
};

export interface Db extends Base {
  /** Runs the queries one after another in one transaction (all or nothing) and returns their results. */
  batch<T extends readonly [unknown, ...unknown[]] | readonly unknown[]>(
    queries: T,
  ): Promise<BatchResult<T>>;
  /** Runs a raw SQL query and returns its rows. */
  all<T = Record<string, unknown>>(query: SQL): Promise<T[]>;
  /** Runs a raw SQL statement. */
  run(query: SQL): Promise<void>;
}

let cached: { base: Sql; db: Db } | null = null;

function build(): Db {
  const d = drizzle({ client: routedClient(baseClient) }) as unknown as Db;
  d.batch = (async (queries: readonly unknown[]) =>
    transaction(async () => {
      const out: unknown[] = [];
      for (const q of queries) out.push(await q);
      return out;
    })) as Db["batch"];
  d.all = async <T>(query: SQL) => [
    ...((await d.execute(query)) as unknown as T[]),
  ];
  d.run = async (query: SQL) => {
    await d.execute(query);
  };
  return d;
}

function current(): Db {
  const b = baseClient();
  if (cached?.base !== b) cached = { base: b, db: build() };
  return cached.db;
}

/** The database. A thin proxy, so modules can `import { db }` before the settings are read. */
export const db: Db = new Proxy({} as Db, {
  get(_t, prop) {
    const d = current();
    const v = Reflect.get(d, prop, d);
    return typeof v === "function" ? v.bind(d) : v;
  },
});

/** True inside `transaction()` or `db.batch()`. */
export const inTransaction = () => !!txStore.getStore();

/**
 * Runs `fn` in one transaction: every query built from `db` inside it uses the same connection, and a thrown error
 * rolls everything back. Nested calls join the outer transaction.
 */
export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
  if (txStore.getStore()) return fn();
  const result = await baseClient().begin((tx) => txStore.run(tx, fn));
  return result as T;
}

/** Locks rows for the rest of the transaction (`select ... for update`), so concurrent money writes queue up. */
export async function lockRows(table: string, ids: number[]) {
  if (!ids.length) return;
  const tx = txStore.getStore();
  if (!tx) throw new Error("lockRows needs a transaction");
  await tx.unsafe(
    `select id from "${table.replace(/"/g, "")}" where id = any($1::int[]) order by id for update`,
    [ids] as never,
  );
}

/** Tests and local tools: use this postgres.js client instead of DATABASE_URL. */
export function setClient(sql: Sql | null) {
  override = sql;
  cached = null;
}

/** Closes the pool (scripts and tests). */
export async function closeDb() {
  const c = override ?? client;
  client = null;
  cached = null;
  if (c) await c.end({ timeout: 5 });
}

/** `Tx` and `Executor` stay as names for "the executor in use": always `db`, which follows the open transaction. */
export type Tx = Db;
export type Executor = Db;

export * from "./schema.ts";
