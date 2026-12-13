// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBrd, readBoardJson } from '@openshaper/io';
import {
  getLength,
  getRockerAtPos,
  getThicknessAtPos,
  type BezierBoard,
  type Spline,
} from '@openshaper/kernel';
import { createBoardStore, type BoardState } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { applyBoardEdit, editLabel, type BoardEditOperation } from './board-edit';
import { stringerLowestPoint } from './board-metrics';
import { CurveEditError, applyCurveReplacement, curveRevision } from './curve-edit';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const golden = (n: string): BezierBoard =>
  parseBrd(read(`../../../docs/specs/golden/${n}.brd`)).board;
const retroFish = (): BezierBoard => readBoardJson(read('./retro-fish.board.json')).board;

const storeWith = (b: BezierBoard): StoreApi<BoardState> => {
  const s = createBoardStore();
  s.getState().load(b);
  return s;
};

/** The spline as replace_curve input, every point mapped by `f`, matched by index. */
const mapped = (s: Spline, f: (x: number, y: number) => { x: number; y: number }) => ({
  knots: s.knots.map((k, i) => ({
    source: i,
    end: f(k.end.x, k.end.y),
    tangentToPrev: f(k.tangentToPrev.x, k.tangentToPrev.y),
    tangentToNext: f(k.tangentToNext.x, k.tangentToNext.y),
  })),
});
const same = (s: Spline) => mapped(s, (x, y) => ({ x, y }));

/** Snapshot of everything a failed edit must leave alone. */
const snapshot = (s: StoreApi<BoardState>) => {
  const st = s.getState();
  return {
    board: st.board,
    past: st.past,
    future: st.future,
    refPoints: st.refPoints,
    selection: st.selection,
  };
};
const expectUntouched = (s: StoreApi<BoardState>, snap: ReturnType<typeof snapshot>) => {
  const st = s.getState();
  expect({
    board: st.board,
    past: st.past,
    future: st.future,
    refPoints: st.refPoints,
    selection: st.selection,
  }).toEqual(snap);
  expect(st.board).toBe(snap.board);
  expect(st.past).toBe(snap.past);
};
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof CurveEditError) return e.code;
    throw e;
  }
  throw new Error('expected a CurveEditError');
};

