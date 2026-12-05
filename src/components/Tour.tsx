import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { haptic } from "../lib/ui/perf";
import {
  endTour,
  markTourSeen,
  setTourStep,
  startTour,
  tourSeen,
  tourSteps,
  useTourState,
  type TourRole,
} from "../lib/ui/tour";
import { I } from "./icons";

/** Mounted once per signed-in app (App.tsx). Starts the first time, on `?tour=1`, or from startTour(). */
export function Tour({ role }: { role: TourRole }) {
  const { me } = useAuth();
  const userId = me?.user.id ?? "";
  const tour = useTourState();
  const { pathname, search } = useLocation();
  const nav = useNavigate();

  // Links into the tour: `/?tour=1` from Settings and More.
  useEffect(() => {
    const p = new URLSearchParams(search);
    if (p.get("tour") !== "1") return;
    p.delete("tour");
    const rest = p.toString();
    nav({ pathname, search: rest ? `?${rest}` : "" }, { replace: true });
    startTour(role);
  }, [search, pathname, nav, role]);

  // First visit to the first screen: offer the tour once, after the screen has settled.
  useEffect(() => {
    if (!userId || tourSeen(userId) || pathname !== "/") return;
    const t = window.setTimeout(() => {
      if (!document.querySelector(".sheet-root, .qs-root")) startTour(role);
    }, 1400);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // The tour points at the tab bar and the first screen's buttons, so it runs from the first screen.
  const active = !!tour;
  useEffect(() => {
    if (active && pathname !== "/") nav("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const finish = useCallback(() => {
    if (userId) markTourSeen(userId);
    endTour();
  }, [userId]);

  if (!tour) return null;
  return createPortal(
    <TourOverlay role={tour.role} step={tour.step} onEnd={finish} />,
    document.body,
  );
}

type Box = { top: number; left: number; width: number; height: number };

/** The first visible element with this `data-tour` anchor. */
function findTarget(name: string): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>(
    `[data-tour="${CSS.escape(name)}"]`,
  );
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      getComputedStyle(el).visibility !== "hidden"
    )
      return el;
  }
  return null;
}

const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a &&
    !!b &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5);

function TourOverlay({
  role,
  step,
  onEnd,
}: {
  role: TourRole;
  step: number;
  onEnd: () => void;
}) {
  const t = useT();
  const steps = tourSteps(role);
  const index = Math.min(step, steps.length - 1);
  const s = steps[index];
  const last = index === steps.length - 1;
  const [box, setBox] = useState<Box | null>(null);
  const [view, setView] = useState({
    w: window.innerWidth,
    h: window.innerHeight,
  });
  const card = useRef<HTMLDivElement>(null);
  const nextBtn = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<Element | null>(document.activeElement);

  // Follow the target while the step is showing (layout shifts, scrolling, rotation).
  useLayoutEffect(() => {
    let frame = 0;
    let current: Box | null = null;
    const measure = () => {
      const el = s.target ? findTarget(s.target) : null;
      const r = el?.getBoundingClientRect();
      const next = r
        ? { top: r.top, left: r.left, width: r.width, height: r.height }
        : null;
      if (!sameBox(current, next)) {
        current = next;
        setBox(next);
      }
      setView((v) =>
        v.w === window.innerWidth && v.h === window.innerHeight
          ? v
          : { w: window.innerWidth, h: window.innerHeight },
      );
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [s.target]);

  useEffect(() => {
    nextBtn.current?.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    const back = returnTo.current;
    return () => {
      if (back instanceof HTMLElement && back.isConnected)
        back.focus({ preventScroll: true });
    };
  }, []);

  const go = useCallback(
    (to: number) => {
      haptic();
      if (to >= steps.length) return onEnd();
      setTourStep(Math.max(0, to));
    },
    [steps.length, onEnd],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onEnd();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        go(index + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        go(index - 1);
      } else if (e.key === "Tab" && card.current) {
        // Keep focus inside the card.
        const items = [...card.current.querySelectorAll<HTMLElement>("button")];
        const first = items[0];
        const lastItem = items.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          lastItem?.focus();
        } else if (!e.shiftKey && document.activeElement === lastItem) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index, onEnd]);

  const pad = 6;
  const spot: CSSProperties | undefined = box
    ? {
        top: box.top - pad,
        left: box.left - pad,
        width: box.width + pad * 2,
        height: box.height + pad * 2,
        borderRadius: Math.min(
          30,
          (Math.min(box.width, box.height) + pad * 2) / 2,
        ),
      }
    : undefined;

  // The card goes on the side of the target with more room; centred when there's nothing to point at.
  const margin = 12;
  const width = Math.min(380, view.w - margin * 2);
  let cardStyle: CSSProperties;
  let placement: "above" | "below" | "center" = "center";
  if (box) {
    const left = Math.min(
      Math.max(box.left + box.width / 2 - width / 2, margin),
      view.w - width - margin,
    );
    const below = box.top + box.height / 2 < view.h / 2;
    placement = below ? "below" : "above";
    cardStyle = below
      ? { top: box.top + box.height + pad + 14, left, width }
      : { bottom: view.h - box.top + pad + 14, left, width };
  } else {
    cardStyle = { width };
  }

  return (
    <div className={`tour-root ${box ? "" : "no-target"}`}>
      <div className="tour-block" aria-hidden="true" />
      {spot ? (
        <div className="tour-spot" style={spot} aria-hidden="true" />
      ) : (
        <div className="tour-dim" aria-hidden="true" />
      )}
      <div
        ref={card}
        key={index}
        className={`tour-card ${placement}`}
        style={cardStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-text"
      >
        <div className="tour-top">
          <span className="tour-count">
            {t("{n} of {total}", { n: index + 1, total: steps.length })}
          </span>
          <button
            type="button"
            className="tour-x"
            onClick={onEnd}
            aria-label={t("Close the tour")}
          >
            <I.x aria-hidden="true" />
          </button>
        </div>
        <h2 id="tour-title" className="tour-title">
          {t(s.title)}
        </h2>
        <p id="tour-text" className="tour-text" aria-live="polite">
          {t(s.text)}
        </p>
        <div className="tour-dots" aria-hidden="true">
          {steps.map((_, i) => (
            <span
              key={i}
              className={i === index ? "on" : i < index ? "done" : ""}
            />
          ))}
        </div>
        <div className="tour-actions">
          {index === 0 ? (
            <button type="button" className="tour-btn ghost" onClick={onEnd}>
              {t("Skip tour")}
            </button>
          ) : (
            <button
              type="button"
              className="tour-btn ghost"
              onClick={() => go(index - 1)}
            >
              <I.back aria-hidden="true" /> {t("Back")}
            </button>
          )}
          <button
            ref={nextBtn}
            type="button"
            className="tour-btn primary"
            onClick={() => go(index + 1)}
          >
            {last ? t("Done") : index === 0 ? t("Start the tour") : t("Next")}
            {!last && <I.chevR aria-hidden="true" className="tour-chev" />}
          </button>
        </div>
      </div>
    </div>
  );
}
