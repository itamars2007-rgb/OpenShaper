// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'vitest';
import { readBoardJson } from '@openshaper/io';
import { getVolume, type BezierBoard, type Knot, type Spline } from '@openshaper/kernel';
import { createBoardStore, getTargetSpline, type SplineTarget } from '@openshaper/store';
import retroFishJson from './retro-fish.board.json?raw';
import { BOARD_TEMPLATES, loadBoardTemplate } from './templates';
import {
  applyCurveReplacement,
  checkBoard,
  CurveEditError,
  curveRevision,
  describeCurve,
  lockConflicts,
  planCurveReplacement,
  REPLACE_LABEL,
  type KnotInput,
} from './curve-edit';

/** A knot exactly as get_curve hands it to a caller: through JSON. */
const wire = (s: Spline): KnotInput[] => JSON.parse(JSON.stringify(s.knots));
/** The original call shape: end, both handles, continuous — nothing else. */
const legacy = (s: Spline): KnotInput[] =>
  s.knots.map((k) => ({
    end: k.end,
    tangentToPrev: k.tangentToPrev,
    tangentToNext: k.tangentToNext,
    continuous: k.continuous,
  }));
const explicit = (s: Spline): KnotInput[] => s.knots.map((_, i) => ({ source: i }));

const OUTLINE: SplineTarget = { kind: 'outline' };
const BOTTOM: SplineTarget = { kind: 'bottom' };
const DECK: SplineTarget = { kind: 'deck' };

/** Retro Fish with advanced attributes on a few knots (the V13b test pattern). */
function advancedFish(): BezierBoard {
  const doc = JSON.parse(retroFishJson);
  doc.outline[2].o = true;
  doc.outline[2].l = { p: [-1, 0], n: [1, 0] };
  doc.bottom[1].l = { p: [-1, 0], n: [1, 0] };
  doc.deck[2].o = true;
  doc.crossSections[3].knots[2].l = { p: [0, -1] };
  doc.crossSections[3].knots[2].o = true;
  return readBoardJson(JSON.stringify(doc)).board;
}

function storeWith(board: BezierBoard) {
  const store = createBoardStore();
  store.getState().load(board);
  return store;
}

const snapshot = (store: ReturnType<typeof createBoardStore>) => {
  const s = store.getState();
  return { board: s.board, past: s.past, future: s.future, json: JSON.stringify(s.board) };
};

function expectUnchanged(
  store: ReturnType<typeof createBoardStore>,
  before: ReturnType<typeof snapshot>,
) {
  const s = store.getState();
  expect(s.board).toBe(before.board);
  expect(s.past).toBe(before.past);
  expect(s.future).toBe(before.future);
  expect(JSON.stringify(s.board)).toBe(before.json);
}

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CurveEditError);
    expect((e as CurveEditError).code).toBe(code);
    return e as CurveEditError;
  }
  throw new Error(`expected ${code}, nothing was thrown`);
}

const allTargets = (b: BezierBoard): SplineTarget[] => [
  OUTLINE,
  BOTTOM,
  DECK,
  ...b.crossSections.slice(1, -1).map((_, i) => ({ kind: 'crossSection' as const, index: i + 1 })),
];

describe('no-op round trip of every curve, every bundled template', () => {
  for (const t of BOARD_TEMPLATES) {
    test(t.name, () => {
      const store = storeWith(loadBoardTemplate(t));
      const before = snapshot(store);
      for (const target of allTargets(before.board!)) {
        const cur = getTargetSpline(store.getState().board!, target);
        for (const knots of [wire(cur), legacy(cur), explicit(cur)]) {
          const r = applyCurveReplacement(store, { target, spline: { knots } });
          expect(r.changed, `${t.name} ${r.target}`).toBe(false);
        }
      }
      expectUnchanged(store, before);
    });
  }
});

