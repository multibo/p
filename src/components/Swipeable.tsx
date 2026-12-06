import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { haptic } from "../lib/ui/perf";
import { isTouchDevice, useGestures } from "../lib/ui/gestures";
import { play } from "../lib/ui/sound";
import { rubberBand, velocityTracker } from "../lib/ui/motion";
import { useT } from "../lib/i18n";

/*
 * A list row with quick actions behind it, as in Mail or WhatsApp:
 *
 *  - Slide it left to show the `end` actions, right for the `start` ones. Let go halfway and they stay open; one tap
 *    runs one. An action marked `full` also runs when the row is flung all the way across.
 *  - Hold it (or right-click, or press the menu key) to see every action, plus `menu`-only ones, in a small sheet.
 *  - Only one row is open at a time; scrolling, tapping elsewhere or opening another closes it.
 *
 * Settings → Gestures can turn row swipes and long press off (lib/ui/gestures.ts); the row then behaves like a plain
 * row. Styles: styles/interactions.css.
 */

export interface RowAction {
  key: string;
  label: string;
  icon: IconName;
  /** Background of the action (a CSS colour or variable). */
  tone: string;
  run?: () => void;
  /** Opens a link instead (tel:, WhatsApp); external links open in a new tab. */
  href?: string;
  /** Runs when the row is swiped all the way across. Only the first action on a side can be full. */
  full?: boolean;
}

const ACTION_W = 78;
const HOLD_MS = 460;

let closeOpenRow: (() => void) | null = null;

