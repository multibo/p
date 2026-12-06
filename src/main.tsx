import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { warmApi } from "./lib/api";
import { applyPerf } from "./lib/ui/perf";
import { applyDisplay } from "./lib/ui/display";
import { initKeyboard } from "./lib/ui/keyboard";
import { loadDictionary, setDictionaryLoader } from "./lib/i18n";
import { initSounds } from "./lib/ui/sound";
import { initPointerGlow } from "./lib/ui/fx";
import { initChrome } from "./lib/ui/chrome";
import { initTouchPress } from "./lib/ui/motion";
import { startAppUpdates } from "./lib/sync/appUpdate";
import "./styles/global.css";

applyPerf();
applyDisplay();
initKeyboard();
initSounds();
initPointerGlow();
initChrome();
initTouchPress();
// Start waking the API now so its cold start overlaps with the app starting, not with the first request.
warmApi();

// Hindi is a separate chunk that only Hindi users download (lib/i18n.ts).
setDictionaryLoader(() =>
  import("./i18n/hi.json").then((m) => m.default as Record<string, string>),
);

function render() {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
// English renders at once; a remembered Hindi waits for its strings so the first screen is already in Hindi.
void loadDictionary().then(render, render);

// Service worker and quiet background updates (lib/sync/appUpdate.ts).
startAppUpdates();
