// SPDX-License-Identifier: GPL-3.0-or-later
// WP9 stage 9e / REQ-01: resize_board rocker option (Projects/13 §5). A1 (thickness x1.1)
// and A2 (length 180) from Validation/07 run with every option on every template.
import {
  getLength,
  getMaxWidth,
  getRockerAtPos,
  getThickness,
  getThicknessAtPos,
  type BezierBoard,
  type Knot,
} from '@openshaper/kernel';
import { createBoardStore, resizeBoard, scaleBoard, type ResizeRocker } from '@openshaper/store';
import { describe, expect, test } from 'vitest';
import { BOARD_TEMPLATES, loadBoardTemplate } from './templates';
import { validateBoard } from './board-validate';

const IN = 2.54;
const stations = (L: number) => [
  6 * IN,
  12 * IN,
  24 * IN,
  L / 2,
  L - 24 * IN,
  L - 12 * IN,
  L - 6 * IN,
];
const angleDeg = (k: Knot): number => {
  const a = Math.atan2(k.end.y - k.tangentToPrev.y, k.end.x - k.tangentToPrev.x);
  const c = Math.atan2(k.tangentToNext.y - k.end.y, k.tangentToNext.x - k.end.x);
  let d = Math.abs(c - a);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return (d * 180) / Math.PI;
};

const cases: [string, (b: BezierBoard) => [number, number, number]][] = [
  ['A1 thickness x1.1', () => [1, 1, 1.1]],
  ['A2 length 180', (b) => [180 / getLength(b), 1, 1]],
  ['thickness x0.9, length x1.05', () => [1.05, 1, 0.9]],
];

describe.each(BOARD_TEMPLATES.map((t) => [t.name, t] as const))('%s', (_, t) => {
  const b = loadBoardTemplate(t);
  const L = getLength(b);
  const nose = getRockerAtPos(b, L);
  const tail = getRockerAtPos(b, 0);

  // One option per test: each runs the full validation (mesh), slow under the pinned runner.
  const runs = cases.flatMap(([name, factors]) =>
    (['scale', 'keep', 'relative'] as const).map((mode) => [name, mode, factors] as const),
  );
  test.each(runs)(
    '%s, rocker %s',
    (_name, mode, factors) => {
      const [fL, fW, fT] = factors(b);
      const L2 = L * fL;
      const expectedRocker: Record<ResizeRocker, number> = { scale: fT, keep: 1, relative: fL };
      {
        const r = resizeBoard(b, fL, fW, fT, mode);
        const fR = expectedRocker[mode];
        // Rocker: nose and tail within 0.005 cm of the expected value (REQ-01 for keep).
        expect(Math.abs(getRockerAtPos(r, L2) - nose * fR), `${mode} nose`).toBeLessThanOrEqual(
          0.005,
        );
        expect(Math.abs(getRockerAtPos(r, 0) - tail * fR), `${mode} tail`).toBeLessThanOrEqual(
          0.005,
        );
        // Dimensions: length, width and max thickness on target.
        expect(getLength(r)).toBeCloseTo(L2, 6);
        expect(getMaxWidth(r)).toBeCloseTo(getMaxWidth(b) * fW, 6);
        expect(
          Math.abs(getThickness(r) - getThickness(b) * fT),
          `${mode} thickness`,
        ).toBeLessThanOrEqual(0.001);
        // Foil: thickness at the stations scales by fT within 0.5 % (the 9c bound).
        for (const x of stations(L)) {
          const ratio = getThicknessAtPos(r, x * fL) / getThicknessAtPos(b, x);
          expect(Math.abs(ratio - fT), `${mode} ratio at ${x.toFixed(1)}`).toBeLessThanOrEqual(
            0.005,
          );
        }
        // Smooth deck knots stay smooth; the deck keeps its knot count.
        expect(r.deck.knots).toHaveLength(b.deck.knots.length);
        r.deck.knots.forEach((k, i) => {
          if (k.continuous && i > 0 && i < r.deck.knots.length - 1)
            expect(angleDeg(k), `${mode} G1 deck ${i}`).toBeLessThan(1e-6);
        });
        const failing = validateBoard(r, []).checks.filter(
          (c) => c.type === 'E' && c.status === 'FAIL',
        );
        expect(
          failing.map((c) => c.code),
          mode,
        ).toEqual([]);
      }
    },
    30_000,
  );
});

describe('default stays as it was', () => {
  test('resizeBoard without rocker is scaleBoard, exactly', () => {
    const b = loadBoardTemplate(BOARD_TEMPLATES[0]!);
    expect(resizeBoard(b, 1.05, 0.97, 1.1)).toEqual(scaleBoard(b, 1.05, 0.97, 1.1));
    expect(resizeBoard(b, 1.05, 0.97, 1.1, 'scale')).toEqual(scaleBoard(b, 1.05, 0.97, 1.1));
  });

  test('store scaleBoard without rocker gives the same board as with scale', () => {
    const b = loadBoardTemplate(BOARD_TEMPLATES[0]!);
    const s1 = createBoardStore();
    s1.getState().load(b);
    s1.getState().scaleBoard(1.05, 0.97, 1.1);
    const s2 = createBoardStore();
    s2.getState().load(b);
    s2.getState().scaleBoard(1.05, 0.97, 1.1, 'scale');
    expect(s1.getState().board).toEqual(s2.getState().board);
  });

  test('keep is one undo step', () => {
    const b = loadBoardTemplate(BOARD_TEMPLATES[0]!);
    const s = createBoardStore();
    s.getState().load(b);
    const start = s.getState().board;
    s.getState().scaleBoard(1, 1, 1.1, 'keep');
    expect(s.getState().past).toHaveLength(1);
    s.getState().undo();
    expect(s.getState().board).toBe(start);
  });
});
