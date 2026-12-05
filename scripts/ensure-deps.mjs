// Runs before `npm run build` (the `prebuild` script). Build environments that start from a clean checkout and run
// the build command without installing first fail with "vite: not found"; this installs the locked dependencies
// (dev ones included: vite is one) in that case only. Anywhere they are already installed it does nothing.
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const vite = join(root, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");

if (!existsSync(vite)) {
  console.log("Dependencies are missing: running npm ci");
  execSync("npm ci --include=dev --no-audit --no-fund", { cwd: root, stdio: "inherit" });
}