describe('found in the live MCP test (stage D)', () => {
  test('a lock direction read back through JSON is kept bit for bit: a no-op stays a no-op', () => {
    const doc = JSON.parse(retroFishJson);
    // The V13b test board's deck lock: unit, but not a round number.
    doc.deck[1].l = { n: [0.9996414556783738, 0.026776110419956443] };
    const store = storeWith(readBoardJson(JSON.stringify(doc)).board);
    const before = snapshot(store);
    const r = applyCurveReplacement(store, {
      target: DECK,
      spline: { knots: wire(before.board!.deck) },
    });
    expect(r.changed).toBe(false);
    expectUnchanged(store, before);
  });

  test('moving a point past the nose wall is a shape violation', () => {
    const store = storeWith(readBoardJson(retroFishJson).board);
    const before = snapshot(store);
    const knots = explicit(before.board!.outline);
    knots[3] = {
      source: 3,
      end: {
        x: before.board!.outline.knots[3]!.end.x + 0.5,
        y: before.board!.outline.knots[3]!.end.y,
      },
    };
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots } }),
      'INVALID_SHAPE',
    );
    expectUnchanged(store, before);
  });

  test('vertical tail and nose walls (equal x) are not shape violations', () => {
    for (const t of BOARD_TEMPLATES) {
      const b = storeWith(loadBoardTemplate(t)).getState().board!;
      for (const target of [OUTLINE, BOTTOM, DECK]) {
        const r = applyCurveReplacement(storeWith(b), {
          target,
          spline: { knots: wire(getTargetSpline(b, target)) },
        });
        expect(r.warnings, `${t.name} ${target.kind}`).toEqual([]);
      }
    }
  });
});

describe('attributes are kept unless the caller changes them', () => {
  test('legacy call moving an unflagged knot keeps locks and flags elsewhere', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.outline;
    const knots = legacy(cur);
    // Knot 3 has no lock or flag: widen it 0.05 cm with its handles (it sits on the nose wall,
    // so moving it forward would put it ahead of the nose tip — a shape violation).
    for (const p of ['end', 'tangentToPrev', 'tangentToNext'] as const)
      knots[3]![p] = { x: knots[3]![p]!.x, y: knots[3]![p]!.y + 0.05 };
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    expect(r.changed).toBe(true);
    const out = store.getState().board!.outline.knots;
    expect(out[2]!.other).toBe(true);
    expect(out[2]!.lock).toEqual(cur.knots[2]!.lock);
    expect(r.preserved).toEqual({ locks: 1, otherFlags: 1 });
    expect(r.matches[2]).toMatchObject({ source: 2, how: 'position' });
    expect(r.matches[3]).toMatchObject({ source: null, how: 'new' });
    expect(out[3]!.end.y).toBeCloseTo(cur.knots[3]!.end.y + 0.05, 12);
  });

  test('legacy knots drop no flags: continuous may be omitted and is inherited', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.deck;
    const knots = wire(cur).map((k) => ({
      end: k.end,
      tangentToPrev: k.tangentToPrev,
      tangentToNext: k.tangentToNext,
    }));
    knots[1]!.end = { x: knots[1]!.end!.x, y: knots[1]!.end!.y }; // unchanged
    const r = applyCurveReplacement(store, { target: DECK, spline: { knots } });
    expect(r.changed).toBe(false);
  });

  test('explicit sources: only the named fields change', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.outline;
    const knots = explicit(cur);
    knots[2] = { source: 2, end: { x: cur.knots[2]!.end.x + 1, y: cur.knots[2]!.end.y } };
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    const k = store.getState().board!.outline.knots[2]!;
    expect(r.mode).toBe('explicit');
    expect(k.other).toBe(true);
    expect(k.lock).toEqual(cur.knots[2]!.lock);
    expect(k.continuous).toBe(cur.knots[2]!.continuous);
    // The handles travelled with the point.
    expect(k.tangentToPrev.x - k.end.x).toBeCloseTo(
      cur.knots[2]!.tangentToPrev.x - cur.knots[2]!.end.x,
      12,
    );
    expect(k.tangentToNext.y - k.end.y).toBeCloseTo(
      cur.knots[2]!.tangentToNext.y - cur.knots[2]!.end.y,
      12,
    );
    // Every other knot is untouched.
    store.getState().board!.outline.knots.forEach((o, i) => {
      if (i !== 2) expect(o).toEqual(cur.knots[i]);
    });
  });

  test('flags and locks can be set and cleared explicitly', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.outline;
    const knots = explicit(cur);
    knots[2] = { source: 2, other: false, lock: null };
    knots[3] = { source: 3, other: true, continuous: false, lock: { next: { x: 3, y: 0 } } };
    const k3 = cur.knots[3]!;
    // Put knot 3's next handle on the new lock direction (+x) at its current length.
    const len = Math.hypot(k3.tangentToNext.x - k3.end.x, k3.tangentToNext.y - k3.end.y);
    knots[3].tangentToNext = { x: k3.end.x + len, y: k3.end.y };
    applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    const out = store.getState().board!.outline.knots;
    expect(out[2]!.other).toBe(false);
    expect(out[2]!.lock).toBeUndefined();
    expect('lock' in out[2]!).toBe(false);
    expect(out[3]!.other).toBe(true);
    expect(out[3]!.continuous).toBe(false);
    expect(out[3]!.lock).toEqual({ next: { x: 1, y: 0 } });
  });
});

