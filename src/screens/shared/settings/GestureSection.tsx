import { useState } from "react";
import { Section, Sheet, Toggle } from "../../../components/kit";
import {
  getGestures,
  setGestures,
  useGestures,
  type GesturePrefs,
} from "../../../lib/ui/gestures";
import { useT } from "../../../lib/i18n";

/** Smart gestures on or off, one by one, and a guide that shows each one moving. Saved on this device only. */
export default function GestureSection() {
  const t = useT();
  const g = useGestures();
  const [guide, setGuide] = useState(false);
  const set = (patch: Partial<GesturePrefs>) =>
    setGestures({ ...getGestures(), ...patch });
  return (
    <Section
      title="Gestures"
      footer="Saved on this device. Every gesture also has a button, so nothing needs one."
    >
      <div className="list">
        <Toggle
          label="Swipe from the edge to go back"
          sub="Drag from the left edge of a screen to go back to the last one"
          checked={g.edgeBack}
          onChange={(edgeBack) => set({ edgeBack })}
        />
        <Toggle
          label="Swipe between tabs"
          sub="Swipe left or right on Home, Rent, Tenants and the other tabs"
          checked={g.tabSwipe}
          onChange={(tabSwipe) => set({ tabSwipe })}
        />
        <Toggle
          label="Swipe rows for quick actions"
          sub="Swipe right to record a payment, left to remind or call"
          checked={g.rowSwipe}
          onChange={(rowSwipe) => set({ rowSwipe })}
        />
        <Toggle
          label="Hold a row for more"
          sub="Press and hold a tenant or a rent line to see all its actions"
          checked={g.longPress}
          onChange={(longPress) => set({ longPress })}
        />
      </div>
      <button
        type="button"
        className="btn tinted md mt12"
        onClick={() => setGuide(true)}
      >
        {t("See all gestures")}
      </button>
      <GestureGuide open={guide} onClose={() => setGuide(false)} />
    </Section>
  );
}

const DEMOS: { pad: string; title: string; text: string }[] = [
  {
    pad: "edge",
    title: "Go back",
    text: "Drag from the left edge of any screen with a back button.",
  },
  {
    pad: "tabs",
    title: "Next tab",
    text: "Swipe sideways on a tab screen to move to the tab beside it.",
  },
  {
    pad: "row",
    title: "Quick actions",
    text: "On Rent and Tenants, swipe a row left to remind or call, right to record a payment. Swipe all the way to do it at once.",
  },
  {
    pad: "hold",
    title: "Hold for more",
    text: "Press and hold a row to see every action, like copying a phone number.",
  },
  {
    pad: "pull",
    title: "Refresh",
    text: "Pull down at the top of a tab screen to check for the newest numbers.",
  },
  {
    pad: "pinch",
    title: "Zoom photos",
    text: "Pinch or double-tap a payment screenshot or repair photo to zoom. Swipe down to close it.",
  },
];

export function GestureGuide({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Sheet open={open} onClose={onClose} title="Gestures">
      <Section footer="Prefer the keyboard? Press / or Ctrl K anywhere and type a command like “call Ravi”.">
        <div className="list">
          {DEMOS.map((d) => (
            <div className="gesture-demo" key={d.pad}>
              <span className={`gesture-pad ${d.pad}`} aria-hidden="true" />
              <span>
                <span className="t-headline" style={{ display: "block" }}>
                  {t(d.title)}
                </span>
                <span className="t-sub c2">{t(d.text)}</span>
              </span>
            </div>
          ))}
        </div>
      </Section>
    </Sheet>
  );
}
