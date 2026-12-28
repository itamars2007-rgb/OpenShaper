import { getLength, getMaxWidth, getThicknessAtPos } from '@openshaper/kernel';
import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import type { Family } from '../library';
import { docsAvailable, grovelerFromDocs } from './docs';
import { runFit } from './run';
import { applyShape, finChoices, shapeOf, shapeRanges, type Shape } from './shape';
import { ROCKER_TOLERANCE_CM, TweakRefused } from './tweak';

describe.skipIf(!docsAvailable)('shape controls', () => {
  const family: Family = grovelerFromDocs();
  const store = createBoardStore();
  const out = runFit(store, family, {
    weightKg: 80,
    level: 'advanced',
    waves: 'small',
    paddle: 'average',
  });
  if (out.status !== 'fitted') throw new Error('80 kg must fit');
  const fitted = store.getState().board!;
  const ranges = shapeRanges(family.rules);
  const start = shapeOf(out.facts);
  const run = (patch: Partial<Shape>) =>
    applyShape(store, fitted, { ...start, ...patch }, ranges, family.rules, { tail: 'Squash' });
  const geometryOk = (r: ReturnType<typeof run>) => expect(r.geometry.fail).toBe(0);

  it('slider ranges come from the family rules, in display order', () => {
    expect(ranges.map((r) => [r.id, r.ruleId, r.hard])).toEqual([
      ['lengthCm', 'G-L', [150, 185]],
      ['widthCm', 'G-W', [47, 56]],
      ['widePointOffsetCm', 'G-WP', [-2.5, 6]],
      ['n12Ratio', 'G-N12', [0.6, 0.78]],
      ['t12Ratio', 'G-T12', [0.7, 0.86]],
      ['noseRockerCm', 'G-RN', [7, 12.5]],
      ['tailRockerCm', 'G-RT', [3, 6]],
      ['volumeL', 'G-V', [22, 48]],
    ]);
    expect(finChoices(family.rules)).toEqual([
      { setup: '5-fin', preferred: true },
      { setup: 'thruster', preferred: false },
      { setup: 'quad', preferred: false },
    ]);
  });

  it('the fitted values are a no-op', () => {
    const r = run({});
    expect(r.facts.lengthCm).toBeCloseTo(out.facts.lengthCm, 6);
    expect(r.facts.volumeL).toBeCloseTo(out.facts.volumeL, 2);
    geometryOk(r);
  }, 60_000);

  it('length and width move; the volume is kept, the thickness follows', () => {
    const r = run({ lengthCm: 175, widthCm: 52.5 });
    expect(Math.abs(r.facts.lengthCm - 175)).toBeLessThan(0.05);
    expect(Math.abs(r.facts.maxWidthCm - 52.5)).toBeLessThan(0.05);
    expect(Math.abs(r.facts.volumeL - start.volumeL)).toBeLessThan(0.02);
    expect(r.facts.maxThicknessCm).toBeLessThan(out.facts.maxThicknessCm);
    geometryOk(r);
  }, 60_000);

  it('wide point, N12 and T12 reach their values; length and width stay', () => {
    const r = run({ widePointOffsetCm: 4.5, n12Ratio: 0.7, t12Ratio: 0.8 });
    expect(Math.abs(r.facts.widePointXCm - r.facts.lengthCm / 2 - 4.5)).toBeLessThan(0.1);
    expect(Math.abs(r.facts.n12WidthCm / r.facts.maxWidthCm - 0.7)).toBeLessThan(0.003);
    expect(Math.abs(r.facts.t12WidthCm / r.facts.maxWidthCm - 0.8)).toBeLessThan(0.003);
    expect(r.facts.lengthCm).toBeCloseTo(out.facts.lengthCm, 6);
    expect(Math.abs(r.facts.maxWidthCm - out.facts.maxWidthCm)).toBeLessThan(0.05);
    expect(Math.abs(r.facts.volumeL - start.volumeL)).toBeLessThan(0.02);
    geometryOk(r);
  }, 120_000);

  it('reaches the asked rocker and keeps length, width, volume and thickness', () => {
    const r = run({ noseRockerCm: 10.5, tailRockerCm: 4.0 });
    expect(Math.abs(r.facts.noseRockerCm - 10.5)).toBeLessThan(ROCKER_TOLERANCE_CM);
    expect(Math.abs(r.facts.tailRockerCm - 4.0)).toBeLessThan(ROCKER_TOLERANCE_CM);
    expect(r.facts.lengthCm).toBeCloseTo(out.facts.lengthCm, 6);
    expect(r.facts.maxWidthCm).toBeCloseTo(out.facts.maxWidthCm, 6);
    expect(Math.abs(r.facts.volumeL - start.volumeL)).toBeLessThan(0.02);
    expect(Math.abs(r.facts.maxThicknessCm - out.facts.maxThicknessCm)).toBeLessThan(0.05);
    geometryOk(r);
    expect(r.rules.results.find((x) => x.id === 'G-RN')?.status).toBe('PASS');
  }, 60_000);

  it('volume moves the thickness only', () => {
    const r = run({ volumeL: 33 });
    expect(Math.abs(r.facts.volumeL - 33)).toBeLessThan(0.02);
    expect(r.facts.maxThicknessCm).toBeGreaterThan(out.facts.maxThicknessCm);
    expect(r.facts.lengthCm).toBeCloseTo(out.facts.lengthCm, 6);
    geometryOk(r);
  }, 60_000);

  it('rails by zone and fins', () => {
    const r = run({
      rails: { nose: 'template', center: 'boxy', tail: '50-50-soft' },
      finSetup: 'thruster',
    });
    expect(r.facts.finSetup).toBe('thruster');
    expect(store.getState().board!.fins.setup).toBe('thruster');
    expect(Math.abs(r.facts.volumeL - start.volumeL)).toBeLessThan(0.02);
    geometryOk(r);
  }, 60_000);

  it('a value in the soft margin warns, it does not refuse', () => {
    const r = run({ noseRockerCm: 12, lengthCm: 180 });
    expect(r.rules.results.find((x) => x.id === 'G-RN')?.status).toBe('WARNING');
    expect(r.rules.results.find((x) => x.id === 'G-L')?.status).toBe('WARNING');
    geometryOk(r);
  }, 60_000);

  it('never piles up: going back gives the fitted board again', () => {
    run({ noseRockerCm: 8, lengthCm: 175, n12Ratio: 0.7 });
    const r = run({});
    expect(r.facts.noseRockerCm).toBeCloseTo(out.facts.noseRockerCm, 6);
    expect(getLength(store.getState().board!)).toBeCloseTo(getLength(fitted), 9);
    expect(getMaxWidth(store.getState().board!)).toBeCloseTo(getMaxWidth(fitted), 9);
    expect(getThicknessAtPos(store.getState().board!, 80)).toBeCloseTo(
      getThicknessAtPos(fitted, 80),
      9,
    );
  }, 60_000);

  it('stops at the hard limit (user 2026-12-28)', () => {
    expect(() => run({ noseRockerCm: 13 })).toThrow(TweakRefused);
    expect(() => run({ lengthCm: 186 })).toThrow(TweakRefused);
    expect(() => run({ t12Ratio: 0.9 })).toThrow(TweakRefused);
  });
});