describe('ambiguous matching is refused, never guessed', () => {
  test('legacy call that moves a locked knot', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const knots = legacy(before.board!.outline);
    knots[2]!.end = { x: knots[2]!.end!.x + 0.3, y: knots[2]!.end!.y };
    const e = expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots } }),
      'MATCH_AMBIGUOUS',
    );
    expect(e.details).toMatchObject({
      unmatchedNewKnots: [2],
      oldKnotsWithLockOrOther: [{ index: 2, other: true, locked: true }],
    });
    expectUnchanged(store, before);
  });

  test('the same edit succeeds once the caller says which knot it is', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.outline;
    const knots: KnotInput[] = explicit(cur);
    knots[2] = { source: 2, end: { x: cur.knots[2]!.end.x + 0.3, y: cur.knots[2]!.end.y } };
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    expect(r.preserved).toEqual({ locks: 1, otherFlags: 1 });
  });

  test('or gives the attributes outright', () => {
    const store = storeWith(advancedFish());
    const knots = legacy(store.getState().board!.outline);
    knots[2]!.end = { x: knots[2]!.end!.x + 0.3, y: knots[2]!.end!.y };
    knots[2]!.other = true;
    knots[2]!.lock = null;
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    expect(r.matches[2]).toMatchObject({ how: 'explicit-attributes' });
    expect(store.getState().board!.outline.knots[2]!.lock).toBeUndefined();
    expect(r.warnings.some((w) => /removed knot 2 carried other and lock/.test(w))).toBe(true);
  });

  test('legacy call on a curve with no attributes needs no sources', () => {
    const store = storeWith(readBoardJson(retroFishJson).board);
    const knots = legacy(store.getState().board!.bottom);
    knots[1]!.end = { x: knots[1]!.end!.x, y: knots[1]!.end!.y + 0.05 };
    knots[1]!.tangentToPrev = {
      x: knots[1]!.tangentToPrev!.x,
      y: knots[1]!.tangentToPrev!.y + 0.05,
    };
    knots[1]!.tangentToNext = {
      x: knots[1]!.tangentToNext!.x,
      y: knots[1]!.tangentToNext!.y + 0.05,
    };
    const r = applyCurveReplacement(store, { target: BOTTOM, spline: { knots } });
    expect(r.changed).toBe(true);
  });

  test('two old knots at one position cannot be told apart', () => {
    const fish = advancedFish();
    const k = fish.outline.knots;
    const dup: Knot[] = [
      ...k.slice(0, 3),
      { ...k[2]!, other: false, lock: undefined } as Knot,
      ...k.slice(3),
    ];
    // Plan directly: a curve with a doubled knot.
    const spline = { ...fish.outline, knots: dup };
    expectCode(
      () => planCurveReplacement(spline as Spline, 'outline', { knots: legacy(spline as Spline) }),
      'MATCH_AMBIGUOUS',
    );
  });

  test('mixing sources and no sources, duplicates and reordering are refused', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const cur = before.board!.outline;
    const mixed: KnotInput[] = legacy(cur);
    mixed[0]!.source = 0;
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots: mixed } }),
      'MATCH_PARTIAL',
    );
    const dup = explicit(cur);
    dup[3] = { source: 2 };
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots: dup } }),
      'DUPLICATE_SOURCE',
    );
    const swapped = explicit(cur);
    [swapped[2], swapped[3]] = [swapped[3]!, swapped[2]!];
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots: swapped } }),
      'ORDER',
    );
    const bad = explicit(cur);
    bad[1] = { source: 99 };
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots: bad } }),
      'INVALID_SOURCE',
    );
    const newWithoutPoints = explicit(cur);
    newWithoutPoints.splice(2, 0, { source: 'new' });
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots: newWithoutPoints } }),
      'INVALID_POINT',
    );
    const unknownField = wire(cur) as Record<string, unknown>[];
    unknownField[0]!.weight = 1;
    expectCode(
      () =>
        applyCurveReplacement(store, {
          target: OUTLINE,
          spline: { knots: unknownField as KnotInput[] },
        }),
      'INVALID_KNOT',
    );
    expectUnchanged(store, before);
  });
});