export function Swipeable({
  children,
  start = [],
  end = [],
  menu = [],
  title,
  className = "",
}: {
  children: ReactNode;
  className?: string;
  /** Revealed by swiping right (left edge). */
  start?: RowAction[];
  /** Revealed by swiping left (right edge). */
  end?: RowAction[];
  /** Extra actions for the long-press sheet only. */
  menu?: RowAction[];
  /** Heading of the long-press sheet (the tenant's name). */
  title: string;
}) {
  const g = useGestures();
  const t = useT();
  const wrap = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [side, setSide] = useState<"start" | "end" | null>(null);
  const st = useRef({
    id: -1,
    x: 0,
    y: 0,
    t: 0,
    dx: 0,
    base: 0,
    locked: false,
    moved: false,
    held: false,
    full: false,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
  });

  const swipe = g.rowSwipe && isTouchDevice() && start.length + end.length > 0;
  const hold = g.longPress && start.length + end.length + menu.length > 0;
  const startW = start.length * ACTION_W;
  const endW = end.length * ACTION_W;

  const vt = useRef(velocityTracker());
  /** `animate`: true springs (a little bounce when opening onto the actions), "out" throws the row off quickly. */
  const setX = (x: number, animate: boolean | "out") => {
    const el = content.current;
    if (!el) return;
    el.style.transition =
      animate === "out"
        ? "transform 0.2s cubic-bezier(0.2, 0.75, 0.3, 1)"
        : animate
          ? x
            ? "transform 0.46s var(--spring-bouncy, var(--spring))"
            : "transform 0.36s var(--spring-snappy, var(--spring))"
          : "none";
    el.style.transform = x ? `translate3d(${x}px, 0, 0)` : "";
    wrap.current?.style.setProperty(
      "--reveal-p",
      Math.min(1, Math.abs(x) / 160).toFixed(3),
    );
  };
  const close = () => {
    st.current.base = 0;
    setX(0, true);
    setSide(null);
    if (closeOpenRow === close) closeOpenRow = null;
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  // Tapping anywhere else, or scrolling, closes an open row.
  useEffect(() => {
    if (!side) return;
    const off = (e: Event) => {
      if (
        wrap.current &&
        e.target instanceof Node &&
        wrap.current.contains(e.target)
      )
        return;
      closeRef.current();
    };
    const onScroll = () => closeRef.current();
    document.addEventListener("pointerdown", off, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", off, true);
      window.removeEventListener("scroll", onScroll);
    };
  }, [side]);
  useEffect(
    () => () => {
      clearTimeout(st.current.timer || undefined);
      if (closeOpenRow === closeRef.current) closeOpenRow = null;
    },
    [],
  );

  const run = (a: RowAction) => {
    haptic(a.full ? "success" : "tap");
    close();
    if (a.href) {
      if (/^https?:/.test(a.href))
        window.open(a.href, "_blank", "noopener,noreferrer");
      else window.location.href = a.href;
    }
    a.run?.();
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    const s = st.current;
    s.id = e.pointerId;
    s.x = e.clientX;
    s.y = e.clientY;
    s.t = performance.now();
    vt.current.reset();
    vt.current.track(s.base);
    s.dx = 0;
    s.locked = false;
    s.moved = false;
    s.held = false;
    s.full = false;
    if (closeOpenRow && closeOpenRow !== closeRef.current) closeOpenRow();
    if (hold) {
      clearTimeout(s.timer || undefined);
      s.timer = setTimeout(() => {
        if (s.moved || s.locked) return;
        s.held = true;
        haptic("toggleOn");
        wrap.current?.classList.add("held");
        setTimeout(() => wrap.current?.classList.remove("held"), 260);
        setMenuOpen(true);
      }, HOLD_MS);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = st.current;
    if (e.pointerId !== s.id) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    if (!s.locked) {
      if (Math.abs(mx) < 9 && Math.abs(my) < 9) return;
      s.moved = true;
      clearTimeout(s.timer || undefined);
      if (!swipe || Math.abs(mx) < Math.abs(my) * 1.3) {
        s.id = -1; // a scroll: let it be
        return;
      }
      s.locked = true;
      wrap.current?.setAttribute("data-dragging", "");
      try {
        content.current?.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
    }
    let x = s.base + mx;
    // No actions on a side: barely move. Past the actions: rubber band, unless a full swipe is possible.
    const w = wrap.current?.clientWidth ?? 360;
    const fullStart = start[0]?.full;
    const fullEnd = end[0]?.full;
    if (x > 0)
      x = !start.length
        ? rubberBand(x, 28)
        : x > startW && !fullStart
          ? startW + rubberBand(x - startW, 60)
          : x;
    if (x < 0)
      x = !end.length
        ? rubberBand(x, 28)
        : -x > endW && !fullEnd
          ? -endW + rubberBand(x + endW, 60)
          : x;
    const nowFull = (x > 0 ? fullStart : fullEnd) && Math.abs(x) > w * 0.55;
    if (!!nowFull !== s.full) {
      s.full = !!nowFull;
      wrap.current?.toggleAttribute("data-full", s.full);
      haptic("nav");
    }
    wrap.current?.setAttribute("data-side", x > 0 ? "start" : "end");
    s.dx = x;
    vt.current.track(x);
    setX(x, false);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = st.current;
    clearTimeout(s.timer || undefined);
    if (e.pointerId !== s.id) return;
    s.id = -1;
    if (!s.locked) return;
    wrap.current?.removeAttribute("data-dragging");
    wrap.current?.removeAttribute("data-full");
    const x = s.dx;
    // The finger's speed at the end of the swipe, not its average (lib/ui/motion.ts).
    const v = vt.current.velocity();
    if (s.full) {
      const a = x > 0 ? start[0] : end[0];
      const w = wrap.current?.clientWidth ?? 360;
      setX(x > 0 ? w : -w, "out");
      setTimeout(() => run(a), 180);
      return;
    }
    const openStart = start.length && (x > startW / 2 || (v > 0.5 && x > 24));
    const openEnd = end.length && (-x > endW / 2 || (v < -0.5 && x < -24));
    if (x > 0 && openStart) {
      s.base = startW;
      setX(startW, true);
      setSide("start");
      closeOpenRow = closeRef.current;
      play("open");
    } else if (x < 0 && openEnd) {
      s.base = -endW;
      setX(-endW, true);
      setSide("end");
      closeOpenRow = closeRef.current;
      play("open");
    } else close();
  };

  // The row's own click: swallowed after a drag or a hold, or used to close an open row.
  const onClickCapture = (e: React.MouseEvent) => {
    const s = st.current;
    if (s.locked || s.held || side) {
      e.preventDefault();
      e.stopPropagation();
      if (side && !s.locked) close();
      s.locked = false;
      s.held = false;
    }
  };
  const onContextMenu = (e: React.MouseEvent) => {
    if (!hold) return;
    e.preventDefault();
    clearTimeout(st.current.timer || undefined);
    if (!menuOpen) {
      haptic("toggleOn");
      setMenuOpen(true);
    }
  };

  const tray = (list: RowAction[], which: "start" | "end") =>
    list.length > 0 && (
      <div className={`swipe-tray ${which}`} aria-hidden={side !== which}>
        {list.map((a) => (
          <button
            key={a.key}
            type="button"
            className="swipe-act"
            tabIndex={side === which ? 0 : -1}
            style={{ background: a.tone }}
            onClick={() => run(a)}
          >
            <Icon name={a.icon} />
            <span>{t(a.label)}</span>
          </button>
        ))}
      </div>
    );

  return (
    <div
      ref={wrap}
      className={`row-wrap swipe-row ${side ? `open-${side}` : ""} ${className}`}
      data-swipe-row={swipe ? "" : undefined}
    >
      {swipe && tray(start, "start")}
      {swipe && tray(end, "end")}
      <div
        ref={content}
        className="swipe-content"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={onClickCapture}
        onContextMenu={onContextMenu}
      >
        {children}
      </div>
      {menuOpen && (
        <RowMenu
          title={title}
          actions={[...start, ...end, ...menu]}
          onClose={() => setMenuOpen(false)}
          onRun={run}
        />
      )}
    </div>
  );
}

/** The long-press sheet: a compact action list that rises from the bottom. Escape or the scrim closes it. */
function RowMenu({
  title,
  actions,
  onClose,
  onRun,
}: {
  title: string;
  actions: RowAction[];
  onClose: () => void;
  onRun: (a: RowAction) => void;
}) {
  const t = useT();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    play("open");
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div
      className="row-menu-root"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="scrim" onClick={onClose} />
      <div className="row-menu">
        <div className="row-menu-head">{title}</div>
        <div className="row-menu-list">
          {actions.map((a, i) => (
            <button
              key={a.key}
              ref={i === 0 ? first : undefined}
              type="button"
              className="row-menu-item"
              onClick={() => {
                onClose();
                onRun(a);
              }}
            >
              <span className="row-menu-ic" style={{ background: a.tone }}>
                <Icon name={a.icon} />
              </span>
              {t(a.label)}
            </button>
          ))}
        </div>
        <button type="button" className="row-menu-cancel" onClick={onClose}>
          {t("Cancel")}
        </button>
      </div>
    </div>,
    document.body,
  );
}