describe('edit_board_curves: REQ-04, bottom and deck together', () => {
  const b0 = golden('funboard');
  const L = getLength(b0);
  // Raise the nose: shear by +a·x, then shift down by the new lowest point.
  const a = 0.01;
  const ops = (b: BezierBoard, shift: number): BoardEditOperation[] => {
    const f = (x: number, y: number) => ({ x, y: y + a * x + shift });
    return [
      { op: 'replace_curve', target: { kind: 'bottom' }, spline: mapped(b.bottom, f) },
      { op: 'replace_curve', target: { kind: 'deck' }, spline: mapped(b.deck, f) },
    ];
  };
  // Find the shift that keeps min(stringer rocker) = 0: tilt first in a dry run copy.
  // The shear leaves x alone, so the tilted rocker at x is rocker(x) + a·x: its minimum
  // is the shift that puts the lowest point back on z = 0.
  let lowest = Infinity;
  for (let x = 0; x <= L; x += 0.01) lowest = Math.min(lowest, getRockerAtPos(b0, x) + a * x);
  const shift = -lowest;

  it('changes the rocker, keeps the thickness at every station, one undo step', () => {
    const store = storeWith(b0);
    const before = store.getState().board!;
    const r = applyBoardEdit(store, { operations: ops(before, shift) });
    const after = store.getState().board!;
    expect(r.changed).toBe(true);
    expect(r.undo).toEqual({ label: editLabel(2), available: true });
    expect(store.getState().past).toHaveLength(1);
    // The control points are sheared exactly and no junction rule moved any of them...
    for (const op of r.operations)
      expect('adjustedByJunctions' in op ? op.adjustedByJunctions : []).toEqual([]);
    for (const kind of ['bottom', 'deck'] as const)
      after[kind].knots.forEach((k, i) => {
        const o = before[kind].knots[i]!;
        expect(k.end.x).toBe(o.end.x);
        expect(k.end.y).toBeCloseTo(o.end.y + a * o.end.x + shift, 9);
      });
    // ...so the thickness is unchanged; 1e-4 cm is the kernel's x→height evaluation
    // precision on the sheared bottom (measured 3e-5), 100× inside REQ-03's 0.01 cm.
    for (let x = 1; x < L; x += 1)
      expect(Math.abs(getThicknessAtPos(after, x) - getThicknessAtPos(before, x))).toBeLessThan(
        1e-4,
      );
    expect(Math.abs(stringerLowestPoint(after).heightCm)).toBeLessThan(0.005);
    expect(r.validation.geometryStatus).toBe('PASS');
    expect(r.curves.map((c) => c.name)).toEqual(expect.arrayContaining(['bottom', 'deck']));
    store.getState().undo();
    expect(store.getState().board).toBe(before);
  });

  it('the same change as two replace_curve calls is refused at the first one', () => {
    const store = storeWith(b0);
    const [bottomOnly] = ops(b0, shift) as [Extract<BoardEditOperation, { op: 'replace_curve' }>];
    expect(
      codeOf(() =>
        applyCurveReplacement(store, { target: bottomOnly.target, spline: bottomOnly.spline }),
      ),
    ).toBe('POST_CHECK_FAILED');
  });

  it('a dry run reports the same and leaves the live store untouched (no notification)', () => {
    const store = storeWith(b0);
    const real = applyBoardEdit(storeWith(b0), { operations: ops(b0, shift) });
    let notified = 0;
    const unsub = store.subscribe(() => notified++);
    const snap = snapshot(store);
    const r = applyBoardEdit(store, { operations: ops(b0, shift), dryRun: true });
    unsub();
    expect(notified).toBe(0);
    expectUntouched(store, snap);
    expect(r.dryRun).toBe(true);
    expect({ ...r, dryRun: true, undo: null }).toEqual({ ...real, dryRun: true, undo: null });
  });
});

describe('edit_board_curves: mixed operations', () => {
  it('replace, add, move and delete in one step; indices follow the previous operation', () => {
    const b = golden('shortboard');
    const store = storeWith(b);
    const n = b.crossSections.length;
    const narrow = (x: number, y: number) => ({ x, y: y * 0.98 });
    const r = applyBoardEdit(store, {
      operations: [
        { op: 'replace_curve', target: { kind: 'outline' }, spline: mapped(b.outline, narrow) },
        { op: 'add_cross_section', position: 30 },
        { op: 'move_cross_section', index: 1, position: 20 },
        { op: 'delete_cross_section', index: 1 },
      ],
    });
    const after = store.getState().board!;
    expect(r.operations.map((o) => o.op)).toEqual([
      'replace_curve',
      'add_cross_section',
      'move_cross_section',
      'delete_cross_section',
    ]);
    expect(after.crossSections).toHaveLength(n); // +1 −1
    expect(store.getState().past).toHaveLength(1);
    expect(store.getState().past[0]!.label).toBe(editLabel(4));
  });

  it('reports a clamped section move as a warning', () => {
    const b = golden('shortboard');
    const store = storeWith(b);
    const next = b.crossSections[2]!.position;
    const r = applyBoardEdit(store, {
      operations: [{ op: 'move_cross_section', index: 1, position: next + 10 }],
    });
    const op = r.operations[0]! as { warnings: string[]; appliedPosition?: number };
    expect(op.warnings[0]).toMatch(/clamped/);
    expect(op.appliedPosition).toBeLessThan(next);
  });

  it('keeps locks and "other" flags across several operations', () => {
    const b = retroFish();
    const store = storeWith(b);
    const count = (x: BezierBoard) =>
      [x.outline, x.bottom, x.deck].flatMap((s) => s.knots).filter((k) => k.lock || k.other).length;
    applyBoardEdit(store, {
      operations: [
        { op: 'replace_curve', target: { kind: 'deck' }, spline: same(b.deck) },
        { op: 'add_cross_section', position: 100 },
        { op: 'replace_curve', target: { kind: 'outline' }, spline: same(b.outline) },
      ],
    });
    expect(count(store.getState().board!)).toBe(count(b));
  });

  for (const name of ['shortboard', 'funboard', 'longboard']) {
    it(`${name}: replacing curves with themselves changes nothing and records no step`, () => {
      const b = golden(name);
      const store = storeWith(b);
      const live = store.getState().board!;
      const r = applyBoardEdit(store, {
        operations: [
          { op: 'replace_curve', target: { kind: 'bottom' }, spline: same(live.bottom) },
          { op: 'replace_curve', target: { kind: 'deck' }, spline: same(live.deck) },
        ],
      });
      expect(r.changed).toBe(false);
      expect(store.getState().past).toHaveLength(0);
    });
  }

  it('expectedRevisions that match are accepted', () => {
    const b = golden('shortboard');
    const store = storeWith(b);
    const live = store.getState().board!;
    const r = applyBoardEdit(store, {
      expectedRevisions: { bottom: curveRevision(live.bottom), deck: curveRevision(live.deck) },
      operations: [
        {
          op: 'replace_curve',
          target: { kind: 'deck' },
          spline: mapped(live.deck, (x, y) => ({ x, y: y + 0.1 })),
        },
      ],
    });
    expect(r.changed).toBe(true);
  });
});

