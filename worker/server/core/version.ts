/**
 * The app version (package.json `version`), bundled into the function at build time. Reported by /api/health so a
 * deploy can be checked against the release it should be running (npm run smoke prints it).
 */
import pkg from "../../../package.json" with { type: "json" };

export const APP_VERSION: string = pkg.version;
