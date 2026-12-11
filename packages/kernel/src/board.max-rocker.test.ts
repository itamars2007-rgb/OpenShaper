// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The board's max rocker scans every bottom segment. Legacy `getMaxRocker` skipped the
 * last one, so the nose rocker (almost always the highest point, and always in the last
 * segment) was missed and the tail rocker was reported instead. Analytic oracle:
 * straight segments, whose max y is their larger endpoint. See docs/specs/divergences.md.
 */
import { describe, expect, it } from 'vitest';
import { splineFromKnots } from './bezier-spline';
import { board, getLegacyMaxRocker, getMaxRocker } from './board';
import { crossSection } from './cross-section';
import { knot } from './knot';
import { vec2 } from './vec2';

/** A straight polyline: each segment's handles sit on its chord. */
const straight = (pts: [number, number][]) =>
  splineFromKnots(
    pts.map(([x, y], i) => {
      const prev = pts[i - 1] ?? pts[i]!;
      const next = pts[i + 1] ?? pts[i]!;
      return knot(
        vec2(x, y),
        vec2(x + (prev[0] - x) / 3, y + (prev[1] - y) / 3),
        vec2(x + (next[0] - x) / 3, y + (next[1] - y) / 3),
      );
    }),
  );

const withBottom = (bottom: ReturnType<typeof straight>) => {
  const outline = straight([
    [0, 10],
    [100, 10],
  ]);
  const deck = straight([
    [0, 20],
    [100, 20],
  ]);
  const prof = straight([
    [0, 1],
    [10, 3],
  ]);
  return board(outline, bottom, deck, [
    crossSection(0, prof),
    crossSection(50, prof),
    crossSection(100, prof),
  ]);
};

describe('getMaxRocker over every segment', () => {
  it('finds a nose rocker that sits in the last segment', () => {
    // Tail 3, flat to 50, nose 9: the nose (last segment) is the highest point.
    const b = withBottom(
      straight([
        [0, 3],
        [50, 0],
        [100, 9],
      ]),
    );
    // To the numerical max search's resolution (~1e-4 cm), as for getMaxWidth.
    expect(getMaxRocker(b)).toBeCloseTo(9, 3);
    // The legacy scan stops before the last segment and reports the tail.
    expect(getLegacyMaxRocker(b)).toBeCloseTo(3, 3);
  });

  it('agrees with the legacy scan when the maximum is not in the last segment', () => {
    const b = withBottom(
      straight([
        [0, 8],
        [50, 0],
        [100, 2],
      ]),
    );
    expect(getMaxRocker(b)).toBeCloseTo(8, 3);
    expect(getLegacyMaxRocker(b)).toBeCloseTo(8, 3);
  });

  it('a single-segment bottom has its real maximum', () => {
    const b = withBottom(
      straight([
        [0, 1],
        [100, 4],
      ]),
    );
    expect(getMaxRocker(b)).toBeCloseTo(4, 3);
  });
});
