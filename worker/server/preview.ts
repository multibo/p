/**
 * Link previews for WhatsApp, Telegram, Slack, iMessage and friends.
 *
 * Link-preview crawlers don't run JavaScript, so the single-page app's index.html is all they ever see. For the links
 * people actually paste into chats, the Vercel function (worker/vercel.ts) serves index.html through `servePreview`, which swaps the generic Open Graph tags for ones that describe
 * that exact link:
 *
 *   /join/<token>   "Ramesh invited you to pOS": unit, property, PIN hint and expiry, with the invite share image
 *   /verify/<code>  "Genuine rent receipt · ₹15,000": month, premises, paid-on date, with the receipt share image
 *   /u/<code>       a generic "Unit QR code" card (a printed unit code reveals nothing to strangers)
 *   /               the app's own card, with an absolute image URL (WhatsApp ignores relative ones)
 *
 * The browser gets the very same app shell, so the app itself is unaffected. Any lookup error falls back to the
 * generic card instead of failing the page. Static headers (vercel.json `headers`) don't reach function responses, so the
 * page's security headers are set here (PAGE_HEADERS, kept identical to the `headers` in vercel.json by a unit test).
 */
import { eq } from "drizzle-orm";
import { db, documents, invites, properties, units } from "../db/index.ts";
import { env } from "./core/bindings.ts";
import { readCode } from "./core/codes.ts";
import { ownerProfile } from "./domain/data.ts";
import { receiptData } from "./pdf/documents.ts";

export interface Preview {
  title: string;
  description: string;
  /** Path of the share image under public/ (made absolute when the tags are written). */
  image: string;
  imageAlt: string;
}

/** Same values as the `/(.*)` block in the `headers` in vercel.json (tests/unit/preview.test.ts keeps them in step). */
export const PAGE_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy":
    "camera=(self), geolocation=(), microphone=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self' blob:",
};

/** Share images (1200×630 JPEG, well under WhatsApp's ~300 KB preview limit). */
export const SHARE_IMAGES = {
  app: "/img/og.jpg",
  invite: "/img/og-invite.jpg",
  receipt: "/img/og-receipt.jpg",
} as const;

export const APP_PREVIEW: Preview = {
  title: "pOS · Rent, tenants and UPI payments",
  description:
    "Track rent, confirm UPI payments, handle repairs and share receipts. For landlords, staff and tenants in India.",
  image: SHARE_IMAGES.app,
  imageAlt:
    "pOS app icon beside an apartment building and a phone showing rent paid",
};

const UNIT_PREVIEW: Preview = {
  title: "Unit QR code · pOS",
  description:
    "Opens this unit in pOS. The owner, their staff and the tenant who lives here see its details and can report a problem; anyone else sees nothing.",
  image: SHARE_IMAGES.app,
  imageAlt: APP_PREVIEW.imageAlt,
};

/** True for the paths whose page gets a link-specific preview (FUNCTION_ROUTES in scripts/vercel-output.mjs). */
export function isPreviewPath(pathname: string): boolean {
  return pathname === "/" || /^\/(join|verify|u)\/[^/]+\/?$/.test(pathname);
}

/* ---------- formatting (server side, English: crawlers send no language preference worth trusting) ---------- */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const monthName = (m: string) =>
  `${MONTHS[Number(m.slice(5, 7)) - 1] ?? ""} ${m.slice(0, 4)}`.trim();
const rupees = (n: number) => `₹${new Intl.NumberFormat("en-IN").format(n)}`;
const shortDate = (d: Date | string) =>
  new Date(d).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
const firstName = (s: string) => (s || "").trim().split(/[\s&]/)[0] ?? "";
const METHODS: Record<string, string> = {
  upi: "UPI",
  cash: "cash",
  bank: "bank transfer",
};

/* ---------- per-link previews ---------- */

const PIN_LIMIT = 5;

