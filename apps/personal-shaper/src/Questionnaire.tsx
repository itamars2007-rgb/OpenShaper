import { useState } from 'react';
import type { Level, Paddle, RiderAnswers, Waves } from './brain/types';
import type { StringKey } from './i18n';

type T = Record<StringKey, string>;

const LEVELS: Level[] = ['beginner', 'intermediate', 'advanced', 'expert'];
const WAVES: Waves[] = ['small', 'medium', 'big'];
const PADDLE: Paddle[] = ['weak', 'average', 'strong'];

function Choice<V extends string>({
  label,
  options,
  value,
  onChange,
  text,
}: {
  label: string;
  options: V[];
  value: V;
  onChange: (v: V) => void;
  text: (v: V) => string;
}) {
  return (
    <fieldset className="q">
      <legend>{label}</legend>
      <div className="chips">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            className={o === value ? 'chip on' : 'chip'}
            aria-pressed={o === value}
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
  const weightOk = Number.isFinite(a.weightKg) && a.weightKg >= 30 && a.weightKg <= 200;
  return (
    <form
      className="questions"
      onSubmit={(e) => {
        e.preventDefault();
        if (weightOk) onSubmit(a);
      }}
    >
      <h2>{t.qTitle}</h2>
      <label className="q">
        <span>{t.qWeight}</span>
        <input
          type="number"
          inputMode="numeric"
          min={30}
          max={200}
          step={1}
          dir="ltr"
          value={Number.isFinite(a.weightKg) ? a.weightKg : ''}
          onChange={(e) => setA({ ...a, weightKg: e.target.valueAsNumber })}
        />
      </label>
      <Choice
        label={t.qLevel}
        options={LEVELS}
        value={a.level}
        onChange={(level) => setA({ ...a, level })}
        text={(v) => t[`lvl_${v}`]}
      />
      <Choice
        label={t.qWaves}
        options={WAVES}
        value={a.waves}
        onChange={(waves) => setA({ ...a, waves })}
        text={(v) => t[`wv_${v}`]}
      />
      <Choice
        label={t.qPaddle}
        options={PADDLE}
        value={a.paddle}
        onChange={(paddle) => setA({ ...a, paddle })}
        text={(v) => t[`pd_${v}`]}
      />
      <button type="submit" className="primary" disabled={!weightOk || busy}>
        {busy ? t.working : t.fitButton}
      </button>
    </form>
  );
}
