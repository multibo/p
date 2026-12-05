import { useT } from "../lib/i18n";

export interface LiveField {
  /** English label (translated here). */
  label: string;
  /** What the AI has read so far; null while it is still reading this one. */
  value: string | null;
  /** Shown larger (the amount or meter reading). */
  big?: boolean;
  /** Digits and letters that are compared by eye (UTR). */
  mono?: boolean;
}

/**
 * The fields an AI scanner is reading, filled in one by one as the streamed reply arrives (src/lib/api.ts
 * `apiStream`). A field not read yet is a shimmering bar, so the card looks the same as before when nothing streams.
 */
export function ScanLive({ fields }: { fields: LiveField[] }) {
  const t = useT();
  return (
    <dl className="scan-live mt16">
      {fields.map((f) => (
        <div
          key={f.label}
          className={`scan-live-row${f.value ? " in" : ""}${f.big ? " big" : ""}`}
        >
          <dt>{t(f.label)}</dt>
          <dd className={f.mono ? "mono" : undefined}>
            {f.value ?? (
              <>
                <i className="scan-live-bar" aria-hidden="true" />
                <span className="vh">{t("Reading…")}</span>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
