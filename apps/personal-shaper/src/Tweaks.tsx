import { FIN_SETUP_LABELS, RAIL_PRESETS, type FinSetup } from '@openshaper/kernel';
import { useState } from 'react';
import { directionOf, positionOf, railNotes, type Explanations } from './brain/explain';
import type { NumberId, NumberRange, RailChoice, RailZone, Shape } from './brain/shape';
import { feetText, inchesText } from './format';
import { evidenceLabel, fill, type Lang, type StringKey } from './i18n';
import { Notes, ShaperSays } from './ShaperSays';

type T = Record<StringKey, string>;

/** The usual (soft) band drawn on the track; the ends are the hard limits. */
function track(r: NumberRange): string {
  const span = r.hard[1] - r.hard[0];
  const a = ((r.soft[0] - r.hard[0]) / span) * 100;
  const b = ((r.soft[1] - r.hard[0]) / span) * 100;
  const dim = 'rgba(255,255,255,0.08)';
  const band = 'rgba(34,211,238,0.35)';
  return `linear-gradient(to right, ${dim} ${a}%, ${band} ${a}%, ${band} ${b}%, ${dim} ${b}%)`;
}

const GROUPS: { title: StringKey; ids: NumberId[] }[] = [
  {
    title: 'tg_outline',
    ids: ['lengthCm', 'widthCm', 'widePointOffsetCm', 'n12Ratio', 't12Ratio'],
  },
  { title: 'tg_rocker', ids: ['noseRockerCm', 'tailRockerCm'] },
  { title: 'tg_volume', ids: ['volumeL'] },
];

const ZONES: RailZone[] = ['nose', 'center', 'tail'];

/** A value as a shaper reads it, with centimetres alongside. */
function valueText(id: NumberId, v: number, shape: Shape): string {
  switch (id) {
    case 'lengthCm':
      return `${feetText(v)} · ${v.toFixed(1)} cm`;
    case 'volumeL':
      return `${v.toFixed(1)} L`;
    case 'widePointOffsetCm':
      return `${v >= 0 ? '+' : ''}${v.toFixed(1)} cm`;
    case 'n12Ratio':
    case 't12Ratio': {
      const cm = v * shape.widthCm;
      return `${inchesText(cm)} · ${cm.toFixed(1)} cm`;
    }
    default:
      return `${inchesText(v)} · ${v.toFixed(1)} cm`;
  }
}

/** The slider's end labels. */
function endText(id: NumberId, v: number, shape: Shape): string {
  if (id === 'n12Ratio' || id === 't12Ratio') return (v * shape.widthCm).toFixed(1);
  return String(v);
}

