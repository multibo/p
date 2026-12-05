/**
 * Route-test harness: runs the real Hono API (`worker/server/routes.ts`) in Node against a throwaway Postgres
 * (PGlite behind its wire protocol, tests/helpers/pg.ts), through the same postgres.js driver production uses, with
 * every migration in `supabase/migrations/` applied. Each test file gets its own database, so it starts empty.
 * Nothing leaves the machine. Not named *.test.ts, so `npm test` only runs it through the route tests.
 */
import { setBindings } from "../../worker/server/core/bindings.ts";
import { sha256 } from "../../worker/server/core/password.ts";
import { closeDb, setClient } from "../../worker/db/index.ts";
import { startLocalPg } from "./pg.ts";

interface TestUser {
  id: string;
  email: string;
  name: string;
}

export interface Client {
  get: (path: string) => Promise<Res>;
  post: (path: string, body?: unknown) => Promise<Res>;
  patch: (path: string, body?: unknown) => Promise<Res>;
  del: (path: string) => Promise<Res>;
  upload: (path: string, bytes: Uint8Array, type: string) => Promise<Res>;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Res {
  status: number;
  body: any;
  headers: Headers;
}

/** `?` placeholders (outside quotes) become `$1`, `$2`... so tests can keep writing `where id = ?`. */
function numbered(query: string): string {
  let out = "";
  let n = 0;
  let quote: string | null = null;
  for (const ch of query) {
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === "?") out += `$${++n}`;
    else out += ch;
  }
  return out;
}

export async function startApp() {
  const pg = await startLocalPg();
  setClient(pg.sql);
  setBindings({
    CRON_SECRET: "test-cron-secret",
    SIGNING_SECRET: "test-signing-secret",
  });

  const { default: api } = await import("../../worker/server/routes.ts");

  /** Runs SQL straight against the database and returns the rows (`?` placeholders). */
  async function sql<T = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Promise<T[]> {
    const rows = await pg.sql.unsafe(numbered(query), params as never[]);
    return [...rows] as unknown as T[];
  }
  /** Runs one statement (or a multi-statement script when there are no parameters). */
  async function run(query: string, ...params: unknown[]) {
    if (params.length) await pg.sql.unsafe(numbered(query), params as never[]);
    else await pg.sql.unsafe(query);
  }

  async function call(
    token: string | null,
    method: string,
    path: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ): Promise<Res> {
    const headers: Record<string, string> = { "x-pos-client": "1", ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await api.request(path, { method, headers, body: payload });
    const type = res.headers.get("content-type") ?? "";
    const parsed = type.includes("json")
      ? await res.json()
      : type.includes("pdf")
        ? new Uint8Array(await res.arrayBuffer())
        : await res.text();
    return { status: res.status, body: parsed, headers: res.headers };
  }

  /**
   * Creates an account (no password needed in tests) with a live session and returns an API client that sends the
   * session token as a bearer token. The account is written before the client's first request goes out.
   */
  function signIn(user: TestUser): Client {
    const token = `token-${user.id}-${crypto.randomUUID()}`;
    const ready = (async () => {
      const now = new Date();
      await sql(
        "insert into users (id, email, name, password_hash, created_at, password_changed_at) values (?, ?, ?, 'p2$test', ?, ?) on conflict do nothing",
        user.id,
        user.email,
        user.name,
        now,
        now,
      );
      await sql(
        "insert into sessions (token_hash, user_id, created_at, expires_at, seen_at) values (?, ?, ?, ?, ?)",
        await sha256(token),
        user.id,
        now,
        new Date(now.getTime() + 86_400_000),
        now,
      );
    })();
    const send = async (method: string, p: string, b?: unknown) => {
      await ready;
      return call(token, method, p, b);
    };
    return {
      get: (p) => send("GET", p),
      post: (p, b) => send("POST", p, b ?? {}),
      patch: (p, b) => send("PATCH", p, b ?? {}),
      del: (p) => send("DELETE", p),
      upload: (p, bytes, type) => {
        const form = new FormData();
        form.set("file", new File([new Uint8Array(bytes)], "photo", { type }));
        return send("POST", p, form);
      },
    };
  }

  async function close() {
    setClient(null);
    await closeDb().catch(() => {});
    await pg.stop();
  }

  /** The raw session token from a response's Set-Cookie (sign up, sign in, password change, reset). */
  function sessionToken(res: Res): string {
    const m = /(?:^|[\s,])(?:__Host-)?pos_session=([^;]+)/.exec(
      res.headers.get("set-cookie") ?? "",
    );
    if (!m) throw new Error("no session cookie in the response");
    return decodeURIComponent(m[1]);
  }

  return { api, pg, sql, run, call, signIn, sessionToken, close };
}
export type TestApp = Awaited<ReturnType<typeof startApp>>;