describe('locks are enforced', () => {
  test('moving a locked handle off its direction is refused', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const cur = before.board!.bottom;
    const knots = explicit(cur);
    const k = cur.knots[1]!;
    knots[1] = { source: 1, tangentToNext: { x: k.tangentToNext.x, y: k.tangentToNext.y + 1 } };
    const e = expectCode(
      () => applyCurveReplacement(store, { target: BOTTOM, spline: { knots } }),
      'LOCK_CONFLICT',
    );
    expect(e.details).toMatchObject([{ knot: 1, handles: ['next'] }]);
    expectUnchanged(store, before);
  });

  test('lengthening a locked handle along its direction is allowed', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.bottom;
    const k = cur.knots[1]!;
    const knots = explicit(cur);
    knots[1] = {
      source: 1,
      tangentToNext: { x: k.end.x + 2 * (k.tangentToNext.x - k.end.x), y: k.tangentToNext.y },
    };
    const r = applyCurveReplacement(store, { target: BOTTOM, spline: { knots } });
    expect(r.changed).toBe(true);
    expect(lockConflicts(store.getState().board!.bottom.knots[1]!)).toEqual([]);
  });

  test('a zero-length handle never conflicts', () => {
    const k = advancedFish().bottom.knots[1]!;
    expect(lockConflicts({ ...k, tangentToNext: k.end })).toEqual([]);
  });

  test('invalid lock input', () => {
    const store = storeWith(advancedFish());
    const knots = explicit(store.getState().board!.outline);
    knots[2] = { source: 2, lock: { prev: { x: 0, y: 0 } } };
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots } }),
      'INVALID_LOCK',
    );
    knots[2] = { source: 2, lock: {} };
    expectCode(
      () => applyCurveReplacement(store, { target: OUTLINE, spline: { knots } }),
      'INVALID_LOCK',
    );
  });
});

