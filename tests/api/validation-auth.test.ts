/**
 * Sign-up email and password. An email is stored trimmed and lower case, must be a
 * real address (never cut short, and invisible characters are refused rather than removed, because the login key is
 * salted with the address as typed). A password has 8 to 256 characters counted as people see them (an emoji is one),
 * can't be only spaces, and a long one is refused instead of being silently cut to a different password.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp, type TestApp } from "../helpers/app.ts";
import {
  EMAIL_INVALID,
  PASSWORD_BLANK,
  PASSWORD_LONG,
  PASSWORD_SHORT,
} from "../../shared/validate.ts";

let app: TestApp;
let ipN = 0;

before(async () => {
  app = await startApp();
});
after(async () => {
  await app?.close();
});

/** Each call comes from its own address, so the sign-up rate limit (10 an hour per address) never gets in the way. */
const from = () => ({ "x-real-ip": `10.9.0.${++ipN}` });
const signUp = (email: unknown, password: unknown, name: unknown = "Asha") =>
  app.call(null, "POST", "/api/auth/signup", { email, password, name }, from());
const signIn = (email: string, password: string) =>
  app.call(null, "POST", "/api/auth/signin", { email, password }, from());
const users = async (email: string) =>
  (
    await app.sql<{ n: number }>(
      "select count(*)::int as n from users where lower(email) = lower(?)",
      email.trim(),
    )
  )[0].n;

test("an email is stored trimmed and in lower case, and signing in accepts it typed either way", async () => {
  const r = await signUp("  Asha.Verma@Example.IN ", "first-password");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.email, "asha.verma@example.in");
  const [row] = await app.sql<{ email: string }>(
    "select email from users where id = ?",
    r.body.user.id,
  );
  assert.equal(row.email, "asha.verma@example.in");
  assert.equal((await signIn("ASHA.VERMA@example.in", "first-password")).status, 200);
  assert.equal((await signIn(" asha.verma@example.in ", "first-password")).status, 200);
});

test("the same email in another case is the same account", async () => {
  assert.equal((await signUp("meera@example.in", "first-password")).status, 200);
  const again = await signUp("MEERA@Example.in", "other-password");
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "user_exists");
  assert.equal(await users("meera@example.in"), 1);
});

test("addresses that aren't real email addresses are refused and create nothing", async () => {
  const bad = [
    "",
    "   ",
    "asha",
    "asha@",
    "@example.in",
    "asha@example",
    "asha@@example.in",
    "asha verma@example.in",
    "asha@exa mple.in",
    "asha..verma@example.in",
    ".asha@example.in",
    "asha@-example.in",
    "asha@example.in.",
    "asha\u200B@example.in",
    "asha@exam\u200Bple.in",
    `${"a".repeat(65)}@example.in`,
    // Every part is allowed, but the whole address is over 254 characters.
    `asha@${"d".repeat(63)}.${"e".repeat(63)}.${"f".repeat(63)}.${"g".repeat(63)}.in`,
  ];
  for (const email of bad) {
    const r = await signUp(email, "first-password");
    assert.equal(r.status, 400, JSON.stringify(email));
    assert.equal(r.body.error, EMAIL_INVALID, JSON.stringify(email));
    assert.equal(await users(email), 0, JSON.stringify(email));
  }
  for (const email of [42, null, ["a@b.in"]]) {
    const r = await signUp(email, "first-password");
    assert.equal(r.status, 400, JSON.stringify(email));
  }
});

test("a long but valid address is kept whole, never cut short", async () => {
  const email = `${"l".repeat(64)}@${"d".repeat(60)}.example.in`;
  const r = await signUp(email, "first-password");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.email, email);
});

test("a name is needed, and is stored as one clean line", async () => {
  const blank = await signUp("noname@example.in", "first-password", " \u200B ");
  assert.equal(blank.status, 400);
  assert.equal(blank.body.error, "Enter your name.");
  const r = await signUp("named@example.in", "first-password", "  Asha\u0000 \n Verma ");
  assert.equal(r.status, 200);
  assert.equal(r.body.user.name, "Asha Verma");
});

test("short, blank-only and over-long passwords are refused with the reason", async () => {
  const cases: [string, string][] = [
    ["short", PASSWORD_SHORT],
    ["1234567", PASSWORD_SHORT],
    ["😀😀😀😀", PASSWORD_SHORT], // 8 UTF-16 units but only 4 characters
    [" ".repeat(12), PASSWORD_BLANK],
    ["x".repeat(257), PASSWORD_LONG],
  ];
  for (const [password, error] of cases) {
    const r = await signUp(`pw${++ipN}@example.in`, password);
    assert.equal(r.status, 400, JSON.stringify(password.slice(0, 20)));
    assert.equal(r.body.error, error);
    assert.equal(r.body.code, "weak_password");
  }
  assert.equal((await signUp("nopw@example.in", undefined)).status, 400);
});

test("a 256-character password is accepted whole: a shorter prefix of it doesn't sign in", async () => {
  const password = `${"p".repeat(250)}-end!!`;
  assert.equal(password.length, 256);
  assert.equal((await signUp("long@example.in", password)).status, 200);
  assert.equal((await signIn("long@example.in", password)).status, 200);
  assert.equal((await signIn("long@example.in", password.slice(0, 255))).status, 400);
});

test("passwords in emoji or Hindi are fine", async () => {
  assert.equal((await signUp("emoji@example.in", "😀😁😂🤣😃😄😅😆")).status, 200);
  assert.equal((await signIn("emoji@example.in", "😀😁😂🤣😃😄😅😆")).status, 200);
  assert.equal((await signUp("hindi@example.in", "पासवर्डपासवर्ड")).status, 200);
});

test("changing the password follows the same rules", async () => {
  const r = await signUp("change@example.in", "first-password");
  assert.equal(r.status, 200);
  const token = app.sessionToken(r);
  const change = (password: string) =>
    app.call(token, "POST", "/api/account/password", {
      current: "first-password",
      password,
    });
  for (const [password, error] of [
    ["short", PASSWORD_SHORT],
    [" ".repeat(10), PASSWORD_BLANK],
    ["y".repeat(300), PASSWORD_LONG],
  ] as const) {
    const res = await change(password);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, error);
  }
  assert.equal((await signIn("change@example.in", "first-password")).status, 200);
});