export function Tweaks({
  t,
  lang,
  ranges,
  values,
  fitted,
  thicknessCm,
  fins,
  tail,
  familyName,
  explanations,
  busy,
  error,
  onChange,
  onReset,
}: {
  t: T;
  lang: Lang;
  ranges: NumberRange[];
  values: Shape;
  fitted: Shape;
  /** The thickness the chosen volume gives (cm). */
  thicknessCm: number;
  fins: { setup: FinSetup; preferred: boolean }[];
  tail: string;
  familyName: string;
  explanations: Explanations | null;
  busy: boolean;
  error: boolean;
  onChange: (v: Shape) => void;
  onReset: () => void;
}) {
  const changed = JSON.stringify(values) !== JSON.stringify(fitted);
  // The explanation of a control opens when the rider moves it, below it, so
  // nothing under the pointer jumps. It stays open until closed.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const show = (id: string) => setOpen((s) => (s.has(id) ? s : new Set(s).add(id)));
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const inFamily = fill(t.says_family, { name: familyName });
  const rails = explanations && railNotes(explanations, values.rails);
  const byId = new Map(ranges.map((r) => [r.id, r]));
  const slider = (r: NumberRange) => {
    const v = values[r.id];
    const position = positionOf(r, v);
    const moved = directionOf(r, v, fitted[r.id]);
    const texts = explanations?.general.parameters[r.id];
    return (
      <div className="tweak" key={r.id}>
        <div className="tweak-head">
          <label htmlFor={`tw-${r.id}`}>{t[`tw_${r.id}`]}</label>
          <span className={position === 'in' ? 'tweak-val' : 'tweak-val off'} dir="ltr">
            {valueText(r.id, v, values)}
          </span>
        </div>
        <input
          id={`tw-${r.id}`}
          className="range"
          type="range"
          dir="ltr"
          min={r.hard[0]}
          max={r.hard[1]}
          step={r.step}
          value={v}
          style={{ background: track(r) }}
          onChange={(e) => {
            show(r.id);
            onChange({ ...values, [r.id]: e.target.valueAsNumber });
          }}
        />
        <div className="tweak-scale" dir="ltr">
          <span>{endText(r.id, r.hard[0], values)}</span>
          <span className="chip-ev">{evidenceLabel(lang, r.evidence)}</span>
          <span>{endText(r.id, r.hard[1], values)}</span>
        </div>
        {r.id === 'volumeL' && (
          <p className="muted small" dir="auto">
            {fill(t.tw_thickness, {
              t: `${inchesText(thicknessCm)} · ${thicknessCm.toFixed(2)} cm`,
            })}
          </p>
        )}
        {explanations && texts && (
          <ShaperSays
            t={t}
            lang={lang}
            id={r.id}
            open={open.has(r.id)}
            onToggle={() => toggle(r.id)}
            parts={[
              {
                key: 'more',
                title: t[`more_${r.id}`],
                notes: texts.more,
                active: moved === 'more',
              },
              {
                key: 'less',
                title: t[`less_${r.id}`],
                notes: texts.less,
                active: moved === 'less',
              },
              { key: 'family', title: inFamily, notes: explanations.family.parameters[r.id] },
            ]}
          >
            <p className={position === 'in' ? 'says-pos' : 'says-pos off'}>
              {t[`pos_${position}`]}{' '}
              <bdi dir="ltr">
                {valueText(r.id, r.soft[0], values)} – {valueText(r.id, r.soft[1], values)}
              </bdi>
            </p>
          </ShaperSays>
        )}
      </div>
    );
  };
  return (
    <div className="tweaks">
      <p className="muted small">{t.tweaksHint}</p>
      {GROUPS.map((g) => (
        <div className="tweak-group" key={g.title}>
          <h4 className="tweak-group-title">{t[g.title]}</h4>
          {g.ids.map((id) => {
            const r = byId.get(id);
            return r ? slider(r) : null;
          })}
        </div>
      ))}

      <div className="tweak-group">
        <h4 className="tweak-group-title">{t.tg_rails}</h4>
        {ZONES.map((z) => (
          <div className="tweak-choice" key={z}>
            <label htmlFor={`rail-${z}`}>{t[`rail_${z}`]}</label>
            <select
              id={`rail-${z}`}
              value={values.rails[z]}
              onChange={(e) => {
                show('rails');
                onChange({
                  ...values,
                  rails: { ...values.rails, [z]: e.target.value as RailChoice },
                });
              }}
            >
              <option value="template">{t.rail_template}</option>
              {RAIL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        ))}
        {rails && (
          <ShaperSays
            t={t}
            lang={lang}
            id="rails"
            open={open.has('rails')}
            onToggle={() => toggle('rails')}
            parts={[
              { key: 'about', notes: rails.about },
              ...rails.picked.map((p) => ({
                key: p.id,
                title: RAIL_PRESETS.find((x) => x.id === p.id)?.label,
                notes: p.notes,
                active: true,
              })),
              { key: 'family', title: inFamily, notes: rails.family },
            ]}
          />
        )}
      </div>

      <div className="tweak-group">
        <h4 className="tweak-group-title">{t.tg_fins}</h4>
        <div className="tweak-choice">
          <label htmlFor="fins">{t.tw_fins}</label>
          <select
            id="fins"
            value={values.finSetup}
            onChange={(e) => {
              show('fins');
              onChange({ ...values, finSetup: e.target.value as FinSetup });
            }}
          >
            {fins.map((f) => (
              <option key={f.setup} value={f.setup}>
                {FIN_SETUP_LABELS[f.setup]}
                {f.preferred ? ` (${t.preferred})` : ''}
              </option>
            ))}
          </select>
        </div>
        {explanations && (
          <ShaperSays
            t={t}
            lang={lang}
            id="fins"
            open={open.has('fins')}
            onToggle={() => toggle('fins')}
            parts={[
              {
                key: values.finSetup,
                title: FIN_SETUP_LABELS[values.finSetup],
                notes: explanations.general.choices.fins.options[values.finSetup] ?? [],
                active: true,
              },
              { key: 'family', title: inFamily, notes: explanations.family.choices.fins },
            ]}
          />
        )}
      </div>

      <div className="tweak-group">
        <h4 className="tweak-group-title">{t.tg_fixed}</h4>
        <p className="muted small">
          {fill(t.fixed_tail, { tail })} · {t.fixed_bottom}
        </p>
        <p className="muted small">{t.fixed_note}</p>
        {explanations && (
          <Notes
            t={t}
            lang={lang}
            notes={[...explanations.family.fixed.tail, ...explanations.family.fixed.bottom]}
          />
        )}
      </div>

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
