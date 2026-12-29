import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import { fileMeta } from '../downloads';
import { evidenceLabel, markName, STRINGS } from '../i18n';
import { Session } from '../session';
import { docsAvailable, grovelerFromDocs, readDoc, readJson } from './docs';
import { buildExplanations, directionOf, positionOf, railNotes, type Sentence } from './explain';
import { rangeMark } from './range-mark';
import type { RulesReport } from './rules-check';
import { finChoices, RAIL_IDS, shapeRanges, type NumberRange } from './shape';
import type { FamilyIndex } from './types';

const RANGE: NumberRange = {
  id: 'lengthCm',
  ruleId: 'G-L',
  hard: [150, 185],
  soft: [155, 178],
  evidence: '',
  step: 0.5,
};

describe('position and direction', () => {
  it('places a value against the usual band, ends included', () => {
    expect([154.9, 155, 178, 178.1].map((v) => positionOf(RANGE, v))).toEqual([
      'low',
      'in',
      'in',
      'high',
    ]);
  });

  it('ignores a move smaller than half a step', () => {
    expect(directionOf(RANGE, 170.1, 170)).toBeNull();
    expect(directionOf(RANGE, 171, 170)).toBe('more');
    expect(directionOf(RANGE, 169, 170)).toBe('less');
  });
});

describe('rangeMark', () => {
  const report = (...s: [string, 'PASS' | 'WARNING' | 'FAIL', boolean?][]): RulesReport => ({
    family: 'x',
    overall: 'WARNING',
    results: s.map(([id, status, choice]) => ({
      id,
      metric: id,
      value: 1,
      hard: choice ? undefined : [0, 2],
      status,
      evidence: '',
    })),
  });

  it('leaves out what the template carries, and choices', () => {
    expect(rangeMark(report(['A', 'WARNING'], ['F', 'WARNING', true]), ['A'])).toBeNull();
    expect(rangeMark(report(['A', 'WARNING'], ['B', 'WARNING']), ['A'])).toEqual({
      level: 'unusual',
      ids: ['B'],
    });
  });

  it('always marks a value past a hard limit, a template note too', () => {
    expect(rangeMark(report(['A', 'FAIL'], ['B', 'WARNING']), ['A'])).toEqual({
      level: 'outside',
      ids: ['A'],
    });
  });
});

describe.skipIf(!docsAvailable)('the explanations in the library', () => {
  const family = grovelerFromDocs();
  const ex = family.explanations!;

  const check = (where: string, notes: Sentence[] | undefined) => {
    expect(notes?.length, where).toBeGreaterThan(0);
    for (const n of notes!) {
      expect(n.he.trim(), where).not.toBe('');
      expect(n.en.trim(), where).not.toBe('');
      // Either a source and an evidence tag we can show in English, or neither.
      expect(n.evidence === null, where).toBe(n.source === null);
      if (n.evidence) expect(evidenceLabel('en', n.evidence), where).toMatch(/^\[[a-z ]+\]$/);
      if (n.source) expect(n.source.quote.trim(), where).not.toBe('');
    }
  };

  it('has approved texts, with sources, for every control', () => {
    expect(ex).not.toBeNull();
    for (const r of shapeRanges(family.rules)) {
      check(r.id, ex.general.parameters[r.id]?.more);
      check(r.id, ex.general.parameters[r.id]?.less);
      check(r.id, ex.family.parameters[r.id]);
    }
    check('rails', ex.general.choices.rails.about);
    for (const id of RAIL_IDS) check(id, ex.general.choices.rails.options[id]);
    for (const f of finChoices(family.rules))
      check(f.setup, ex.general.choices.fins.options[f.setup]);
    check('family rails', ex.family.choices.rails);
    check('family fins', ex.family.choices.fins);
    check('tail', ex.family.fixed.tail);
    check('bottom', ex.family.fixed.bottom);
  });

  it('has a name in both languages for every range rule', () => {
    for (const r of family.rules.rules) {
      expect(STRINGS.en[markName(r.id)], r.id).toBeTruthy();
      expect(STRINGS.he[markName(r.id)], r.id).toBeTruthy();
    }
  });

  it('are not used until both files are approved', () => {
    const index = readJson<FamilyIndex>('Board-Library/families.json');
    const general = readDoc(index.explanations!);
    const fam = readDoc(index.families[0]!.explain!);
    const draft = (s: string) => s.replace('"status": "approved"', '"status": "draft"');
    expect(buildExplanations(general, fam)).not.toBeNull();
    expect(buildExplanations(draft(general), fam)).toBeNull();
    expect(buildExplanations(general, draft(fam))).toBeNull();
  });

  it('lists each picked rail once', () => {
    const r = railNotes(ex, { nose: 'boxy', center: 'boxy', tail: 'template' });
    expect(r.picked.map((p) => p.id)).toEqual(['boxy']);
  });

  it('marks the board only after it leaves the usual ranges, in the file too', () => {
    const session = new Session(createBoardStore(), [family]);
    expect(session.mark).toBeNull();
    const out = session.fit({ weightKg: 80, level: 'advanced', waves: 'small', paddle: 'average' });
    if (out.status !== 'fitted') throw new Error('not fitted');
    expect(out.rules.overall).toBe('WARNING'); // the template's own note
    expect(session.mark).toBeNull();
    expect(fileMeta(out.facts, session.mark).comments).not.toMatch(/usual range/);

    const changed = session.setShape({ ...session.get().tweaks!, noseRockerCm: 12 });
    expect(session.mark).toEqual({ level: 'unusual', ids: ['G-RN'] });
    expect(fileMeta(changed.facts, session.mark).comments).toMatch(
      /Outside the usual range of its family in: nose rocker\.$/,
    );
    session.setShape(session.get().base!.tweaks);
    expect(session.mark).toBeNull();
  }, 30_000);
});
