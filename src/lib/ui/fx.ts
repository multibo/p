/**
 * Pointer effects for mouse and trackpad: hero cards get a soft light that follows the pointer (styles/interactions.css).
 * One passive listener, at most one style write per frame, and nothing at all on touch screens.
 */
export function initPointerGlow() {
  if (
    typeof matchMedia !== "function" ||
    !matchMedia("(hover: hover) and (pointer: fine)").matches
  )
    return;
  let frame = 0;
  let last: PointerEvent | null = null;
  const apply = () => {
    frame = 0;
    const e = last;
    const el = (e?.target as Element | null)?.closest?.(
      ".hero",
    ) as HTMLElement | null;
    if (!e || !el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${Math.round(e.clientX - r.left)}px`);
    el.style.setProperty("--my", `${Math.round(e.clientY - r.top)}px`);
  };
  document.addEventListener(
    "pointermove",
    (e) => {
      last = e;
      if (!frame) frame = requestAnimationFrame(apply);
    },
    { passive: true },
  );
}
