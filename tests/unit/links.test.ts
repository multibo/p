/**
 * WhatsApp, tel and UPI links (src/lib/links.ts) and the phone label. Every shape an Indian mobile number may be stored
 * in (9876543210, 09876543210, +919876543210, 919876543210, with spaces or Hindi digits) gives the same link, and the
 * UPI ID that goes into upi:// links is clean and encoded.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { telLink, upiLink, whatsappLink } from "../../src/lib/links.ts";
import { phoneLabel } from "../../src/lib/format.ts";

const wa = (p: string) => whatsappLink(p, "hi").split("?")[0];

test("every stored shape of an Indian mobile gives the same WhatsApp, tel and label", () => {
  for (const p of [
    "9876543210",
    "09876543210",
    "+919876543210",
    "919876543210",
    "+91 98765 43210",
    "+91+919876543210", // a doubled country code
    "0091 98765 43210",
    "९८७६५४३२१०",
  ]) {
    assert.equal(wa(p), "https://wa.me/919876543210", p);
    assert.equal(telLink(p), "tel:+919876543210", p);
    assert.equal(phoneLabel(p), "+91 98765 43210", p);
  }
});

test("foreign numbers keep their country code", () => {
  assert.equal(wa("+14155552671"), "https://wa.me/14155552671");
  assert.equal(telLink("+1 415 555 2671"), "tel:+14155552671");
});

const params = (link: string) =>
  new URLSearchParams(link.slice("upi://pay?".length));

test("a UPI ID typed with spaces or capitals goes into the link as a clean VPA", () => {
  const q = params(upiLink({ upiId: " Asha.Verma@OKSBI ", name: "Asha" }));
  assert.equal(q.get("pa"), "asha.verma@oksbi");
});

test("& and ? in any field can't add or change link parameters", () => {
  const link = upiLink({
    upiId: "a@b&am=1",
    name: "A&B?pa=evil@x",
    amount: 10,
    note: "Rent & more?am=1",
  });
  const q = params(link);
  assert.equal(q.getAll("pa").length, 1);
  assert.equal(q.getAll("am").length, 1);
  assert.equal(q.get("am"), "10");
  assert.equal(q.get("pn"), "A&B?pa=evil@x");
});
