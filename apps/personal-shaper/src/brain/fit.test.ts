import { describe, expect, it } from 'vitest';
import { interpolate, planFit } from './fit';
import { docsAvailable, readJson } from './docs';
import type { FitRule, RiderAnswers } from './types';

describe('interpolate', () => {
  const xs = [65, 80, 95];
  const ys = [26, 31.5, 35.5];
  it('hits the anchors and goes linear between them', () => {
    expect(interpolate(xs, ys, 65)).toBeCloseTo(26, 9);
    expect(interpolate(xs, ys, 80)).toBeCloseTo(31.5, 9);
    expect(interpolate(xs, ys, 72.5)).toBeCloseTo(28.75, 9);
  });
  it('extends with the end slopes', () => {
    expect(interpolate(xs, ys, 50)).toBeCloseTo(26 - 5.5, 9);
    expect(interpolate(xs, ys, 110)).toBeCloseTo(35.5 + 4, 9);
  });
});

describe.skipIf(!docsAvailable)('planFit with groveler.fit.json', () => {
  const rule = readJson<FitRule>('Board-Library/05-Groveler/groveler.fit.json');
  const ref: Omit<RiderAnswers, 'weightKg'> = {
    level: 'advanced',
    waves: 'small',
    paddle: 'average',
  };

  it.each([
    [65, 162.6, 49.5, 26],
    [80, 170.2, 51.4, 31.5],
    [95, 177.8, 53.3, 35.5],
  ])('reference rider %i kg gets the T1 variation targets', (kg, L, W, V) => {
    const p = planFit(rule, { ...ref, weightKg: kg });
    expect(p.status).toBe('ok');
    if (p.status !== 'ok') return;
    expect(p.lengthCm).toBeCloseTo(L, 9);
    expect(p.widthCm).toBeCloseTo(W, 9);
    expect(p.volumeL).toBeCloseTo(V, 9);
  });

  it('applies the factors to volume only', () => {
    const p = planFit(rule, {
      weightKg: 80,
      level: 'intermediate',
      waves: 'small',
      paddle: 'weak',
    });
    if (p.status !== 'ok') throw new Error('refused');
    expect(p.lengthCm).toBeCloseTo(170.2, 9);
    expect(p.volumeL).toBeCloseTo(Math.round(31.5 * 1.08 * 1.05 * 10) / 10, 9);
    expect(p.steps.map((s) => s.kind)).toEqual(['anchor', 'level', 'paddle', 'waves']);
  });

  it('refuses a beginner, big waves and an impossible weight', () => {
    expect(planFit(rule, { ...ref, weightKg: 80, level: 'beginner' })).toMatchObject({
      status: 'refused',
      reason: 'level',
    });
    expect(planFit(rule, { ...ref, weightKg: 80, waves: 'big' })).toMatchObject({
      status: 'refused',
      reason: 'waves',
    });
    expect(planFit(rule, { ...ref, weightKg: 300 })).toMatchObject({
      status: 'refused',
      reason: 'weight',
    });
  });
});
