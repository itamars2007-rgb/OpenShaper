import { readBoardJson } from '@openshaper/io';
import { getLength, getMaxWidth, getThicknessAtPos } from '@openshaper/kernel';
import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import type { Family } from '../library';
import { docsAvailable, readDoc, readJson } from './docs';
import { runFit } from './run';
import { ROCKER_TOLERANCE_CM, TweakRefused, applyTweaks, tweakRanges } from './tweak';

describe.skipIf(!docsAvailable)('rocker tweaks', () => {
  const family: Family = {
    template: readBoardJson(readDoc('Board-Library/05-Groveler/groveler-ref_v1.0.built.board'))
      .board,
    fitRule: readJson('Board-Library/05-Groveler/groveler.fit.json'),
    rules: readJson('Board-Library/05-Groveler/groveler.rules.json'),
    tail: 'Squash',
  };
  const store = createBoardStore();
  const out = runFit(store, family, {
    weightKg: 80,
    level: 'advanced',
    waves: 'small',
    paddle: 'average',
  });
  if (out.status !== 'fitted') throw new Error('80 kg must fit');
  const fitted = store.getState().board!;
  const ranges = tweakRanges(family.rules);
  const targets = {
    lengthCm: out.plan.lengthCm,
    widthCm: out.plan.widthCm,
    volumeL: out.plan.volumeL,
  };
  const run = (nose: number, tail: number) =>
    applyTweaks(
      store,
      fitted,
      { noseRockerCm: nose, tailRockerCm: tail },
      ranges,
      family.rules,
      { tail: 'Squash' },
      targets,
    );

  it('slider ranges come from G-RN and G-RT', () => {
    expect(ranges.map((r) => [r.id, r.hard, r.soft])).toEqual([
      ['noseRockerCm', [7, 12.5], [8.9, 10.8]],
      ['tailRockerCm', [3, 6], [3.8, 5.1]],
    ]);
  });

  it('reaches the asked rocker and keeps length, width, volume and thickness', () => {
    const r = run(10.5, 4.0);
    expect(Math.abs(r.facts.noseRockerCm - 10.5)).toBeLessThan(ROCKER_TOLERANCE_CM);
    expect(Math.abs(r.facts.tailRockerCm - 4.0)).toBeLessThan(ROCKER_TOLERANCE_CM);
    expect(r.facts.lengthCm).toBeCloseTo(out.facts.lengthCm, 6);
    expect(r.facts.maxWidthCm).toBeCloseTo(out.facts.maxWidthCm, 6);
    expect(Math.abs(r.facts.volumeL - out.plan.volumeL)).toBeLessThan(0.02);
    expect(Math.abs(r.facts.maxThicknessCm - out.facts.maxThicknessCm)).toBeLessThan(0.05);
    expect(r.geometry.fail).toBe(0);
    expect(r.rules.results.find((x) => x.id === 'G-RN')?.status).toBe('PASS');
  }, 60_000);

  it('a value in the soft margin gives the rule warning', () => {
    const r = run(12, 4.4);
    expect(r.rules.results.find((x) => x.id === 'G-RN')?.status).toBe('WARNING');
    expect(r.geometry.fail).toBe(0);
  }, 60_000);

  it('never piles up: going back gives the fitted board again', () => {
    run(8, 5.5);
    const r = run(out.facts.noseRockerCm, out.facts.tailRockerCm);
    expect(r.facts.noseRockerCm).toBeCloseTo(out.facts.noseRockerCm, 6);
    expect(getLength(store.getState().board!)).toBeCloseTo(getLength(fitted), 9);
    expect(getMaxWidth(store.getState().board!)).toBeCloseTo(getMaxWidth(fitted), 9);
    expect(getThicknessAtPos(store.getState().board!, 80)).toBeCloseTo(
      getThicknessAtPos(fitted, 80),
      9,
    );
  }, 60_000);

  it('refuses a value beyond the hard limit', () => {
    expect(() => run(13, 4.4)).toThrow(TweakRefused);
  });
});
