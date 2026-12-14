import { readBoardJson } from '@openshaper/io';
import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import { applyFit } from './apply';
import { docsAvailable, readDoc, readJson } from './docs';
import { planFit } from './fit';
import { checkFamilyRules } from './rules-check';
import type { FamilyRules, FitRule, RiderAnswers } from './types';

// The end-to-end fit against the T1 variation test (Validation/T1-Groveler).
describe.skipIf(!docsAvailable)('applyFit on the Groveler template', () => {
  const template = readBoardJson(
    readDoc('Board-Library/05-Groveler/groveler-ref_v1.0.built.board'),
  ).board;
  const fitRule = readJson<FitRule>('Board-Library/05-Groveler/groveler.fit.json');
  const rules = readJson<FamilyRules>('Board-Library/05-Groveler/groveler.rules.json');
  const ref: Omit<RiderAnswers, 'weightKg'> = {
    level: 'advanced',
    waves: 'small',
    paddle: 'average',
  };

  const run = (a: RiderAnswers) => {
    const plan = planFit(fitRule, a);
    if (plan.status !== 'ok') throw new Error('refused: ' + plan.why);
    const store = createBoardStore();
    const applied = applyFit(store, template, plan, { tail: 'Squash' });
    return { plan, applied, report: checkFamilyRules(rules, applied.facts) };
  };

  it.each([
    ['R65', 65, ['G-C']],
    ['R80', 80, ['G-C']],
    ['R95', 95, ['G-T', 'G-C']],
  ] as const)(
    '%s matches the T1 variation board',
    (name, kg, warnings) => {
      const t1 = readJson<{
        lengthCm: number;
        maxWidthCm: number;
        maxThicknessCm: number;
        volumeL: number;
        noseRockerCm: number;
        tailRockerCm: number;
      }>(`Validation/T1-Groveler/facts-${name}.json`);
      const { applied, report } = run({ ...ref, weightKg: kg });
      const f = applied.facts;
      expect(f.lengthCm).toBeCloseTo(t1.lengthCm, 2);
      expect(f.maxWidthCm).toBeCloseTo(t1.maxWidthCm, 2);
      expect(Math.abs(f.volumeL - t1.volumeL)).toBeLessThan(0.02);
      expect(Math.abs(f.maxThicknessCm - t1.maxThicknessCm)).toBeLessThan(0.02);
      expect(f.noseRockerCm).toBeCloseTo(9.5, 3);
      expect(f.tailRockerCm).toBeCloseTo(4.4, 3);
      expect(Math.abs(applied.volumeErrorL)).toBeLessThan(0.01);
      expect(report.overall).toBe('WARNING');
      expect(report.results.filter((r) => r.status !== 'PASS').map((r) => r.id)).toEqual([
        ...warnings,
      ]);
    },
    30_000,
  );

  it('a 115 kg rider fails the family rules (the board is refused, not rounded)', () => {
    const { report } = run({ ...ref, weightKg: 115 });
    expect(report.overall).toBe('FAIL');
    expect(report.results.find((r) => r.id === 'G-L')?.status).toBe('FAIL');
  }, 30_000);
});
