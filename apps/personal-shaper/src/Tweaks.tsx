import type { TweakRange, Tweaks as TweakValues } from './brain/tweak';
import { evidenceLabel, type Lang, type StringKey } from './i18n';
import { inchesText } from './format';

type T = Record<StringKey, string>;

const STEP_CM = 0.1;

/** The usual (soft) band drawn on the track; the ends are the hard limits. */
function track(r: TweakRange): string {
  const span = r.hard[1] - r.hard[0];
  const a = ((r.soft[0] - r.hard[0]) / span) * 100;
  const b = ((r.soft[1] - r.hard[0]) / span) * 100;
  const dim = 'rgba(255,255,255,0.08)';
  const band = 'rgba(34,211,238,0.35)';
  return `linear-gradient(to right, ${dim} ${a}%, ${band} ${a}%, ${band} ${b}%, ${dim} ${b}%)`;
}

export function Tweaks({
  t,
  lang,
  ranges,
  values,
  fitted,
  busy,
  error,
  onChange,
  onReset,
}: {
  t: T;
  lang: Lang;
  ranges: TweakRange[];
  values: TweakValues;
  fitted: TweakValues;
  busy: boolean;
  error: boolean;
  onChange: (v: TweakValues) => void;
  onReset: () => void;
}) {
  const changed = ranges.some((r) => Math.abs(values[r.id] - fitted[r.id]) >= STEP_CM / 2);
  return (
    <div className="tweaks">
      <p className="muted small">{t.tweaksHint}</p>
      {ranges.map((r) => {
        const v = values[r.id];
        const usual = v >= r.soft[0] && v <= r.soft[1];
        return (
          <div className="tweak" key={r.id}>
            <div className="tweak-head">
              <label htmlFor={`tw-${r.id}`}>{t[`tw_${r.id}`]}</label>
              <span className={usual ? 'tweak-val' : 'tweak-val off'} dir="ltr">
                {inchesText(v)} · {v.toFixed(1)} cm
              </span>
            </div>
            <input
              id={`tw-${r.id}`}
              className="range"
              type="range"
              dir="ltr"
              min={r.hard[0]}
              max={r.hard[1]}
              step={STEP_CM}
              value={v}
              style={{ background: track(r) }}
              onChange={(e) => onChange({ ...values, [r.id]: e.target.valueAsNumber })}
            />
            <div className="tweak-scale" dir="ltr">
              <span>{r.hard[0]}</span>
              <span className="chip-ev">{evidenceLabel(lang, r.evidence)}</span>
              <span>{r.hard[1]}</span>
            </div>
          </div>
        );
      })}
      <div className="tweak-foot">
        <span className="muted small" aria-live="polite">
          {busy ? t.tw_applying : error ? t.tw_refused : ''}
        </span>
        <button type="button" className="link" disabled={!changed} onClick={onReset}>
          {t.tw_reset}
        </button>
      </div>
    </div>
  );
}