async function invitePreview(token: string): Promise<Preview> {
  const generic: Preview = {
    title: "You're invited to pOS",
    description:
      "Open the link and enter the 6-digit PIN your landlord gives you to join their workspace on pOS.",
    image: SHARE_IMAGES.invite,
    imageAlt: "A pOS invite card with a QR code and a PIN",
  };
  if (!/^[\w-]{8,128}$/.test(token)) return generic;
  const [inv] = await db
    .select()
    .from(invites)
    .where(eq(invites.token, token))
    .limit(1);
  if (!inv)
    return {
      ...generic,
      title: "This pOS invite link isn't valid",
      description: "Ask for a new invite link.",
    };
  const owner = await ownerProfile(inv.ownerId);
  const ownerName = (owner?.fullName ?? "").trim();
  let unitLabel = "";
  let propertyName = "";
  if (inv.unitId) {
    const [u] = await db.select().from(units).where(eq(units.id, inv.unitId));
    if (u) {
      unitLabel = u.label;
      const [p] = await db
        .select()
        .from(properties)
        .where(eq(properties.id, u.propertyId));
      propertyName = p?.name ?? "";
    }
  }
  const askOwner = `Ask ${firstName(ownerName) || "the owner"} to send a new invite link.`;
  if (inv.claimedBy || inv.claimedAt)
    return {
      ...generic,
      title: "This pOS invite has already been used",
      description: `If that was you, just sign in. If not, ${askOwner.charAt(0).toLowerCase()}${askOwner.slice(1)}`,
    };
  if (inv.expiresAt < new Date())
    return {
      ...generic,
      title: "This pOS invite has expired",
      description: askOwner,
    };
  if (inv.attempts >= PIN_LIMIT)
    return {
      ...generic,
      title: "This pOS invite is locked",
      description: `Too many wrong PINs. ${askOwner}`,
    };

  const who = ownerName || "Your landlord";
  const place = [unitLabel, propertyName].filter(Boolean).join(", ");
  const what =
    inv.role === "staff"
      ? `Staff invite${propertyName ? ` for ${propertyName}` : ""}. Handle maintenance requests and log expenses.`
      : `Tenant invite${place ? ` for ${place}` : ""}. See your rent, pay by UPI and raise repair requests.`;
  return {
    ...generic,
    title: `${who} invited you to pOS`,
    description: `${what} Ask ${firstName(ownerName) || "them"} for your 6-digit PIN · link expires ${shortDate(inv.expiresAt)}.`,
  };
}

async function receiptPreview(code: string): Promise<Preview> {
  const generic: Preview = {
    title: "Check a pOS rent receipt",
    description:
      "Open the link to check a rent receipt against the landlord's ledger.",
    image: SHARE_IMAGES.receipt,
    imageAlt: "A rent receipt with a green verified stamp and a QR code",
  };
  const id = await readCode("receipt", code);
  if (!id) return generic;
  const [d] = await db.select().from(documents).where(eq(documents.id, id));
  if (!d || d.kind !== "receipt" || !d.ownerId || !d.paymentId) return generic;
  const r = await receiptData(d.ownerId, d.paymentId);
  if (!r) return generic;
  const span =
    r.monthTo && r.monthTo !== r.month
      ? `${monthName(r.month)} – ${monthName(r.monthTo)}`
      : monthName(r.month);
  const place = [r.unitLabel, r.propertyName].filter(Boolean).join(", ");
  const parts = [
    `Receipt ${r.number} for ${span}`,
    place,
    `Paid ${shortDate(r.paidOn)}${METHODS[r.method] ? ` by ${METHODS[r.method]}` : ""}`,
    r.ownerName ? `Landlord ${r.ownerName.trim().slice(0, 80)}` : "",
  ].filter(Boolean);
  return {
    ...generic,
    title: r.voided
      ? `Voided rent receipt · ${rupees(r.amount)}`
      : `Genuine rent receipt · ${rupees(r.amount)}`,
    description: r.voided
      ? `${parts.join(" · ")}. This receipt was voided${r.voidedOn ? ` on ${shortDate(r.voidedOn)}` : ""}.`
      : `${parts.join(" · ")}. Tap to check it against the landlord's ledger.`,
  };
}

