import { useState } from "react";
import { Section, Segmented, Toggle } from "../../../components/kit";
import {
  getSound,
  play,
  setSound,
  type SoundPrefs,
  type SoundVolume,
} from "../../../lib/ui/sound";
import { useT } from "../../../lib/i18n";

/** UI sounds: on or off, how loud, and a sample. Saved on this device only (lib/ui/sound.ts). */
export default function SoundSection() {
  const t = useT();
  const [p, setP] = useState<SoundPrefs>(getSound);
  const set = (patch: Partial<SoundPrefs>) => setP(setSound(patch));
  return (
    <Section
      title="Sounds"
      footer="Saved on this device. On iPhone, sounds follow the silent switch and never pause your music."
    >
      <div className="list">
        <Toggle
          label="UI sounds"
          sub="Soft clicks, a chime when something is saved and a cash-register ding when rent comes in"
          checked={p.on}
          onChange={(on) => {
            set({ on });
            if (on) play("success");
          }}
        />
      </div>
      {p.on && (
        <>
          <div className="display-group">
            <span className="display-label">{t("Volume")}</span>
            <Segmented<SoundVolume>
              label="Volume"
              value={p.volume}
              onChange={(volume) => {
                set({ volume });
                // A short chime at the new level, just after the control's own tick.
                setTimeout(() => play("notify"), 90);
              }}
              options={[
                { value: "soft", label: "Soft" },
                { value: "medium", label: "Medium" },
                { value: "loud", label: "Loud" },
              ]}
            />
          </div>
          <button
            type="button"
            className="btn tinted md mt12"
            data-sound="off"
            onClick={() => play("money")}
          >
            {t("Play a sample")}
          </button>
        </>
      )}
    </Section>
  );
}
