// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBoardJson } from '@openshaper/io';
import { knot, vec2 } from '@openshaper/kernel';
import type { Knot } from '@openshaper/kernel';
import { describe, expect, test } from 'vitest';
import { sectionProfile } from './section-profile';
import type { SectionProfile } from './section-profile';

/** A section of straight segments: handles a third of the way along each one. */
function poly(points: readonly [number, number][]): Knot[] {
  return points.map(([x, y], i) => {
    const prev = points[i - 1] ?? points[i]!;
    const next = points[i + 1] ?? points[i]!;
    return knot(
      vec2(x, y),
      vec2(x + (prev[0] - x) / 3, y + (prev[1] - y) / 3),
      vec2(x + (next[0] - x) / 3, y + (next[1] - y) / 3),
      false,
    );
  });
}

/** Stringer → bottom points → tuck at x=24 → rail up to the apex at x=25 → deck. */
const section = (bottom: readonly [number, number][]): Knot[] => {
  const edge = bottom[bottom.length - 1]![1];
  return poly([[0, 0], ...bottom, [25, edge + 2], [20, 6], [0, 6]]);
};

const measure = (knots: Knot[]): SectionProfile => {
  const r = sectionProfile(knots);
  if (!r.ok) throw new Error(r.reason);
  return r;
};

describe('sectionProfile: bottom types', () => {
  test('flat', () => {
    const p = measure(section([[24, 0]]));
    expect(p.type).toBe('Flat');
    expect(p.profileMm).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(p.halfWidthCm).toBe(25);
    expect(p.tuckAt).toBeCloseTo(0.96, 3);
  });

  test('single concave: falls to the tuck, depth negative', () => {
    const p = measure(section([[24, -0.4]]));
    expect(p.type).toBe('Single');
    expect(p.monotonic).toBe(true);
    expect(p.profileMm[9]).toBeCloseTo(-3.75, 2);
    expect(p.depthMm).toBeCloseTo(-4, 2);
    expect(p.lowestAt).toBeCloseTo(0.96, 2);
    expect(p.chordDevMm).toBe(0);
  });

  test('vee: rises to the tuck, depth positive', () => {
    const p = measure(section([[24, 0.3]]));
    expect(p.type).toBe('Vee');
    expect(p.depthMm).toBeCloseTo(3, 1);
  });

  test('double concave: rises then falls, depth is the height above the chord', () => {
    const p = measure(
      section([
        [12, 0.3],
        [24, -0.1],
      ]),
    );
    expect(p.type).toBe('Double');
    expect(p.monotonic).toBe(false);
    // Measured at the 0.1 stations: at 0.5w (12.5 cm) y = 0.3 - 0.4·0.5/12 = 0.2833 cm and
    // the chord to y(0.9w) = -0.05 cm is at -0.0278 cm there, so 3.11 mm above it.
    expect(p.chordDevMm).toBeCloseTo(3.11, 2);
  });

  test('rolled: a belly below the chord', () => {
    const p = measure(
      section([
        [12, -0.3],
        [24, 0],
      ]),
    );
    expect(p.type).toBe('Rolled');
    expect(p.chordDevMm).toBeLessThan(0.5);
  });

  test('a concave shallower than 0.5 mm reads as flat', () => {
    expect(measure(section([[24, -0.04]])).type).toBe('Flat');
    expect(measure(section([[24, -0.06]])).type).toBe('Single');
  });
});

describe('sectionProfile: tuck and edge cases', () => {
  test('the rise of the rail is not part of the bottom', () => {
    // The rail climbs 2 cm from the tuck; a deeper concave still reads at the tuck.
    const p = measure(section([[24, -0.4]]));
    expect(p.tuckAt).toBeCloseTo(0.96, 3);
    expect(p.depthMm).toBeLessThan(0);
  });

  test('a gentle rise inside the inner half is not taken for the tuck', () => {
    // Rises 1 in 5 up to 0.2w, then flat: the tuck is still at the rail.
    const p = measure(
      section([
        [5, 1],
        [24, 1],
      ]),
    );
    expect(p.tuckAt).toBeCloseTo(0.96, 3);
  });

  test('no rise before the apex: the tuck is the apex', () => {
    const p = measure(
      poly([
        [0, 0],
        [25, 0.1],
        [0, 6],
      ]),
    );
    expect(p.tuckAt).toBe(1);
  });

  test('a bottom branch that turns back is not measured', () => {
    const r = sectionProfile(
      poly([
        [0, 0],
        [10, 0],
        [8, -0.1],
        [25, 0],
        [0, 6],
      ]),
    );
    expect(r.ok).toBe(false);
  });

  test('degenerate sections are not measured', () => {
    expect(sectionProfile(poly([[0, 0]])).ok).toBe(false);
    expect(
      sectionProfile(
        poly([
          [0, 0],
          [0, 6],
        ]),
      ).ok,
    ).toBe(false);
  });
});

describe('sectionProfile: Retro Fish against Board-Geometry-Standard §13.2', () => {
  const board = readBoardJson(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'retro-fish.board.json'), 'utf8'),
  ).board;
  const interior = board.crossSections.slice(1, -1).map((c) => ({
    x: c.position,
    p: measure(c.spline.knots as Knot[]),
  }));

  // x, y at 0.3 / 0.6 / 0.9 of w (mm), type, depth, lowestAt — from §13.2.
  const table: [number, [number, number, number], string, number, number][] = [
    [0.84, [0.29, 0.78, 1.35], 'Vee', 1.5, 0.98],
    [26.77, [-0.71, -2.14, -3.7], 'Single', -3.8, 0.93],
    [81.43, [-0.65, -2.11, -3.91], 'Single', -4.0, 0.92],
    [138.33, [-0.25, -0.82, -1.48], 'Single', -1.5, 0.92],
    [162.81, [0.02, 0.04, 0.05], 'Flat', 0.1, 0.92],
  ];

  test('five interior sections', () => {
    expect(interior.map((s) => Math.round(s.x * 100) / 100)).toEqual(table.map((r) => r[0]));
  });

  test.each(table)('x=%s', (x, ys, type, depth, at) => {
    const { p } = interior.find((s) => Math.abs(s.x - x) < 0.01)!;
    expect(Math.abs(p.profileMm[3]! - ys[0])).toBeLessThanOrEqual(0.05);
    expect(Math.abs(p.profileMm[6]! - ys[1])).toBeLessThanOrEqual(0.05);
    expect(Math.abs(p.profileMm[9]! - ys[2])).toBeLessThanOrEqual(0.05);
    expect(p.type).toBe(type);
    expect(Math.abs(p.depthMm - depth)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(p.lowestAt - at)).toBeLessThanOrEqual(0.01);
  });
});
