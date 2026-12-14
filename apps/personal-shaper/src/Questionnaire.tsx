import { useState } from 'react';
import type { Level, Paddle, RiderAnswers, Waves } from './brain/types';
import type { StringKey } from './i18n';

type T = Record<StringKey, string>;

const LEVELS: Level[] = ['beginner', 'intermediate', 'advanced', 'expert'];
const WAVES: Waves[] = ['small', 'medium', 'big'];
const PADDLE: Paddle[] = ['weak', 'average', 'strong'];
const MIN_KG = 40;
const MAX_KG = 130;

function Segments<V extends string>({
  label,
  options,
  value,
  onChange,
  text,
  stacked = false,
}: {
  label: string;
  options: V[];
  value: V;
  onChange: (v: V) => void;
  text: (v: V) => string;
  stacked?: boolean;
}) {
  return (
    <fieldset className="q">
      <legend>{label}</legend>
      <div className={stacked ? 'segments wrap' : 'segments'} role="radiogroup">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={o === value}
            className={o === value ? 'seg on' : 'seg'}
            onClick={() => onChange(o)}
          >
            {text(o)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function Questionnaire({
  t,
  initial,
  busy,
  onSubmit,
}: {
  t: T;
  initial: RiderAnswers;
  busy: boolean;
  onSubmit: (a: RiderAnswers) => void;
}) {
  const [a, setA] = useState<RiderAnswers>(initial);
  const setKg = (kg: number) =>
    setA({ ...a, weightKg: Math.min(MAX_KG, Math.max(MIN_KG, Math.round(kg))) });
  return (
    <form
      className="questions"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(a);
      }}
    >
      <div className="q">
        <span className="q-label" id="q-weight">
          {t.qWeight}
        </span>
        <div className="weight" dir="ltr" aria-labelledby="q-weight">
          <button
            type="button"
            className="step"
            aria-label={t.decrease}
            onClick={() => setKg(a.weightKg - 1)}
          >
            −
          </button>
          <div className="weight-value" aria-live="polite">
            {a.weightKg}
            <small>{t.kg}</small>
          </div>
          <button
            type="button"
            className="step"
            aria-label={t.increase}
            onClick={() => setKg(a.weightKg + 1)}
          >
            +
          </button>
        </div>
        <input
          className="slider"
          type="range"
          dir="ltr"
          min={MIN_KG}
          max={MAX_KG}
          step={1}
          value={a.weightKg}
          aria-labelledby="q-weight"
          onChange={(e) => setKg(e.target.valueAsNumber)}
        />
      </div>
      <Segments
        label={t.qLevel}
        options={LEVELS}
        value={a.level}
        onChange={(level) => setA({ ...a, level })}
        text={(v) => t[`lvl_${v}`]}
      />
      <Segments
        label={t.qWaves}
        options={WAVES}
        value={a.waves}
        onChange={(waves) => setA({ ...a, waves })}
        text={(v) => t[`wv_${v}`]}
        stacked
      />
      <Segments
        label={t.qPaddle}
        options={PADDLE}
        value={a.paddle}
        onChange={(paddle) => setA({ ...a, paddle })}
        text={(v) => t[`pd_${v}`]}
      />
      <button type="submit" className="primary" disabled={busy}>
        {busy ? t.working : t.fitButton}
      </button>
    </form>
  );
}
