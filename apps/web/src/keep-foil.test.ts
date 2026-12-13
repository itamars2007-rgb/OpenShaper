// SPDX-License-Identifier: GPL-3.0-or-later
// WP9 stage 9d / REQ-03: edit_board_curves replace_bottom_keep_foil (Projects/13 §4).
// The case is Validation/07 test C: Retro Fish, nose rocker 9.60 -> 10.60 cm. By hand it
// left a 0.0565 cm foil error at N6 (Validation/07-tests/RESULTS.md §6); REQ-03 asks 0.01.
import {
  getLength,
  getRockerAtPos,
  getThicknessAtPos,
  type BezierBoard,
  type Knot,
} from '@openshaper/kernel';
import { createBoardStore, type BoardState } from '@openshaper/store';
import { describe, expect, test } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { applyBoardEdit, type KeepFoilReport } from './board-edit';
import { curveRevision } from './curve-edit';
import { BOARD_TEMPLATES, loadBoardTemplate } from './templates';

const retroFish = (): BezierBoard =>
  loadBoardTemplate(BOARD_TEMPLATES.find((t) => t.name.startsWith('Retro'))!);
const storeWith = (b: BezierBoard): StoreApi<BoardState> => {
  const s = createBoardStore();
  s.getState().load(b);
  return s;
};

/** Test C's new bottom: only the nose knot moves (Validation/07 §5, C-3). */
const testCBottom = (b: BezierBoard) => ({
  knots: b.bottom.knots.map((_, i) =>
    i === 2
      ? {
          source: i,
          end: { x: 165.1, y: 10.6 },
          tangentToPrev: { x: 150, y: 2.65 },
          tangentToNext: { x: 183.1528, y: 20.1046 },
          continuous: true,
        }
      : { source: i },
  ),
});

const angleDeg = (k: Knot): number => {
  const a = Math.atan2(k.end.y - k.tangentToPrev.y, k.end.x - k.tangentToPrev.x);
  const c = Math.atan2(k.tangentToNext.y - k.end.y, k.tangentToNext.x - k.end.x);
  let d = Math.abs(c - a);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return (d * 180) / Math.PI;
};

describe('replace_bottom_keep_foil (REQ-03)', () => {
  test('test C in one operation: nose rocker 10.60, every thickness kept within 0.01 cm', () => {
    const b = retroFish();
    const store = storeWith(b);
    const r = applyBoardEdit(store, {
      operations: [{ op: 'replace_bottom_keep_foil', spline: testCBottom(b) }],
    });
    expect(r.changed).toBe(true);
    const after = store.getState().board!;
    const L = getLength(b);

    expect(getRockerAtPos(after, L)).toBeCloseTo(10.6, 9);
    // The rocker moved where test C says it does (N6: 4.8679 -> 5.3750, Validation/07 §5.1).
    expect(getRockerAtPos(after, L - 15.24) - getRockerAtPos(b, L - 15.24)).toBeGreaterThan(0.45);

    // REQ-03: thickness within 0.01 cm everywhere off the end walls, not only at stations.
    for (let x = 0.5; x <= L - 0.5; x += 0.25)
      expect(
        Math.abs(getThicknessAtPos(after, x) - getThicknessAtPos(b, x)),
        `x=${x}`,
      ).toBeLessThanOrEqual(0.01);

    const report = r.operations[0] as KeepFoilReport;
    expect(report.op).toBe('replace_bottom_keep_foil');
    expect(report.foil.maxChangeCm).toBeLessThanOrEqual(0.01);
    expect(report.foil.stations.map((s) => s.id)).toEqual([
      'T6',
      'T12',
      'T24',
      'C',
      'N24',
      'N12',
      'N6',
    ]);

    // Smooth deck knots stay smooth; the deck keeps its knots and their x.
    expect(after.deck.knots).toHaveLength(b.deck.knots.length);
    after.deck.knots.forEach((k, i) => {
      expect(k.end.x).toBe(b.deck.knots[i]!.end.x);
      if (k.continuous && i > 0 && i < after.deck.knots.length - 1)
        expect(angleDeg(k)).toBeLessThan(1e-6);
    });
    // V-02, V-03a and V-04 pass (or the edit would have been refused); nothing new fails.
    expect(r.validation.notOk.filter((c) => c.type === 'E')).toEqual([]);
  });

  test('one undo step brings back the exact board', () => {
    const b = retroFish();
    const store = storeWith(b);
    const before = { bottom: curveRevision(b.bottom), deck: curveRevision(b.deck) };
    const r = applyBoardEdit(store, {
      operations: [{ op: 'replace_bottom_keep_foil', spline: testCBottom(b) }],
    });
    expect(r.undo.available).toBe(true);
    expect(store.getState().past).toHaveLength(1);
    store.getState().undo();
    const back = store.getState().board!;
    expect(curveRevision(back.bottom)).toBe(before.bottom);
    expect(curveRevision(back.deck)).toBe(before.deck);
  });

  test('dryRun reports the same foil result and changes nothing', () => {
    const b = retroFish();
    const store = storeWith(b);
    const start = store.getState().board;
    const r = applyBoardEdit(store, {
      operations: [{ op: 'replace_bottom_keep_foil', spline: testCBottom(b) }],
      dryRun: true,
    });
    expect(r.dryRun).toBe(true);
    expect((r.operations[0] as KeepFoilReport).foil.maxChangeCm).toBeLessThanOrEqual(0.01);
    expect(store.getState().board).toBe(start);
    expect(store.getState().past).toHaveLength(0);
  });

  test('the operation needs a spline', () => {
    const store = storeWith(retroFish());
    expect(() =>
      applyBoardEdit(store, {
        operations: [{ op: 'replace_bottom_keep_foil' } as never],
      }),
    ).toThrow(/needs spline/);
  });
});