describe('adding and removing knots', () => {
  test('insert a new knot between two old ones; old attributes stay on their knots', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.outline;
    const a = cur.knots[2]!;
    const b = cur.knots[3]!;
    const mid = { x: (a.end.x + b.end.x) / 2, y: (a.end.y + b.end.y) / 2 + 0.2 };
    const knots: KnotInput[] = [
      ...explicit(cur).slice(0, 3),
      {
        source: 'new',
        end: mid,
        tangentToPrev: { x: mid.x - 3, y: mid.y },
        tangentToNext: { x: mid.x + 3, y: mid.y },
      },
      ...explicit(cur).slice(3),
    ];
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    const out = store.getState().board!.outline.knots;
    expect(out).toHaveLength(cur.knots.length + 1);
    expect(out[2]!.lock).toEqual(a.lock);
    expect(out[2]!.other).toBe(true);
    expect(out[3]!.other).toBe(false);
    expect(out[3]!.lock).toBeUndefined();
    expect(out[3]!.continuous).toBe(true);
    expect(out[4]).toEqual(b);
    expect(r.knotsAfter).toBe(r.knotsBefore + 1);
    expect(r.removed).toEqual([]);
  });

  test('remove a knot by leaving it out; the report names it', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.deck;
    const knots = explicit(cur).filter((_, i) => i !== 1);
    const r = applyCurveReplacement(store, { target: DECK, spline: { knots } });
    expect(r.removed).toEqual([1]);
    const out = store.getState().board!.deck.knots;
    expect(out).toHaveLength(cur.knots.length - 1);
    // Deck knot 2 carried `other`; it is now knot 1 and still carries it.
    expect(out[1]!.other).toBe(true);
  });

  test('too few knots, and a curve whose points go backwards, are refused', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    expectCode(
      () => applyCurveReplacement(store, { target: DECK, spline: { knots: [{ source: 0 }] } }),
      'INVALID_SPLINE',
    );
    const cur = before.board!.bottom;
    const knots = explicit(cur);
    knots[1] = {
      source: 1,
      end: { x: cur.knots[cur.knots.length - 1]!.end.x + 5, y: cur.knots[1]!.end.y },
    };
    expectCode(
      () => applyCurveReplacement(store, { target: BOTTOM, spline: { knots } }),
      'INVALID_SHAPE',
    );
    expectUnchanged(store, before);
  });
});

describe('cross-sections', () => {
  test('replacing one cross-section leaves the others and the global curves alone', () => {
    const store = storeWith(advancedFish());
    const before = store.getState().board!;
    const target: SplineTarget = { kind: 'crossSection', index: 3 };
    const cur = getTargetSpline(before, target);
    const knots = explicit(cur);
    const k = cur.knots[1]!;
    knots[1] = { source: 1, end: { x: k.end.x, y: k.end.y + 0.1 } };
    const r = applyCurveReplacement(store, { target, spline: { knots } });
    expect(r.changed).toBe(true);
    const after = store.getState().board!;
    expect(after.crossSections).toHaveLength(before.crossSections.length);
    after.crossSections.forEach((c, i) => {
      expect(c.position).toBe(before.crossSections[i]!.position);
      if (i !== 3) expect(c.spline.knots).toEqual(before.crossSections[i]!.spline.knots);
    });
    // The section's own lock and flag survive.
    expect(after.crossSections[3]!.spline.knots[2]!.lock).toEqual(
      before.crossSections[3]!.spline.knots[2]!.lock,
    );
    expect(after.crossSections[3]!.spline.knots[2]!.other).toBe(true);
    expect(r.alsoChanged.filter((n) => n.startsWith('crossSection'))).toEqual([]);
  });

  test('the tail and nose end sections cannot be replaced', () => {
    const store = storeWith(advancedFish());
    const n = store.getState().board!.crossSections.length;
    for (const index of [0, n - 1, n, -1, 1.5])
      expectCode(
        () =>
          applyCurveReplacement(store, {
            target: { kind: 'crossSection', index },
            spline: { knots: [] },
          }),
        'INVALID_TARGET',
      );
  });

  test('editing the deck keeps section count and stations, and reports sections that follow it', () => {
    const store = storeWith(advancedFish());
    const before = store.getState().board!;
    const cur = before.deck;
    const knots = explicit(cur);
    const k = cur.knots[2]!;
    knots[2] = { source: 2, end: { x: k.end.x, y: k.end.y + 0.3 } };
    const r = applyCurveReplacement(store, { target: DECK, spline: { knots } });
    const after = store.getState().board!;
    expect(after.crossSections.map((c) => c.position)).toEqual(
      before.crossSections.map((c) => c.position),
    );
    expect(r.alsoChanged).not.toContain('crossSection count');
    expect(getVolume(after)).toBeGreaterThan(getVolume(before));
    // Every section's lock and flag survive the slaving pass.
    expect(after.crossSections[3]!.spline.knots[2]!.lock).toEqual(
      before.crossSections[3]!.spline.knots[2]!.lock,
    );
  });
});

