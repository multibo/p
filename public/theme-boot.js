/*
 * Runs before the first paint (a classic, blocking <script> in index.html's <head>). The app's CSP is
 * `script-src 'self'`, so this has to be a file, not an inline script.
 *
 * Without it a cold launch of the installed app paints the phone's theme (the launch screen and the status bar
 * colour) until the React bundle loads and src/lib/ui/display.ts applies the theme saved in Settings, so someone
 * who chose Dark on a light phone (or the other way round) saw a flash of the wrong colours.
 *
 * It does what applyDisplay() and syncSystemBars() do later, from the same saved preference (`pos.display`):
 *   - data-theme on <html>, which the CSS and the launch screen follow
 *   - <meta name="color-scheme">, so native controls and the system's bar icons follow the chosen theme
 *   - one <meta name="theme-color"> in the page background of the theme in use (no `media`, so the phone's setting
 *     can't override the choice made in the app)
 *
 * The two colours must match `--bg` in src/styles/base.css (light #f2f2f7, dark #000000) and BAR_COLORS in
 * scripts/android-twa.mjs. syncSystemBars() reads the real `--bg` once the stylesheet is in, so a mismatch
 * would only show for the first moments.
 */
(function () {
  try {
    var root = document.documentElement;
    var pref = "auto";
    try {
      var saved = JSON.parse(localStorage.getItem("pos.display") || "{}");
      if (saved && (saved.theme === "light" || saved.theme === "dark"))
        pref = saved.theme;
    } catch (e) {
      /* storage blocked or unreadable: follow the phone */
    }

    var dark =
      pref === "dark" ||
      (pref === "auto" &&
        window.matchMedia &&
        matchMedia("(prefers-color-scheme: dark)").matches);

    if (pref !== "auto") root.setAttribute("data-theme", pref);

    var scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme)
      scheme.setAttribute("content", pref === "auto" ? "light dark" : pref);

    var bg = dark ? "#000000" : "#f2f2f7";
    var tags = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < tags.length; i++) {
      if (i > 0) {
        tags[i].parentNode.removeChild(tags[i]);
        continue;
      }
      tags[i].removeAttribute("media");
      tags[i].setAttribute("content", bg);
    }
  } catch (e) {
    /* never block the app: the bundle applies the same things a moment later */
  }
})();
