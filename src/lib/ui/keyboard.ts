/*
 * On-screen keyboard support for phones.
 *
 * Mobile browsers don't shrink `100dvh` or move `position: fixed` elements when the keyboard opens (iOS Safari never
 * does; Android Chrome only resizes the visual viewport). So bottom sheets, quick search and the floating tab bar end up
 * behind the keyboard. This module watches `window.visualViewport` and publishes, on <html>:
 *
 *   --vvh       height of the part of the page the person can actually see (px)
 *   --vv-top    how far the visible part is scrolled down inside the layout viewport (px, iOS)
 *   --kb        height of the keyboard, or 0 (px)
 *   data-kb="open"  while someone is typing into a field on a touch screen
 *
 * The CSS that uses them is in styles/components.css. It also scrolls the focused field into view once the keyboard
 * has finished opening, and lets "Enter" on a phone move to the next field of a sheet instead of doing nothing.
 */

const EDITABLE = /^(INPUT|TEXTAREA)$/;
const NOT_TYPED =
  /^(checkbox|radio|range|color|file|button|submit|reset|image|hidden)$/i;

export function isTypingTarget(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (!EDITABLE.test(el.tagName)) return false;
  return !(el instanceof HTMLInputElement && NOT_TYPED.test(el.type));
}

let started = false;

export function initKeyboard() {
  if (started || typeof window === "undefined") return;
  started = true;
  const root = document.documentElement;
  const vv = window.visualViewport;
  const touch = matchMedia("(pointer: coarse)");
  let frame = 0;

  const update = () => {
    frame = 0;
    const height = vv ? vv.height : window.innerHeight;
    const top = vv ? vv.offsetTop : 0;
    const typing = touch.matches && isTypingTarget(document.activeElement);
    // iOS keeps the layout viewport full height and the keyboard covers its bottom; Android (with
    // `interactive-widget=resizes-content` in index.html) shrinks the layout viewport instead, so this stays 0 there.
    // Only counted while typing, so pinch-zoom never moves sheets.
    const covered = Math.max(0, window.innerHeight - height - top);
    const kb = typing && covered > 60 ? Math.round(covered) : 0;
    root.style.setProperty("--vvh", `${Math.round(height)}px`);
    root.style.setProperty("--vv-top", `${Math.round(top)}px`);
    root.style.setProperty("--kb", `${kb}px`);
    if (typing) root.dataset.kb = "open";
    else delete root.dataset.kb;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("orientationchange", () => setTimeout(schedule, 350));

  document.addEventListener("focusin", (e) => {
    schedule();
    const el = e.target as Element | null;
    if (!touch.matches || !isTypingTarget(el)) return;
    // Wait for the keyboard to finish sliding up, then bring the field (and a little context) into view.
    window.setTimeout(() => revealField(el), 320);
  });
  document.addEventListener("focusout", () => {
    // Focus moving from one field to the next fires focusout then focusin: let that settle before hiding.
    window.setTimeout(schedule, 60);
  });

  // "Next" on a phone keyboard: move to the next field in the same sheet or page, or close the keyboard on the last.
  document.addEventListener("keydown", (e) => {
    if (
      e.key !== "Enter" ||
      e.defaultPrevented ||
      e.isComposing ||
      !touch.matches
    )
      return;
    const el = e.target as HTMLElement | null;
    // Only the app's own form rows (kit `Field`); real <form>s keep submitting on Enter.
    if (
      !(el instanceof HTMLInputElement) ||
      NOT_TYPED.test(el.type) ||
      !el.closest(".field") ||
      el.closest("form")
    )
      return;
    const scope = el.closest(".sheet, main, [role='dialog']") ?? document.body;
    const fields = [
      ...scope.querySelectorAll<HTMLElement>("input, textarea, select"),
    ].filter(
      (f) =>
        isTypingTarget(f) &&
        !f.matches(":disabled, [readonly]") &&
        f.getClientRects().length > 0 &&
        getComputedStyle(f).visibility === "visible",
    );
    const next = fields[fields.indexOf(el) + 1];
    e.preventDefault();
    if (next) next.focus();
    else el.blur();
  });

  update();
}

/** Scrolls the closest scroll container so the field sits comfortably above the keyboard. */
export function revealField(el: HTMLElement) {
  if (!el.isConnected || document.activeElement !== el) return;
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const bottom = top + (vv ? vv.height : window.innerHeight);
  const r = el.getBoundingClientRect();
  const margin = 24;
  if (r.top >= top + 64 && r.bottom <= bottom - margin) return;
  const reduce =
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.documentElement.dataset.motion;
  el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
}
