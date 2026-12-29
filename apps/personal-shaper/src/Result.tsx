import type { ReactNode } from 'react';
import type { Choice } from './brain/choose';
import type { FitOutcome } from './brain/run';
import type { FitStep } from './brain/fit';
import type { BoardFacts, RuleResult } from './brain/rules-check';
import type { Level, Paddle, Waves } from './brain/types';
import type { RangeMark } from './brain/range-mark';
import { evidenceLabel, fill, markName, type Lang, type StringKey } from './i18n';
import { feetText, inchesText } from './format';

type T = Record<StringKey, string>;

/** Shown wherever the board is, once it left the family's usual ranges. */
export function MarkBadge({ t, mark, full }: { t: T; mark: RangeMark | null; full?: boolean }) {
  if (!mark) return null;
  return (
    <span className={`mark ${mark.level}`}>
      <span aria-hidden>!</span>
      <span>
        {t[`mark_${mark.level}`]}
        {full && ': ' + mark.ids.map((id) => t[markName(id)]).join(', ')}
      </span>
    </span>
  );
}
type Facts = Pick<BoardFacts, 'lengthCm' | 'maxWidthCm' | 'maxThicknessCm' | 'volumeL'>;

/** Dimension tiles: length as the hero, then width, thickness and volume. */
export function Specs({ t, facts }: { t: T; facts: Facts }) {
  return (
    <div className="tiles">
      <div className="tile hero">
        <div className="label">{t.length}</div>
        <div className="value" dir="ltr">
          {feetText(facts.lengthCm)}
        </div>
        <div className="sub" dir="ltr">
          {facts.lengthCm.toFixed(1)} cm
        </div>
      </div>
      <div className="tile">
        <div className="label">{t.width}</div>
        <div className="value" dir="ltr">
          {inchesText(facts.maxWidthCm)}
        </div>
        <div className="sub" dir="ltr">
          {facts.maxWidthCm.toFixed(1)} cm
        </div>
      </div>
      <div className="tile">
        <div className="label">{t.thickness}</div>
        <div className="value" dir="ltr">
          {inchesText(facts.maxThicknessCm)}
        </div>
        <div className="sub" dir="ltr">
          {facts.maxThicknessCm.toFixed(2)} cm
        </div>
      </div>
      <div className="tile hero">
        <div className="label">{t.volume}</div>
        <div className="value">
          {facts.volumeL.toFixed(1)}
          <small>{t.liters}</small>
        </div>
      </div>
    </div>
  );
}

const pct = (f: number) => {
  const p = Math.round((f - 1) * 100);
  return p === 0 ? '±0%' : `${p > 0 ? '+' : '-'}${Math.abs(p)}%`;
};

