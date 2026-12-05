// Draws the link-preview share images used by worker/server/preview.ts:
//
//   public/img/og-invite.jpg    invite links (/join/<token>)
//   public/img/og-receipt.jpg   receipt links (/verify/<code>)
//
// 1200×630 JPEG, the size WhatsApp, Telegram, Slack and X show as a large card, kept well under WhatsApp's ~300 KB
// limit. The pictures are plain SVG built here (same colours as the app icon and public/img/og.jpg) and rasterised
// with `rsvg-convert` and ImageMagick's `convert`, which must be installed. Only needed when the design changes; the
// JPEGs are committed.
//
//   node scripts/og-images.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const icon = readFileSync(join(root, "public", "icons", "icon.svg"), "utf8")
  .replace(/<title>[^<]*<\/title>/, "")
  // Unique gradient ids, so the nested icon can't clash with the page's own.
  .replace(/id="(\w+)"/g, 'id="icon-$1"')
  .replace(/url\(#(\w+)\)/g, "url(#icon-$1)");

const FONT = "DejaVu Sans, Inter, sans-serif";

/** A QR-looking pattern (finder squares plus seeded noise). Decorative only: it encodes nothing. */
function fakeQr(x, y, size, seed, color = "#141026") {
  const n = 25;
  const cell = size / n;
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const inFinder = (r, c) =>
    (r < 8 && c < 8) || (r < 8 && c >= n - 8) || (r >= n - 8 && c < 8);
  let d = "";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (!inFinder(r, c) && rnd() > 0.52) d += `M${c} ${r}h1v1h-1z`;
  const finder = (fr, fc) =>
    `<path d="M${fc} ${fr}h7v7h-7z M${fc + 1} ${fr + 1}v5h5v-5z" fill-rule="evenodd"/><rect x="${fc + 2}" y="${fr + 2}" width="3" height="3"/>`;
  return `<g transform="translate(${x} ${y}) scale(${cell})" fill="${color}" shape-rendering="crispEdges">
    <path d="${d}"/>${finder(0, 0)}${finder(0, n - 7)}${finder(n - 7, 0)}
  </g>`;
}

const sparkle = (x, y, r, color) =>
  `<path transform="translate(${x} ${y})" fill="${color}" d="M0 ${-r}C${r * 0.18} ${-r * 0.18} ${r * 0.18} ${-r * 0.18} ${r} 0C${r * 0.18} ${r * 0.18} ${r * 0.18} ${r * 0.18} 0 ${r}C${-r * 0.18} ${r * 0.18} ${-r * 0.18} ${r * 0.18} ${-r} 0C${-r * 0.18} ${-r * 0.18} ${-r * 0.18} ${-r * 0.18} 0 ${-r}z"/>`;

/** The shared frame: background, glow, icon, headline, subline, note. `art` is the right-hand illustration. */
function card({ headline, subline, note, art }) {
  const noteLines = note
    .map(
      (l, i) =>
        `<text x="80" y="${470 + i * 34}" font-size="25" fill="#e9e2ff" opacity="0.92">${l}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="${FONT}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3d3f74"/>
      <stop offset="0.45" stop-color="#47288a"/>
      <stop offset="0.8" stop-color="#6b3b93"/>
      <stop offset="1" stop-color="#f08a72"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.18" cy="0.05" r="0.6">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#8f6ad6" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#8f6ad6" stop-opacity="0"/>
    </radialGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="150%">
      <feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#12062f" flood-opacity="0.45"/>
    </filter>
    <linearGradient id="btn" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#4b2c8f"/>
      <stop offset="1" stop-color="#7a4fd0"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>
  <circle cx="900" cy="330" r="330" fill="url(#halo)"/>
  <circle cx="1130" cy="640" r="260" fill="#ffffff" opacity="0.05"/>
  <svg x="80" y="78" width="120" height="120" viewBox="0 0 512 512">${icon.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")}</svg>
  <text x="76" y="318" font-size="74" font-weight="bold" fill="#ffffff" letter-spacing="-1">${headline}</text>
  <text x="80" y="388" font-size="40" font-weight="bold" fill="#ffffff">${subline}</text>
  ${noteLines}
  <rect x="80" y="545" width="300" height="2" fill="#ffffff" opacity="0.35"/>
  ${sparkle(640, 120, 14, "#ffc46b")}
  ${sparkle(1135, 250, 11, "#c9a8ff")}
  ${sparkle(625, 470, 10, "#ff9a7d")}
  ${art}
</svg>`;
}

const invite = card({
  headline: "You’re invited",
  subline: "Join your landlord on pOS",
  note: [
    "Open the link or scan the QR code,",
    "then enter the 6-digit PIN you were given.",
  ],
  art: `
  <g filter="url(#shadow)">
    <rect x="720" y="70" width="380" height="500" rx="44" fill="#ffffff"/>
  </g>
  <rect x="720" y="70" width="380" height="500" rx="44" fill="none" stroke="#ece6fb" stroke-width="2"/>
  <rect x="852" y="96" width="116" height="30" rx="15" fill="#efe8ff"/>
  <text x="910" y="117" font-size="16" font-weight="bold" fill="#4b2c8f" text-anchor="middle" letter-spacing="2">INVITE</text>
  <rect x="790" y="146" width="240" height="240" rx="22" fill="#f6f3ff"/>
  ${fakeQr(805, 161, 210, 20261127)}
  <g transform="translate(888 239)">
    <rect width="44" height="44" rx="12" fill="#ffffff"/>
    <svg x="5" y="5" width="34" height="34" viewBox="0 0 512 512">${icon
      .replace(/^<svg[^>]*>/, "")
      .replace(/<\/svg>\s*$/, "")
      .replace(/icon-/g, "qr-icon-")}</svg>
  </g>
  <text x="910" y="424" font-size="19" fill="#6e6e73" text-anchor="middle">Your PIN</text>
  ${[0, 1, 2, 3, 4, 5]
    .map((i) => {
      const x = 773 + i * 47 + (i > 2 ? 10 : 0);
      return `<rect x="${x}" y="440" width="38" height="48" rx="10" fill="#f2f2f7" stroke="#dcd4f4" stroke-width="2"/><circle cx="${x + 19}" cy="464" r="6" fill="#4b2c8f"/>`;
    })
    .join("")}
  <rect x="770" y="506" width="280" height="44" rx="22" fill="url(#btn)"/>
  <text x="910" y="535" font-size="19" font-weight="bold" fill="#ffffff" text-anchor="middle">Join pOS</text>
  <g transform="translate(1062 58)">
    <circle r="40" fill="#25d366" stroke="#ffffff" stroke-width="7"/>
    <path d="M-16 -2l11 11 22-24" fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`,
});

/** Paper outline with zig-zag top and bottom edges (as on the receipt image the app shares). */
function paper(x, y, w, h) {
  const tooth = 12;
  const n = Math.round(w / (tooth * 2));
  const step = w / n;
  let d = `M${x} ${y + tooth}`;
  for (let i = 0; i < n; i++)
    d += `L${x + i * step + step / 2} ${y}L${x + (i + 1) * step} ${y + tooth}`;
  d += `L${x + w} ${y + h - tooth}`;
  for (let i = n; i > 0; i--)
    d += `L${x + i * step - step / 2} ${y + h}L${x + (i - 1) * step} ${y + h - tooth}`;
  return `${d}Z`;
}

const receipt = card({
  headline: "Rent receipt",
  subline: "Verified with pOS",
  note: [
    "Every pOS receipt carries a QR code that",
    "checks it against the landlord’s ledger.",
  ],
  art: `
  <g transform="rotate(4 905 320)">
    <g filter="url(#shadow)"><path d="${paper(720, 64, 370, 520)}" fill="#ffffff"/></g>
    <text x="760" y="124" font-size="17" font-weight="bold" fill="#6e6e73" letter-spacing="2">RENT RECEIPT</text>
    <rect x="980" y="108" width="70" height="18" rx="9" fill="#ece8f7"/>
    <line x1="745" y1="152" x2="1065" y2="152" stroke="#d6d6dc" stroke-width="2" stroke-dasharray="7 7"/>
    <rect x="800" y="182" width="210" height="34" rx="10" fill="#1c1b2b"/>
    <rect x="845" y="232" width="120" height="14" rx="7" fill="#d9d4ea"/>
    <rect x="852" y="266" width="106" height="38" rx="19" fill="#e6f6ea" stroke="#18772f" stroke-width="2.5"/>
    <text x="905" y="292" font-size="19" font-weight="bold" fill="#18772f" text-anchor="middle" letter-spacing="3">PAID</text>
    <line x1="745" y1="330" x2="1065" y2="330" stroke="#d6d6dc" stroke-width="2" stroke-dasharray="7 7"/>
    ${[0, 1, 2]
      .map(
        (i) =>
          `<rect x="760" y="${356 + i * 34}" width="${[110, 90, 120][i]}" height="13" rx="6.5" fill="#e3e0ea"/><rect x="${1050 - [130, 100, 115][i]}" y="${356 + i * 34}" width="${[130, 100, 115][i]}" height="13" rx="6.5" fill="#c9c3dc"/>`,
      )
      .join("")}
    <line x1="745" y1="466" x2="1065" y2="466" stroke="#d6d6dc" stroke-width="2" stroke-dasharray="7 7"/>
    <rect x="760" y="490" width="150" height="14" rx="7" fill="#1c1b2b" opacity="0.8"/>
    <rect x="760" y="516" width="120" height="12" rx="6" fill="#d9d4ea"/>
    ${fakeQr(964, 482, 82, 7713)}
  </g>
  <g transform="translate(1080 470)">
    <circle r="58" fill="#1f9d4c" stroke="#ffffff" stroke-width="9"/>
    <path d="M-24 0l16 16 32-34" fill="none" stroke="#ffffff" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`,
});

const tmp = mkdtempSync(join(tmpdir(), "pos-og-"));
try {
  for (const [name, svg] of [
    ["og-invite", invite],
    ["og-receipt", receipt],
  ]) {
    const svgPath = join(tmp, `${name}.svg`);
    const pngPath = join(tmp, `${name}.png`);
    const out = join(root, "public", "img", `${name}.jpg`);
    writeFileSync(svgPath, svg);
    execFileSync("rsvg-convert", [
      "-w",
      "1200",
      "-h",
      "630",
      "-o",
      pngPath,
      svgPath,
    ]);
    execFileSync("convert", [
      pngPath,
      "-strip",
      "-interlace",
      "JPEG",
      "-sampling-factor",
      "4:2:0",
      "-quality",
      "86",
      out,
    ]);
    console.log(`wrote public/img/${name}.jpg`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
