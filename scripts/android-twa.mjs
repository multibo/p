// Writes the Play Store app's configuration (android/twa-manifest.json, read by Bubblewrap) and the Digital Asset
// Links file that lets it open pOS full screen (public/.well-known/assetlinks.json). See android/README.md.
//
//   APP_URL=https://pos.example.com npm run android:config
//   APP_URL=… ANDROID_SHA256=AB:CD:… npm run android:config      also writes assetlinks.json
//
// Why a native wrapper: the app installed from Chrome gets one navigation-bar colour, fixed at install time from the
// web manifest, so under the dark theme it stays a light strip. A Trusted Web Activity has a light and a dark colour
// for both system bars and Android switches between them with the phone's theme.
//
// Safe to re-run: an existing android/twa-manifest.json (made by `bubblewrap init`) keeps its other settings
// (signing key, version code, package name) and only gets the colours, URLs and features below.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = join(root, "android", "twa-manifest.json");

/** The page backgrounds (--bg in src/styles/base.css), so the bars blend into the app in both themes. */
export const BAR_COLORS = {
  light: "#F2F2F7",
  dark: "#000000",
};

const fail = (msg) => {
  console.error(`android:config: ${msg}`);
  process.exit(1);
};

let origin;
try {
  origin = new URL((process.env.APP_URL || "").trim()).origin;
} catch {
  fail(
    "set APP_URL to the app's address, e.g. APP_URL=https://pos.example.com",
  );
}
const host = new URL(origin).host;
const packageId =
  (process.env.ANDROID_PACKAGE || "").trim() ||
  `app.pos.${host.split(".")[0].replace(/\W/g, "")}.twa`;

const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const existing = existsSync(out) ? JSON.parse(await readFile(out, "utf8")) : {};

const twa = {
  packageId,
  host,
  name: "pOS",
  launcherName: "pOS",
  display: "standalone",
  orientation: "portrait",
  startUrl: "/?source=twa",
  webManifestUrl: `${origin}/manifest.webmanifest`,
  iconUrl: `${origin}/icons/icon-512.png`,
  maskableIconUrl: `${origin}/icons/maskable-512.png`,
  monochromeIconUrl: `${origin}/icons/monochrome-512.png`,
  appVersionCode: 1,
  signingKey: { path: "./android.keystore", alias: "pos" },
  fallbackType: "customtabs",
  enableNotifications: true,
  enableSiteSettingsShortcut: true,
  isChromeOSOnly: false,
  minSdkVersion: 21,
  ...existing,
  // Always set: these are why the wrapper exists.
  appVersionName: pkg.version,
  host,
  themeColor: BAR_COLORS.light,
  themeColorDark: BAR_COLORS.dark,
  navigationColor: BAR_COLORS.light,
  navigationColorDark: BAR_COLORS.dark,
  navigationDividerColor: BAR_COLORS.light,
  navigationDividerColorDark: BAR_COLORS.dark,
  backgroundColor: BAR_COLORS.light,
  startUrl: "/?source=twa",
  shareTarget: {
    action: "/share-target",
    method: "POST",
    enctype: "multipart/form-data",
    params: {
      title: "title",
      text: "text",
      files: [{ name: "file", accept: ["image/*"] }],
    },
  },
  shortcuts: [
    {
      name: "Scan a payment",
      shortName: "Scan",
      url: "/scan",
      chosenIconUrl: `${origin}/icons/icon-192.png`,
    },
    {
      name: "Rent",
      shortName: "Rent",
      url: "/rent",
      chosenIconUrl: `${origin}/icons/icon-192.png`,
    },
  ],
};

await mkdir(join(root, "android"), { recursive: true });
await writeFile(out, `${JSON.stringify(twa, null, 2)}\n`);
console.log(`wrote android/twa-manifest.json (${packageId} → ${host})`);

const sha = (process.env.ANDROID_SHA256 || "").trim().toUpperCase();
if (sha) {
  if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(sha))
    fail("ANDROID_SHA256 must look like AB:CD:… (32 pairs)");
  const links = [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: twa.packageId,
        sha256_cert_fingerprints: [sha],
      },
    },
  ];
  await mkdir(join(root, "public", ".well-known"), { recursive: true });
  await writeFile(
    join(root, "public", ".well-known", "assetlinks.json"),
    `${JSON.stringify(links, null, 2)}\n`,
  );
  console.log("wrote public/.well-known/assetlinks.json");
}
