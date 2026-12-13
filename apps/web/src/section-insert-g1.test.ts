// SPDX-License-Identifier: GPL-3.0-or-later
// WP8 / finding 4.3: an inserted cross-section never carries a kink (Projects/12 §2).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBrd } from '@openshaper/io';
import {
  coeffsOf,
  crossSection,
  curveFromKnots,
  editableCrossSection,
  splineFromKnots,
  xValue,
  yValue,
} from '@openshaper/kernel';
import type { BezierBoard, CrossSection, Knot } from '@openshaper/kernel';
import { fixInsertedSection, handleAngleDeg, insertCrossSection } from '@openshaper/store';
import { describe, expect, it } from 'vitest';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const golden = (n: string): BezierBoard =>
  parseBrd(read(`../../../docs/specs/golden/${n}.brd`)).board;

/** Worst angle between the two handles of any smooth interior knot. */
const worstSmooth = (cs: CrossSection): number => {
  const ks = cs.spline.knots;
  let worst = 0;
  for (let i = 1; i < ks.length - 1; i++) {
    if (!ks[i]!.continuous) continue;
    worst = Math.max(worst, handleAngleDeg(ks[i]!) ?? 0);
  }
  return worst;
};

/** Largest distance between two sections with the same knots, sampled per segment. */
const shapeDiffCm = (a: CrossSection, b: CrossSection): number => {
  let worst = 0;
  const ka = a.spline.knots;
  const kb = b.spline.knots;
  for (let i = 0; i + 1 < ka.length; i++) {
    const ca = coeffsOf(curveFromKnots(ka[i]!, ka[i + 1]!));
    const cb = coeffsOf(curveFromKnots(kb[i]!, kb[i + 1]!));
    for (let s = 0; s <= 100; s++) {
      const t = s / 100;
      worst = Math.max(
        worst,
        Math.hypot(xValue(ca, t) - xValue(cb, t), yValue(ca, t) - yValue(cb, t)),
      );
    }
  }
  return worst;
};

describe('insertCrossSection: no kink (finding 4.3)', () => {
  it.each([
    ['shortboard', 50],
    ['longboard', 30],
  ])(
    '%s at x=%s: a neighbour has a corner there, so it is flagged one; the shape is unchanged',
    (name, x) => {
      const b = golden(name);
      const raw = editableCrossSection(b, x)!;
      expect(worstSmooth(raw)).toBeGreaterThan(0.1); // the finding, reproduced
      const { section, fixes } = fixInsertedSection(b, raw);
      expect(fixes).toHaveLength(1);
      expect(fixes[0]!.action).toBe('flag-from-neighbours');
      expect(worstSmooth(section)).toBeLessThanOrEqual(0.1);
      expect(shapeDiffCm(raw, section)).toBe(0);
      // And through the store's own insert.
      const ins = insertCrossSection(b, x)!;
      expect(worstSmooth(ins.board.crossSections[ins.index]!)).toBeLessThanOrEqual(0.1);
    },
  );

  it.each([
    ['shortboard', 30],
    ['shortboard', 100],
    ['shortboard', 150],
    ['funboard', 30],
    ['funboard', 50],
    ['funboard', 100],
    ['funboard', 150],
    ['longboard', 50],
    ['longboard', 100],
    ['longboard', 150],
  ])('%s at x=%s (clean before): the section is the same object, untouched', (name, x) => {
    const b = golden(name);
    const raw = editableCrossSection(b, x)!;
    const { section, fixes } = fixInsertedSection(b, raw);
    expect(fixes).toEqual([]);
    expect(section).toBe(raw);
  });
});

describe('fixInsertedSection: flags and corners', () => {
  const k = (
    x: number,
    y: number,
    px: number,
    py: number,
    nx: number,
    ny: number,
    c = true,
  ): Knot => ({
    end: { x, y },
    tangentToPrev: { x: px, y: py },
    tangentToNext: { x: nx, y: ny },
    continuous: c,
    other: false,
  });
  const sec = (pos: number, mid: Knot): CrossSection =>
    crossSection(pos, splineFromKnots([k(0, 0, 0, 0, 5, 0), mid, k(0, 6, 5, 6, 0, 6)]));
  const boardWith = (a: CrossSection, c: CrossSection): BezierBoard =>
    ({
      crossSections: [crossSection(0, splineFromKnots([k(0, 0, 0, 0, 0, 0)])), a, c],
    }) as unknown as BezierBoard;

  it('a bent knot smooth on one side only is flagged as a corner, not reshaped', () => {
    const a = sec(10, k(25, 3, 25, 1, 25.3, 5, false)); // corner
    const c = sec(30, k(25, 3, 25, 1, 25, 5, true)); // smooth
    const mid = sec(20, k(25, 3, 25, 1, 25.15, 5, true)); // blend took c's flag
    const { section, fixes } = fixInsertedSection(boardWith(a, c), mid);
    expect(fixes.map((f) => [f.knot, f.action])).toEqual([[1, 'flag-from-neighbours']]);
    expect(section.spline.knots[1]!.continuous).toBe(false);
    expect(section.spline.knots[1]!.tangentToPrev).toEqual(mid.spline.knots[1]!.tangentToPrev);
  });

  it('a smooth knot bent by a little (both neighbours smooth) is aligned, lengths kept', () => {
    const a = sec(10, k(25, 3, 25, 1, 25, 5));
    const c = sec(30, k(25, 3, 25, 1, 25, 5));
    const mid = sec(20, k(25, 3, 25, 1, 25.1, 5)); // 1.4° bend
    const { section, fixes } = fixInsertedSection(boardWith(a, c), mid);
    expect(fixes.map((f) => f.action)).toEqual(['aligned']);
    const m = section.spline.knots[1]!;
    expect(m.continuous).toBe(true);
    expect(handleAngleDeg(m)).toBeLessThan(1e-5); // acos near 1 limits precision
    expect(Math.hypot(m.tangentToPrev.x - 25, m.tangentToPrev.y - 3)).toBeCloseTo(2, 12);
    expect(Math.hypot(m.tangentToNext.x - 25, m.tangentToNext.y - 3)).toBeCloseTo(
      Math.hypot(0.1, 2),
      12,
    );
    expect(shapeDiffCm(mid, section)).toBeLessThan(0.05);
  });

  it('a smooth knot bent by more than 10° is a real corner: flagged, not reshaped', () => {
    const a = sec(10, k(25, 3, 25, 1, 25, 5));
    const c = sec(30, k(25, 3, 25, 1, 25, 5));
    const mid = sec(20, k(25, 3, 25, 1, 24, 5)); // 14° bend
    const { section, fixes } = fixInsertedSection(boardWith(a, c), mid);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]!.action).toBe('corner');
    expect(section.spline.knots[1]!.continuous).toBe(false);
    expect(section.spline.knots[1]!.tangentToNext).toEqual({ x: 24, y: 5 });
  });

  it('a locked knot is never reshaped', () => {
    const a = sec(10, k(25, 3, 25, 1, 25, 5));
    const c = sec(30, k(25, 3, 25, 1, 25, 5));
    const bent = { ...k(25, 3, 25, 1, 25.2, 5), lock: { next: { x: 0.1, y: 0.99 } } };
    const mid = sec(20, bent);
    const { section, fixes } = fixInsertedSection(boardWith(a, c), mid);
    expect(fixes).toEqual([]);
    expect(section).toBe(mid);
  });
});
