// SPDX-License-Identifier: GPL-3.0-or-later
// WP9 stage 9c: set_target_volume keeps the foil (REQ-02) and smooth deck knots smooth
// (finding 4.10). Projects/13 §3; baseline in Validation/07-tests (test B).
import {
  getLength,
  getThicknessAtPos,
  getVolume,
  type BezierBoard,
  type Knot,
} from '@openshaper/kernel';
import { fitTargetVolume, HANDLE_STRETCH, insertCrossSection } from '@openshaper/store';
import { describe, expect, test } from 'vitest';
import { validateBoard } from './board-validate';
import { BOARD_TEMPLATES, loadBoardTemplate } from './templates';

const IN = 2.54;
/** The standard's stations T6..N6 and C; the end walls are left out, as REQ-02 says. */
const stations = (b: BezierBoard): number[] => {
  const L = getLength(b);
  return [6, 12, 24].flatMap((i) => [i * IN, L - i * IN]).concat(L / 2);
};

const handleAngleDeg = (k: Knot): number => {
  const a = Math.atan2(k.end.y - k.tangentToPrev.y, k.end.x - k.tangentToPrev.x);
  const c = Math.atan2(k.tangentToNext.y - k.end.y, k.tangentToNext.x - k.end.x);
  let d = Math.abs(c - a);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return (d * 180) / Math.PI;
};
const hasLength = (k: Knot) =>
  Math.hypot(k.end.x - k.tangentToPrev.x, k.end.y - k.tangentToPrev.y) > 1e-9 &&
  Math.hypot(k.end.x - k.tangentToNext.x, k.end.y - k.tangentToNext.y) > 1e-9;

function check(name: string, b: BezierBoard, volumeFactor: number) {
  const target = (getVolume(b) / 1000) * volumeFactor;
  const r = fitTargetVolume(b, target);
  const after = r.board;

  // Volume, rocker, outline and sections as before.
  expect(Math.abs(r.after - target), `${name}: volume`).toBeLessThanOrEqual(0.01);
  expect(after.bottom).toBe(b.bottom);
  expect(after.outline).toBe(b.outline);
  expect(after.crossSections.map((c) => c.position)).toEqual(
    b.crossSections.map((c) => c.position),
  );

  // REQ-02: the thickness ratio is f at every station, within 0.005.
  for (const x of stations(b)) {
    const ratio = getThicknessAtPos(after, x) / getThicknessAtPos(b, x);
    expect(Math.abs(ratio - r.factor), `${name}: ratio at x=${x.toFixed(2)}`).toBeLessThanOrEqual(
      0.005,
    );
  }

  // 4.10: every smooth deck knot is exactly smooth, and V-03a has no failure.
  after.deck.knots.forEach((k, i) => {
    if (!k.continuous || i === 0 || i === after.deck.knots.length - 1 || !hasLength(k)) return;
    expect(handleAngleDeg(k), `${name}: deck knot ${i}`).toBeLessThan(1e-6);
  });
  const v03a = validateBoard(after).checks.find((c) => c.code === 'V-03a')!;
  expect(v03a.status, `${name}: V-03a`).toBe('PASS');

  // Same knots, same x; handles stretched by at most HANDLE_STRETCH.
  expect(after.deck.knots).toHaveLength(b.deck.knots.length);
  after.deck.knots.forEach((k, i) => {
    const o = b.deck.knots[i]!;
    expect(k.end.x).toBe(o.end.x);
    expect(k.continuous).toBe(o.continuous);
    for (const [h, ho] of [
      [k.tangentToPrev, o.tangentToPrev],
      [k.tangentToNext, o.tangentToNext],
    ] as const) {
      const dx = h.x - k.end.x;
      const dx0 = ho.x - o.end.x;
      if (Math.abs(dx0) < 1e-6) continue;
      expect(dx / dx0).toBeGreaterThanOrEqual(1 - HANDLE_STRETCH - 1e-9);
      expect(dx / dx0).toBeLessThanOrEqual(1 + HANDLE_STRETCH + 1e-9);
    }
  });
}

describe('set_target_volume keeps the foil and the deck smooth (REQ-02, 4.10)', () => {
  for (const t of BOARD_TEMPLATES) {
    for (const factor of [0.9, 1.1]) {
      test(`${t.name}, volume x${factor}`, () => check(t.name, loadBoardTemplate(t), factor));
    }
  }

  test('finding 4.10 as found: shortboard, section added at x=50, then 28 L', () => {
    const sb = loadBoardTemplate(BOARD_TEMPLATES.find((t) => t.name === 'Shortboard')!);
    const inserted = insertCrossSection(sb, 50);
    expect(inserted).not.toBeNull();
    const b = inserted!.board;
    check('shortboard+50', b, 28 / (getVolume(b) / 1000));
  });

  test('Retro Fish +10% (Validation/07 test B): the nose now gets its share', () => {
    const b = loadBoardTemplate(BOARD_TEMPLATES.find((t) => t.name.startsWith('Retro'))!);
    const r = fitTargetVolume(b, (getVolume(b) / 1000) * 1.1);
    // Before 9c: 1.0689 at N6 against f = 1.1125 at the apex (Validation/07-tests §5).
    const n6 =
      getThicknessAtPos(r.board, getLength(b) - 6 * IN) /
      getThicknessAtPos(b, getLength(b) - 6 * IN);
    expect(Math.abs(n6 - r.factor)).toBeLessThanOrEqual(0.005);
  });
});