/** The preview for a page URL. Never throws: any lookup failure gives the generic card for that kind of link. */
export async function previewFor(pathname: string): Promise<Preview> {
  const m = /^\/(join|verify|u)\/([^/]+)\/?$/.exec(pathname);
  if (!m) return APP_PREVIEW;
  let key = "";
  try {
    key = decodeURIComponent(m[2]);
  } catch {
    return APP_PREVIEW;
  }
  try {
    if (m[1] === "join") return await invitePreview(key);
    if (m[1] === "verify") return await receiptPreview(key);
    return UNIT_PREVIEW;
  } catch (e) {
    console.error("link preview lookup failed", e);
    return m[1] === "join"
      ? {
          ...APP_PREVIEW,
          title: "You're invited to pOS",
          image: SHARE_IMAGES.invite,
        }
      : m[1] === "verify"
        ? {
            ...APP_PREVIEW,
            title: "Check a pOS rent receipt",
            image: SHARE_IMAGES.receipt,
          }
        : UNIT_PREVIEW;
  }
}

/* ---------- writing the tags ---------- */

const escapeAttr = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;

/**
 * Replaces the page title, description, Open Graph and Twitter tags in `html` with ones for `p`. Image and page URLs
 * are made absolute with `origin`, because WhatsApp drops previews whose image URL is relative.
 */
export function applyPreview(
  html: string,
  p: Preview,
  origin: string,
  pageUrl: string,
): string {
  const title = clip(p.title, 90);
  const description = clip(p.description, 240);
  const image = new URL(p.image, origin).toString();
  const tags = [
    `<title>${escapeAttr(title)}</title>`,
    `<meta name="description" content="${escapeAttr(description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="pOS" />`,
    `<meta property="og:locale" content="en_IN" />`,
    `<meta property="og:url" content="${escapeAttr(pageUrl)}" />`,
    `<meta property="og:title" content="${escapeAttr(title)}" />`,
    `<meta property="og:description" content="${escapeAttr(description)}" />`,
    `<meta property="og:image" content="${escapeAttr(image)}" />`,
    ...(image.startsWith("https:")
      ? [
          `<meta property="og:image:secure_url" content="${escapeAttr(image)}" />`,
        ]
      : []),
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapeAttr(p.imageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeAttr(title)}" />`,
    `<meta name="twitter:description" content="${escapeAttr(description)}" />`,
    `<meta name="twitter:image" content="${escapeAttr(image)}" />`,
  ].join("\n    ");
  const stripped = html
    .replace(/<title>[^<]*<\/title>\s*/i, "")
    .replace(
      /<meta\s+(?:property|name)="(?:og:[^"]*|twitter:[^"]*|description)"[^>]*>\s*/gi,
      "",
    );
  return stripped.replace(/<head>/i, `<head>\n    ${tags}`);
}

/** The public origin for absolute URLs: APP_URL when set (a custom domain), otherwise the request's own. */
function publicOrigin(requestUrl: URL): string {
  const configured = env("APP_URL");
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      /* unusable APP_URL: use the request origin */
    }
  }
  return requestUrl.origin;
}

/**
 * Serves the app shell (the built index.html, passed in by the caller) for a page request, with the link-specific
 * preview tags and the page security headers. Used by the Vercel function for `/`, `/join/*`, `/verify/*` and `/u/*`
 * (worker/vercel.ts), and by the local server (scripts/dev-api.mjs).
 */
export async function servePreview(
  request: Request,
  shellHtml: string | null,
): Promise<Response> {
  if (!shellHtml) return new Response("Not found", { status: 404 });
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Method not allowed", { status: 405 });

  const url = new URL(request.url);
  let html = shellHtml;
  try {
    const origin = publicOrigin(url);
    const preview = await previewFor(url.pathname);
    html = applyPreview(
      html,
      preview,
      origin,
      new URL(url.pathname, origin).toString(),
    );
  } catch (e) {
    console.error("link preview failed; serving the plain app shell", e);
  }

  const headers = new Headers();
  headers.set("content-type", "text/html; charset=utf-8");
  // Invite and receipt states change; the shell's scripts are content-hashed, so revalidating costs little.
  headers.set("cache-control", "no-cache");
  for (const [k, v] of Object.entries(PAGE_HEADERS)) headers.set(k, v);
  return new Response(request.method === "HEAD" ? null : html, {
    status: 200,
    headers,
  });
}