describe('edit_board_curves: refusals leave the document, history and selection untouched', () => {
  const b = golden('shortboard');
  const refuse = (
    mutate: (s: StoreApi<BoardState>) => void,
    req: Parameters<typeof applyBoardEdit>[1],
    internals?: Parameters<typeof applyBoardEdit>[2],
  ) => {
    const store = storeWith(b);
    mutate(store);
    const snap = snapshot(store);
    const code = codeOf(() => applyBoardEdit(store, req, internals));
    if (code !== 'DOCUMENT_CHANGED') expectUntouched(store, snap);
    return code;
  };
  const deckUp = (s: Spline) => mapped(s, (x, y) => ({ x, y: y + 0.1 }));

  it('INVALID_REQUEST: no operations, too many, unknown op, missing fields', () => {
    expect(refuse(() => {}, { operations: [] })).toBe('INVALID_REQUEST');
    expect(
      refuse(() => {}, {
        operations: Array.from(
          { length: 51 },
          () => ({ op: 'add_cross_section', position: 50 }) as BoardEditOperation,
        ),
      }),
    ).toBe('INVALID_REQUEST');
    expect(refuse(() => {}, { operations: [{ op: 'explode' } as never] })).toBe('INVALID_REQUEST');
    expect(
      refuse(() => {}, {
        operations: [{ op: 'replace_curve', target: { kind: 'deck' } } as never],
      }),
    ).toBe('INVALID_REQUEST');
    expect(
      refuse(() => {}, {
        operations: [{ op: 'add_cross_section', position: 50 }],
        expectedRevisions: { rails: 'x' },
      }),
    ).toBe('INVALID_REQUEST');
  });

  it('STALE: a revision read before the curve changed', () => {
    expect(
      refuse(() => {}, {
        expectedRevisions: { deck: 'old' },
        operations: [{ op: 'replace_curve', target: { kind: 'deck' }, spline: deckUp(b.deck) }],
      }),
    ).toBe('STALE');
  });

  it('BUSY: a drag in progress in the app', () => {
    expect(
      refuse((s) => s.getState().beginEdit(), {
        operations: [{ op: 'add_cross_section', position: 50 }],
      }),
    ).toBe('BUSY');
  });

  it('OPERATION_FAILED: a bad section index in operation 3 of 4, with the completed reports', () => {
    const store = storeWith(b);
    const snap = snapshot(store);
    let err: CurveEditError | undefined;
    try {
      applyBoardEdit(store, {
        operations: [
          { op: 'replace_curve', target: { kind: 'deck' }, spline: deckUp(b.deck) },
          { op: 'add_cross_section', position: 40 },
          { op: 'delete_cross_section', index: 99 },
          { op: 'add_cross_section', position: 60 },
        ],
      });
    } catch (e) {
      err = e as CurveEditError;
    }
    expect(err?.code).toBe('OPERATION_FAILED');
    const d = err!.details as { index: number; code: string; completed: unknown[] };
    expect(d.index).toBe(2);
    expect(d.code).toBe('INVALID_INDEX');
    expect(d.completed).toHaveLength(2);
    expectUntouched(store, snap);
  });

  it('FINAL_STATE_INVALID: a deck pushed below the bottom', () => {
    expect(
      refuse(() => {}, {
        operations: [
          {
            op: 'replace_curve',
            target: { kind: 'deck' },
            spline: mapped(b.deck, (x, y) => ({ x, y: y - 30 })),
          },
        ],
      }),
    ).toBe('FINAL_STATE_INVALID');
  });

  it('FINAL_STATE_INVALID: a kink at a continuous knot', () => {
    const k = b.outline.knots[1]!;
    const spline = {
      knots: b.outline.knots.map((_, i) =>
        i === 1
          ? {
              source: 1,
              continuous: true,
              tangentToNext: { x: k.tangentToNext.x, y: k.tangentToNext.y + 5 },
            }
          : { source: i },
      ),
    };
    expect(
      refuse(() => {}, {
        operations: [{ op: 'replace_curve', target: { kind: 'outline' }, spline }],
      }),
    ).toBe('FINAL_STATE_INVALID');
  });

  it('add_cross_section at x=50 on the shortboard is accepted (was FINAL_STATE_INVALID: a kink, fixed in WP8)', () => {
    const store = storeWith(b);
    const r = applyBoardEdit(store, { operations: [{ op: 'add_cross_section', position: 50 }] });
    expect(r.changed).toBe(true);
    const added = store.getState().board!.crossSections.find((c) => c.position === 50)!;
    // Knot 3 is a corner in the section before x=50: the new section keeps it a corner.
    expect(added.spline.knots[3]!.continuous).toBe(false);
  });

  it('DOCUMENT_CHANGED: the app edits the board while the edit is prepared', () => {
    const store = storeWith(b);
    const req = {
      operations: [
        { op: 'replace_curve', target: { kind: 'deck' }, spline: deckUp(b.deck) },
      ] as BoardEditOperation[],
    };
    let changedBoard: BezierBoard | null = null;
    const code = codeOf(() =>
      applyBoardEdit(store, req, {
        beforeCommit: () => {
          store.getState().addCrossSection(50);
          changedBoard = store.getState().board;
        },
      }),
    );
    expect(code).toBe('DOCUMENT_CHANGED');
    expect(store.getState().board).toBe(changedBoard); // the app's own edit stays; ours is not applied
    expect(store.getState().past).toHaveLength(1);
  });

  it('a failure the board already had does not block a repair step', () => {
    // Lift the whole board 1 cm: V-02 fails before; an unrelated edit is still allowed.
    const lift = (s: Spline) => mapped(s, (x, y) => ({ x, y: y + 1 }));
    const store = storeWith(b);
    applyCurveReplacement(store, {
      target: { kind: 'bottom' },
      spline: lift(b.bottom),
      allowInvalidResult: true,
    });
    applyCurveReplacement(store, {
      target: { kind: 'deck' },
      spline: lift(store.getState().board!.deck),
      allowInvalidResult: true,
    });
    const live = store.getState().board!;
    // x = 100: inserting at x = 50 on this board makes a section with a 2° kink at a
    // continuous knot (an upstream insertCrossSection finding), which the gate refuses.
    const r = applyBoardEdit(store, { operations: [{ op: 'add_cross_section', position: 100 }] });
    expect(r.changed).toBe(true);
    expect(r.validation.preExistingFailures).toContain('V-02');
    expect(store.getState().board).not.toBe(live);
  });
});
