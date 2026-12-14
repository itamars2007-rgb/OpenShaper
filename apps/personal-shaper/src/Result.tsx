import type { FitOutcome } from './brain/run';
import type { FitStep } from './brain/fit';
import type { BoardFacts, RuleResult } from './brain/rules-check';
import type { Level, Paddle, Waves } from './brain/types';
import { evidenceLabel, fill, type Lang, type StringKey } from './i18n';
import { feetText, inchesText } from './format';

type T = Record<StringKey, string>;

export function Specs({
  t,
  facts,
}: {
  t: T;
  facts: Pick<BoardFacts, 'lengthCm' | 'maxWidthCm' | 'maxThicknessCm' | 'volumeL'>;
}) {
  return (
    <dl className="specs">
      <dt>{t.length}</dt>
      <dd dir="ltr">
        {facts.lengthCm.toFixed(1)} cm ({feetText(facts.lengthCm)})
      </dd>
      <dt>{t.width}</dt>
      <dd dir="ltr">
        {facts.maxWidthCm.toFixed(1)} cm ({inchesText(facts.maxWidthCm)})
      </dd>
      <dt>{t.thickness}</dt>
      <dd dir="ltr">
        {facts.maxThicknessCm.toFixed(2)} cm ({inchesText(facts.maxThicknessCm)})
      </dd>
      <dt>{t.volume}</dt>
      <dd>
        {facts.volumeL.toFixed(1)} {t.liters}
      </dd>
    </dl>
  );
}

const pct = (f: number) => {
  const p = Math.round((f - 1) * 100);
  return p === 0 ? '±0%' : `${p > 0 ? '+' : '-'}${Math.abs(p)}%`;
};

function stepText(t: T, s: FitStep, baseL: number): string {
  if (s.kind === 'anchor') return fill(t.st_anchor, { value: s.value, base: baseL.toFixed(1) });
  const label =
    s.kind === 'level'
      ? t[`lvl_${s.value as Level}`]
      : s.kind === 'paddle'
        ? t[`pd_${s.value as Paddle}`]
        : t[`wv_${s.value as Waves}`];
  return fill(t[`st_${s.kind}`], { label, pct: pct(s.volumeFactor) });
}

function ruleNote(t: T, r: RuleResult): string {
  const key = `warn_${r.id}` as StringKey;
  return key in t ? t[key] : (r.warn ?? r.id);
}

const STATUS_CLASS = { PASS: 'ok', WARNING: 'note', FAIL: 'bad' } as const;

export function Result({ t, lang, outcome }: { t: T; lang: Lang; outcome: FitOutcome }) {
  if (outcome.status === 'refused') {
    const key = `rf_${outcome.plan.reason}` as StringKey;
    return (
      <div className="result">
        <h2 className="bad">{t.refusedTitle}</h2>
        <p>{t[key]}</p>
        <p className="muted">{t.comingSoon}</p>
      </div>
    );
  }
  const notPass = outcome.rules.results.filter(
    (r) => r.status === 'WARNING' || r.status === 'FAIL',
  );
  if (outcome.status === 'out-of-family') {
    return (
      <div className="result">
        <h2 className="bad">{t.refusedTitle}</h2>
        <p>{t.rf_rules}</p>
        <ul>
          {notPass
            .filter((r) => r.status === 'FAIL')
            .map((r) => (
              <li key={r.id}>{ruleNote(t, r)}</li>
            ))}
        </ul>
        <p className="muted">{t.comingSoon}</p>
      </div>
    );
  }
  const { plan, facts, rules, geometry } = outcome;
  return (
    <div className="result">
      <h2>{t.yourBoard}</h2>
      <Specs t={t} facts={facts} />

      <h3>{t.whyTitle}</h3>
      <ul className="steps">
        {plan.steps.map((s) => (
          <li key={s.kind}>
            {stepText(t, s, plan.baseVolumeL)}{' '}
            <span className="ev">{evidenceLabel(lang, s.evidence)}</span>
          </li>
        ))}
      </ul>

      <h3>{t.rulesTitle}</h3>
      <p className={STATUS_CLASS[rules.overall]}>
        {rules.overall === 'PASS'
          ? t.rulesPass
          : rules.overall === 'WARNING'
            ? t.rulesWarning
            : t.rulesFail}
      </p>
      {notPass.length > 0 && (
        <ul className="notes">
          {notPass.map((r) => (
            <li key={r.id}>
              {ruleNote(t, r)} <span className="ev">{evidenceLabel(lang, r.evidence)}</span>
            </li>
          ))}
        </ul>
      )}

      <h3>{t.geomTitle}</h3>
      <p className={STATUS_CLASS[geometry.status]}>
        {geometry.status === 'PASS'
          ? t.geomPass
          : geometry.status === 'WARNING'
            ? t.geomWarning
            : t.geomFail}
      </p>
      <p className="muted small">{t.evidenceNote}</p>
    </div>
  );
}