describe('failure, dry run, revision, undo', () => {
  test('a successful edit is exactly one undo step, and undo restores the board', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const cur = before.board!.outline;
    const knots = explicit(cur);
    knots[3] = { source: 3, end: { x: cur.knots[3]!.end.x, y: cur.knots[3]!.end.y + 0.4 } };
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    expect(r.undo).toEqual({ label: REPLACE_LABEL, available: true });
    expect(store.getState().past).toHaveLength(before.past.length + 1);
    store.getState().undo();
    expect(store.getState().board).toBe(before.board);
    expect(JSON.stringify(store.getState().board)).toBe(before.json);
    store.getState().redo();
    expect(store.getState().board!.outline.knots[3]!.end.y).toBeCloseTo(
      cur.knots[3]!.end.y + 0.4,
      12,
    );
  });

  test('dry run reports without changing board or history', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const cur = before.board!.outline;
    const knots = explicit(cur);
    knots[3] = { source: 3, end: { x: cur.knots[3]!.end.x, y: cur.knots[3]!.end.y + 0.4 } };
    const r = applyCurveReplacement(store, { target: OUTLINE, spline: { knots }, dryRun: true });
    expect(r).toMatchObject({ changed: true, dryRun: true });
    expect(r.revisionAfter).not.toBe(r.revisionBefore);
    expectUnchanged(store, before);
  });

  test('a stale revision is refused', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const rev = describeCurve(before.board!, OUTLINE).revision;
    expect(rev).toBe(curveRevision(before.board!.outline));
    expectCode(
      () =>
        applyCurveReplacement(store, {
          target: OUTLINE,
          spline: { knots: explicit(before.board!.outline) },
          expectedRevision: 'x' + rev,
        }),
      'STALE',
    );
    expectUnchanged(store, before);
    const r = applyCurveReplacement(store, {
      target: OUTLINE,
      spline: { knots: explicit(before.board!.outline) },
      expectedRevision: rev,
    });
    expect(r.changed).toBe(false);
  });

  test('revision changes with a flag alone', () => {
    const a = advancedFish().outline;
    const b = { ...a, knots: a.knots.map((k, i) => (i === 3 ? { ...k, other: true } : k)) };
    expect(curveRevision(a)).not.toBe(curveRevision(b));
  });

  test('a post-check failure rolls back board and history exactly', () => {
    const store = storeWith(advancedFish());
    const target: SplineTarget = { kind: 'crossSection', index: 3 };
    // Leave a redo entry in place: a failed edit must not eat it either.
    const cur0 = getTargetSpline(store.getState().board!, DECK);
    const k0 = explicit(cur0);
    k0[2] = { source: 2, end: { x: cur0.knots[2]!.end.x, y: cur0.knots[2]!.end.y + 0.1 } };
    applyCurveReplacement(store, { target: DECK, spline: { knots: k0 } });
    store.getState().undo();
    const before = snapshot(store);
    expect(before.future).toHaveLength(1);
    const real = store.getState().replaceSpline;
    store.setState({
      replaceSpline: (t, s) => {
        real(t, s);
        const b = store.getState().board!;
        store.setState({
          board: {
            ...b,
            deck: { ...b.deck, knots: b.deck.knots.map((k) => ({ ...k, end: { x: NaN, y: 0 } })) },
          },
        });
      },
    });
    const cur = getTargetSpline(before.board!, target);
    const knots = explicit(cur);
    knots[1] = { source: 1, end: { x: cur.knots[1]!.end.x, y: cur.knots[1]!.end.y + 0.1 } };
    expectCode(
      () => applyCurveReplacement(store, { target, spline: { knots } }),
      'POST_CHECK_FAILED',
    );
    store.setState({ replaceSpline: real });
    expectUnchanged(store, before);
  });

  test('refused while an interactive drag is in progress', () => {
    const store = storeWith(advancedFish());
    store.getState().beginEdit('drag');
    const before = snapshot(store);
    expectCode(
      () =>
        applyCurveReplacement(store, {
          target: OUTLINE,
          spline: { knots: explicit(before.board!.outline) },
        }),
      'BUSY',
    );
    expectUnchanged(store, before);
  });

  test('no board', () => {
    expectCode(
      () => applyCurveReplacement(createBoardStore(), { target: OUTLINE, spline: { knots: [] } }),
      'NO_BOARD',
    );
  });
});