function stepText(t: T, s: FitStep, baseL: number): string {
  if (s.kind === 'anchor') return fill(t.st_anchor, { value: s.value, base: baseL.toFixed(1) });
  if (s.kind === 'request') {
    const [length = '', width = '', volume = ''] = s.value.split('|');
    return fill(t.st_request, { length, width, volume });
  }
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

const LOOK = {
  PASS: { cls: 'ok', icon: '✓' },
  WARNING: { cls: 'note', icon: '!' },
  FAIL: { cls: 'bad', icon: '✕' },
} as const;

function Status({
  what,
  status,
  verdict,
}: {
  what: string;
  status: 'PASS' | 'WARNING' | 'FAIL';
  verdict: string;
}) {
  const look = LOOK[status];
  return (
    <div className={`status ${look.cls}`}>
      <span className="icon" aria-hidden>
        {look.icon}
      </span>
      <span className="what">{what}</span>
      <span className="verdict">{verdict}</span>
    </div>
  );
}

/** Which family the board comes from, and why the others were not chosen. */
function FamilyWhy({ t, choice, names }: { t: T; choice: Choice; names: Record<string, string> }) {
  const others = choice.considered.filter((c) => c.id !== choice.chosen);
  return (
    <>
      <h3 className="section">{t.familyTitle}</h3>
      <ul className="steps">
        {choice.considered
          .filter((c) => c.id === choice.chosen)
          .map((c) => (
            <li key={c.id}>
              <span className="txt">
                {fill(t.fam_chosen, { name: names[c.id] ?? c.id })}
                {c.eligible &&
                  c.matches.map((m) => ' ' + t[`fam_match_${m}` as StringKey]).join('')}
              </span>
            </li>
          ))}
        {others.map((c) => (
          <li key={c.id}>
            <span className="txt muted">
              {c.eligible
                ? fill(t.fam_other, { name: names[c.id] ?? c.id })
                : fill(t[`fam_no_${c.reason}` as StringKey], { name: names[c.id] ?? c.id })}
            </span>
          </li>
        ))}
      </ul>
      {choice.considered.length === 1 && <p className="muted small">{t.fam_only}</p>}
    </>
  );
}

export function Result({
  t,
  lang,
  outcome,
  familyName,
  choice,
  names,
  mark,
  children,
}: {
  t: T;
  lang: Lang;
  outcome: FitOutcome;
  /** The family the board comes from. */
  familyName: string;
  choice: Choice | null;
  /** Family id to display name, for the choice reasons. */
  names: Record<string, string>;
  mark: RangeMark | null;
  /** Shown under the dimensions of a fitted board (the shape tweaks). */
  children?: ReactNode;
}) {
  if (outcome.status === 'refused') {
    const key = `rf_${outcome.plan.reason}` as StringKey;
    return (
      <div className="refused">
        <h2>{t.refusedTitle}</h2>
        <p>{t[key]}</p>
        <p className="muted small" style={{ marginTop: 10 }}>
          {t.comingSoon}
        </p>
      </div>
    );
  }
  const notPass = outcome.rules.results.filter(
    (r) => r.status === 'WARNING' || r.status === 'FAIL',
  );
  if (outcome.status === 'out-of-family') {
    return (
      <>
        <div className="refused">
          <h2>{t.refusedTitle}</h2>
          <p>{t.rf_rules}</p>
        </div>
        <ul className="notes bad">
          {notPass.map((r) => (
            <li key={r.id}>
              <span className="txt">{ruleNote(t, r)}</span>
            </li>
          ))}
        </ul>
        <p className="muted small">{t.comingSoon}</p>
      </>
    );
  }
  const { plan, facts, rules, geometry } = outcome;
  const rulesVerdict =
    rules.overall === 'PASS'
      ? t.rulesPass
      : rules.overall === 'WARNING'
        ? t.rulesWarning
        : t.rulesFail;
  const geomVerdict =
    geometry.status === 'PASS'
      ? t.geomPass
      : geometry.status === 'WARNING'
        ? t.geomWarning
        : t.geomFail;
  return (
    <>
      <div className="eyebrow">
        {t.fittedFor}
        <span className="badge">
          <span className="dot" />
          {fill(t.familyBadge, { name: familyName })}
        </span>
      </div>
      <h2 className="title">{t.yourBoard}</h2>
      <MarkBadge t={t} mark={mark} full />
      <Specs t={t} facts={facts} />
      {children && (
        <>
          <h3 className="section">{t.tweaksTitle}</h3>
          {children}
        </>
      )}

      {choice && <FamilyWhy t={t} choice={choice} names={names} />}

      <h3 className="section">{t.whyTitle}</h3>
      <ul className="steps">
        {plan.steps.map((s) => (
          <li key={s.kind}>
            <span className="txt">{stepText(t, s, plan.baseVolumeL)}</span>
            <span className="chip-ev">
              {s.kind === 'request' ? t.ev_request : evidenceLabel(lang, s.evidence)}
            </span>
          </li>
        ))}
      </ul>

      <h3 className="section">{t.checksTitle}</h3>
      <Status what={t.rulesTitle} status={rules.overall} verdict={rulesVerdict} />
      {notPass.length > 0 && (
        <ul className="notes">
          {notPass.map((r) => (
            <li key={r.id}>
              <span className="txt">{ruleNote(t, r)}</span>
              <span className="chip-ev">{evidenceLabel(lang, r.evidence)}</span>
            </li>
          ))}
        </ul>
      )}
      <Status what={t.geomTitle} status={geometry.status} verdict={geomVerdict} />
      <p className="muted small">{t.evidenceNote}</p>
    </>
  );
}
