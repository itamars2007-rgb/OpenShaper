// SPDX-License-Identifier: GPL-3.0-or-later
import {
  board,
  crossSection,
  knot,
  splineFromKnots,
  vec2,
  type BezierBoard,
} from '@openshaper/kernel';
import { describe, expect, it } from 'vitest';
import { createBoardStore } from './board-store';

const k = (ex: number, ey: number) => knot(vec2(ex, ey), vec2(ex - 5, ey), vec2(ex + 5, ey));
const prof = splineFromKnots([
  knot(vec2(0, 5), vec2(0, 5), vec2(10, 5)),
  knot(vec2(10, 8), vec2(10, 6), vec2(10, 8)),
]);
const makeBoard = (deckY = 11, sections = [0, 50, 100]): BezierBoard =>
  board(
    splineFromKnots([k(0, 0), k(50, 20), k(100, 0)]),
    splineFromKnots([k(0, 5), k(100, 5)]),
    splineFromKnots([k(0, deckY), k(100, deckY)]),
    sections.map((x) => crossSection(x, prof)),
  );

const loaded = () => {
  const store = createBoardStore();
  store.getState().load(makeBoard());
  return store;
};

describe('commitExternalEdit', () => {
  it('installs the given board as one labelled undo step, unchanged and by identity', () => {
    const store = loaded();
    const before = store.getState().board!;
    const next = makeBoard(13);
    expect(
      store.getState().commitExternalEdit(next, [], 'Claude: Edit curves (2 operations)'),
    ).toBe(true);
    const s = store.getState();
    expect(s.board).toBe(next); // no adjust pass ran on it
    expect(s.past).toHaveLength(1);
    expect(s.past[0]!.label).toBe('Claude: Edit curves (2 operations)');
    expect(s.past[0]!.board).toBe(before);
  });

  it('one undo restores the exact previous document, one redo the edit', () => {
    const store = loaded();
    const before = store.getState().board!;
    const next = makeBoard(13);
    store.getState().commitExternalEdit(next, [], 'X');
    store.getState().undo();
    expect(store.getState().board).toBe(before);
    expect(store.getState().canUndo()).toBe(false);
    store.getState().redo();
    expect(store.getState().board).toBe(next);
  });

  it('clears the redo stack like any new edit', () => {
    const store = loaded();
    store.getState().commitExternalEdit(makeBoard(12), [], 'A');
    store.getState().undo();
    expect(store.getState().future).toHaveLength(1);
    store.getState().commitExternalEdit(makeBoard(13), [], 'B');
    expect(store.getState().future).toHaveLength(0);
  });

  it('keeps the history within its 200-step limit', () => {
    const store = loaded();
    for (let i = 0; i < 205; i++)
      store.getState().commitExternalEdit(makeBoard(11 + (i % 2) + 0.001 * i), [], `E${i}`);
    expect(store.getState().past).toHaveLength(200);
    expect(store.getState().past[199]!.label).toBe('E204');
  });

  it('carries the reference points into the same step', () => {
    const store = loaded();
    const refs = [{ id: 'r1', x: 10, y: 2, view: 'outline' }] as unknown as Parameters<
      ReturnType<typeof store.getState>['commitExternalEdit']
    >[1];
    store.getState().commitExternalEdit(makeBoard(12), refs, 'A');
    expect(store.getState().refPoints).toBe(refs);
    store.getState().undo();
    expect(store.getState().refPoints).toEqual([]);
  });

  it('is refused mid-drag, with nothing changed', () => {
    const store = loaded();
    store.getState().beginEdit();
    const snap = store.getState();
    expect(store.getState().commitExternalEdit(makeBoard(13), [], 'A')).toBe(false);
    expect(store.getState().board).toBe(snap.board);
    expect(store.getState().past).toBe(snap.past);
  });

  it('is refused with no board', () => {
    expect(createBoardStore().getState().commitExternalEdit(makeBoard(), [], 'A')).toBe(false);
  });

  it('is refused when it would newly leave an interior section outside the board', () => {
    const store = loaded();
    const before = store.getState().board!;
    expect(store.getState().commitExternalEdit(makeBoard(11, [0, 150, 100]), [], 'A')).toBe(false);
    expect(store.getState().board).toBe(before);
    expect(store.getState().past).toHaveLength(0);
    expect(store.getState().rejectedEdit?.reason).toBe('section-out-of-range');
  });

  it('drops a selection whose spline changed its knot count, keeps one that did not', () => {
    const store = loaded();
    store.getState().select({ target: { kind: 'deck' }, index: 1 } as never);
    store.getState().commitExternalEdit(makeBoard(13), [], 'A');
    expect(store.getState().selection).not.toBeNull();
    const fewer = board(
      splineFromKnots([k(0, 0), k(100, 0)]),
      makeBoard().bottom,
      makeBoard().deck,
      makeBoard().crossSections,
    );
    store.getState().select({ target: { kind: 'outline' }, index: 2 } as never);
    store.getState().commitExternalEdit(fewer, [], 'B');
    expect(store.getState().selection).toBeNull();
  });
});