describe('V13: geometry reconstruction through replace_curve', () => {
  test('a Shortboard rebuilt into the Retro Fish by curve replacement alone', () => {
    const fish = advancedFish();
    const store = storeWith(
      loadBoardTemplate(BOARD_TEMPLATES.find((t) => t.name === 'Shortboard')!),
    );
    const st = () => store.getState();
    st().setInterpolationType(fish.interpolationType);
    // Match the stations: add the fish's, then drop the old ones (the store always keeps one).
    const wanted = fish.crossSections.slice(1, -1).map((c) => c.position);
    for (const x of wanted) st().addCrossSection(x);
    for (let i = st().board!.crossSections.length - 2; i >= 1; i--)
      if (!wanted.includes(st().board!.crossSections[i]!.position)) st().deleteCrossSection(i);
    expect(
      st()
        .board!.crossSections.map((c) => c.position)
        .slice(1, -1),
    ).toEqual(fish.crossSections.map((c) => c.position).slice(1, -1));

    // Global curves first (sections follow them), then each section, through the wire format.
    const neededAllow: string[] = [];
    for (const target of [OUTLINE, DECK, BOTTOM]) {
      const src = getTargetSpline(fish, target);
      const cur = getTargetSpline(st().board!, target);
      // New knots everywhere: give each its attributes outright (no old knot to inherit from).
      const knots = wire(src).map((k) => ({ ...k, source: 'new' as const, lock: k.lock ?? null }));
      void cur;
      // Swapping one curve at a time passes through boards that are not valid (the fish
      // deck over the shortboard bottom); that is refused, unchanged, unless asked for.
      const before = snapshot(store);
      try {
        applyCurveReplacement(store, { target, spline: { knots } });
      } catch (e) {
        expect((e as CurveEditError).code).toBe('POST_CHECK_FAILED');
        expectUnchanged(store, before);
        neededAllow.push(target.kind);
        const r = applyCurveReplacement(store, {
          target,
          spline: { knots },
          allowInvalidResult: true,
        });
        expect(r.warnings.some((w) => w.startsWith('RESULT_INVALID'))).toBe(true);
      }
    }
    expect(neededAllow.length).toBeGreaterThan(0);
    for (let i = 1; i < fish.crossSections.length - 1; i++) {
      const target: SplineTarget = { kind: 'crossSection', index: i };
      const knots = wire(fish.crossSections[i]!.spline).map((k) => ({
        ...k,
        source: 'new' as const,
        lock: k.lock ?? null,
      }));
      applyCurveReplacement(store, { target, spline: { knots } });
    }

    const b = st().board!;
    expect(checkBoard(b)).toEqual({ fatal: [], shape: [] });
    // Geometry: every editable curve knot-for-knot, flags and locks included.
    for (const target of allTargets(fish))
      expect(getTargetSpline(b, target).knots, JSON.stringify(target)).toEqual(
        getTargetSpline(fish, target).knots,
      );
    expect(b.interpolationType).toBe(fish.interpolationType);
    expect(getVolume(b)).toBeCloseTo(getVolume(fish), 6);
    // Not the document: fins are not a curve, so replace_curve does not carry them.
    expect(b.fins.setup).not.toBe(fish.fins.setup);
  });

  test('a full round trip of the advanced fish through its own curves is a no-op', () => {
    const fish = advancedFish();
    const store = storeWith(fish);
    const loaded = store.getState().board!;
    for (const target of allTargets(loaded)) {
      const r = applyCurveReplacement(store, {
        target,
        spline: { knots: wire(getTargetSpline(loaded, target)) },
      });
      expect(r.changed).toBe(false);
    }
    expect(store.getState().board).toBe(loaded);
    expect(store.getState().past).toHaveLength(0);
  });
});

