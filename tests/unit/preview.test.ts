/**
 * Link previews (worker/server/preview.ts): which paths get one, how the tags are rewritten, and that the page
 * security headers set by the function match the `/(.*)` rule in vercel-headers.json (static files get theirs from
 * that file through the build output's routes; the function sets its own, so the two lists must be kept in step).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APP_PREVIEW,
  applyPreview,
  isPreviewPath,
  PAGE_HEADERS,
  previewFor,
  SHARE_IMAGES,
} from "../../worker/server/preview.ts";

const root = join(import.meta.dirname, "../..");

/** The headers of one `source` rule in vercel-headers.json. */
function headersRule(path: string): Record<string, string> {
  const rules = JSON.parse(
    readFileSync(join(root, "vercel-headers.json"), "utf8"),
  ) as {
    source: string;
    headers: { key: string; value: string }[];
  }[];
  const rule = rules.find((r) => r.source === path);
  assert.ok(rule, `no ${path} rule`);
  return Object.fromEntries(rule.headers.map((h) => [h.key, h.value]));
}

test("page security headers match the /(.*) rule in vercel-headers.json", () => {
  assert.deepEqual(headersRule("/(.*)"), PAGE_HEADERS);
});

test("every preview path and the API run the function (scripts/vercel-output.mjs)", async () => {
  const { FUNCTION_ROUTES } = (await import(
    join(root, "scripts/vercel-output.mjs")
  )) as {
    FUNCTION_ROUTES: string[];
  };
  const runsFunction = (p: string) =>
    FUNCTION_ROUTES.some((src) => new RegExp(src).test(p));
  for (const p of [
    "/",
    "/join/abc",
    "/verify/1a-AbcD12",
    "/u/xyz",
    "/u/xyz/",
    "/api/me",
    "/api/cron/daily",
  ])
    assert.ok(runsFunction(p), p);
  for (const p of [
    "/assets/index.js",
    "/settings",
    "/join",
    "/img/og.jpg",
    "/sw.js",
  ])
    assert.ok(!runsFunction(p), p);
});

test("only the app root and single-segment join, verify and unit links get a preview", () => {
  for (const p of [
    "/",
    "/join/abcdefgh123",
    "/verify/1a-AbcD12",
    "/u/xyz",
    "/u/xyz/",
  ])
    assert.ok(isPreviewPath(p), p);
  for (const p of [
    "/api/me",
    "/join",
    "/join/",
    "/join/a/b",
    "/settings",
    "/verify",
  ])
    assert.ok(!isPreviewPath(p), p);
});

test("the app root and unit links never need the database", async () => {
  assert.deepEqual(await previewFor("/"), APP_PREVIEW);
  assert.deepEqual(await previewFor("/settings"), APP_PREVIEW);
  const unit = await previewFor("/u/some-code");
  assert.match(unit.title, /Unit QR code/);
  assert.equal(unit.image, SHARE_IMAGES.app);
});

test("a broken percent-encoding falls back to the app card instead of throwing", async () => {
  assert.deepEqual(await previewFor("/join/%E0%A4"), APP_PREVIEW);
});

test("the tags are replaced once, escaped and made absolute", () => {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const out = applyPreview(
    html,
    {
      title: `Asha & "Co" <invite>`,
      description: "x".repeat(300),
      image: "/img/og-invite.jpg",
      imageAlt: "Card",
    },
    "https://pos.example.in",
    "https://pos.example.in/join/abc",
  );
  assert.equal(out.match(/<title>/g)?.length, 1);
  assert.equal(out.match(/property="og:title"/g)?.length, 1);
  assert.equal(out.match(/property="og:image"/g)?.length, 1);
  assert.equal(out.match(/name="description"/g)?.length, 1);
  assert.match(out, /<title>Asha &amp; &quot;Co&quot; &lt;invite&gt;<\/title>/);
  assert.match(
    out,
    /property="og:image" content="https:\/\/pos\.example\.in\/img\/og-invite\.jpg"/,
  );
  assert.match(out, /property="og:image:secure_url"/);
  assert.match(
    out,
    /property="og:url" content="https:\/\/pos\.example\.in\/join\/abc"/,
  );
  const description =
    /name="description" content="([^"]*)"/.exec(out)?.[1] ?? "";
  assert.ok(description.length <= 240 && description.endsWith("…"));
  // Everything else in the page (the app's scripts and the launch screen) is left alone.
  assert.match(out, /<script type="module" src="\/src\/main\.tsx"><\/script>/);
  assert.match(out, /class="splash"/);
});

test("an http origin gets no og:image:secure_url tag", () => {
  const out = applyPreview(
    "<html><head></head></html>",
    APP_PREVIEW,
    "http://localhost:8787",
    "http://localhost:8787/",
  );
  assert.doesNotMatch(out, /secure_url/);
  assert.match(out, /content="http:\/\/localhost:8787\/img\/og\.jpg"/);
});
