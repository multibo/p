import { env } from "./bindings.ts";

/*
 * Optional outgoing email through Resend's HTTP API (RESEND_API_KEY), sent from EMAIL_FROM (an address on a domain
 * verified in Resend). Used only for "Forgot password?". Without it, owners make reset links for their staff and
 * tenants from the app instead.
 */

export const mailConfigured = () =>
  !!env("RESEND_API_KEY") && !!env("EMAIL_FROM");

const header = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export async function sendMail(m: {
  to: string;
  subject: string;
  text: string;
}) {
  const key = env("RESEND_API_KEY");
  const from = env("EMAIL_FROM");
  if (!key || !from)
    throw new Error("Email isn't configured (RESEND_API_KEY and EMAIL_FROM).");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [m.to],
      subject: header(m.subject),
      text: m.text,
    }),
  });
  if (!res.ok)
    throw new Error(
      `Email failed: ${res.status} ${(await res.text()).slice(0, 200)}`,
    );
}