// --- stage E ------------------------------------------------------------------------

describe('stage E: dry run on an isolated copy', () => {
  test('the app store gets no update at all, and the report equals the real edit', () => {
    const store = storeWith(advancedFish());
    const cur = store.getState().board!.outline;
    const knots = explicit(cur);
    knots[3] = { source: 3, end: { x: cur.knots[3]!.end.x, y: cur.knots[3]!.end.y + 0.4 } };
    let updates = 0;
    const unsubscribe = store.subscribe(() => {
      updates += 1;
    });
    const dry = applyCurveReplacement(store, { target: OUTLINE, spline: { knots }, dryRun: true });
    unsubscribe();
    expect(updates).toBe(0);
    const real = applyCurveReplacement(store, { target: OUTLINE, spline: { knots } });
    const strip = (r: typeof dry) => ({ ...r, dryRun: undefined, undo: undefined });
    expect(strip(dry)).toEqual(strip(real));
  });

  test('a dry run that would fail fails the same way, still without touching the store', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    let updates = 0;
    const unsubscribe = store.subscribe(() => {
      updates += 1;
    });
    const cur = before.board!.deck;
    const knots = explicit(cur);
    knots[2] = { source: 2, end: { x: cur.knots[2]!.end.x, y: -2 } };
    expectCode(
      () => applyCurveReplacement(store, { target: DECK, spline: { knots }, dryRun: true }),
      'POST_CHECK_FAILED',
    );
    unsubscribe();
    expect(updates).toBe(0);
    expectUnchanged(store, before);
  });
});

describe('stage E: length changes and cross-section stations', () => {
  /** The outline with every knot on the nose station moved to x = `length`. */
  const shortened = (b: BezierBoard, length: number): KnotInput[] => {
    const nose = Math.max(...b.outline.knots.map((k) => k.end.x));
    return b.outline.knots.map((k, i) =>
      k.end.x === nose ? { source: i, end: { x: length, y: k.end.y } } : { source: i },
    );
  };

  test('shortening the outline brings the nose end section along, and reports it', () => {
    const store = storeWith(advancedFish());
    const b = store.getState().board!;
    const n = b.crossSections.length;
    const lastInterior = b.crossSections[n - 2]!.position;
    const length = (lastInterior + b.crossSections[n - 1]!.position) / 2;
    const r = applyCurveReplacement(store, {
      target: OUTLINE,
      spline: { knots: shortened(b, length) },
    });
    const after = store.getState().board!;
    expect(after.crossSections[n - 1]!.position).toBeCloseTo(length, 9);
    expect(r.sectionPositionsChanged).toEqual([
      {
        index: n - 1,
        before: b.crossSections[n - 1]!.position,
        after: after.crossSections[n - 1]!.position,
      },
    ]);
  });

  test('shortening past an interior section is refused with SECTION_OUT_OF_RANGE, nothing changes', () => {
    const store = storeWith(advancedFish());
    const before = snapshot(store);
    const b = before.board!;
    const n = b.crossSections.length;
    const e = expectCode(
      () =>
        applyCurveReplacement(store, {
          target: OUTLINE,
          spline: { knots: shortened(b, b.crossSections[n - 2]!.position - 1) },
        }),
      'SECTION_OUT_OF_RANGE',
    );
    expect(e.details).toMatchObject([{ index: n - 2 }]);
    expectUnchanged(store, before);
    expect(store.getState().rejectedEdit).toBeNull();
    // The dry run says the same, from its isolated copy.
    expectCode(
      () =>
        applyCurveReplacement(store, {
          target: OUTLINE,
          spline: { knots: shortened(b, b.crossSections[n - 2]!.position - 1) },
          dryRun: true,
        }),
      'SECTION_OUT_OF_RANGE',
    );
    expectUnchanged(store, before);
  });
});
