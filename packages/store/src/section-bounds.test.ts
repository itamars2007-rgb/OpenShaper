// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * End sections follow the board length, and an edit may not leave an interior
 * cross-section outside the board.
 *
 * Found in the live MCP test of stage D: shortening a board through its outline left
 * the nose end section at the old length (180 cm on a 165.1 cm board). The stale
 * station had no effect on the mesh or the volume, but it was saved in the file and it
 * let an interior section be moved past the nose (moveCrossSectionPosition clamps to
 * the neighbouring stations, so to just short of the stale 180).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getLength, type BezierBoard } from '@openshaper/kernel';
import { parseBrd } from '@openshaper/io';
import { createBoardStore } from './board-store';
import { enforceJunctions, getTargetSpline, moveKnotEnd, sectionsOutOfRange } from './edits';

const here = dirname(fileURLToPath(import.meta.url));
const shortboard = (): BezierBoard =>
  parseBrd(readFileSync(resolve(here, '../../../docs/specs/golden/shortboard.brd'), 'utf8')).board;

const loaded = () => {
  const store = createBoardStore();
  store.getState().load(shortboard());
  return store;
};

const positions = (b: BezierBoard) => b.crossSections.map((c) => c.position);
const noseIndex = (b: BezierBoard) => b.outline.knots.length - 1;
const lastInterior = (b: BezierBoard) => b.crossSections[b.crossSections.length - 2]!.position;

/**
 * The outline with its nose moved to x = `length`: every knot on the nose station moves
 * (the reference shortboard has a two-knot vertical nose wall), handles travel with it.
 */
const outlineWithLength = (b: BezierBoard, length: number) => {
  let s = getTargetSpline(b, { kind: 'outline' });
  const nose = getLength(b);
  s.knots.forEach((k, i) => {
    if (k.end.x === nose) s = moveKnotEnd(s, i, { x: length, y: k.end.y });
  });
  return s;
};

describe('end sections follow the length', () => {
  it('a loaded board has its end sections at 0 and length', () => {
    const b = loaded().getState().board!;
    const p = positions(b);
    expect(p[0]).toBe(0);
    expect(p[p.length - 1]).toBe(getLength(b));
  });

  it('shortening the outline brings the nose end section with it', () => {
    const store = loaded();
    const b = store.getState().board!;
    const target = (lastInterior(b) + getLength(b)) / 2; // still ahead of every section
    store.getState().replaceSpline({ kind: 'outline' }, outlineWithLength(b, target));
    const after = store.getState().board!;
    expect(getLength(after)).toBeCloseTo(target, 9);
    expect(positions(after).at(-1)).toBe(getLength(after));
    expect(positions(after)[0]).toBe(0);
    expect(positions(after).slice(1, -1)).toEqual(positions(b).slice(1, -1));
    expect(store.getState().rejectedEdit).toBeNull();
  });

  it('lengthening the outline moves it out too', () => {
    const store = loaded();
    const b = store.getState().board!;
    store.getState().replaceSpline({ kind: 'outline' }, outlineWithLength(b, getLength(b) + 10));
    const after = store.getState().board!;
    expect(positions(after).at(-1)).toBe(getLength(after));
  });

  it('undo restores the old end-section position with the old length', () => {
    const store = loaded();
    const b = store.getState().board!;
    store.getState().replaceSpline({ kind: 'outline' }, outlineWithLength(b, getLength(b) - 1));
    store.getState().undo();
    expect(store.getState().board).toBe(b);
  });

  it('a stale nose station in an older board is repaired on load', () => {
    const b = shortboard();
    const stale = {
      ...b,
      crossSections: b.crossSections.map((c, i, all) =>
        i === all.length - 1 ? { ...c, position: c.position + 15 } : c,
      ),
    };
    const fixed = enforceJunctions(stale);
    expect(positions(fixed).at(-1)).toBe(getLength(fixed));
  });
});

describe('an interior section may not end up outside the board', () => {
  it('a curve edit that would do it is refused, and nothing changes', () => {
    const store = loaded();
    const before = store.getState();
    const b = before.board!;
    const short = lastInterior(b) - 2; // the nose now behind the last interior section
    store.getState().replaceSpline({ kind: 'outline' }, outlineWithLength(b, short));
    const s = store.getState();
    expect(s.board).toBe(b);
    expect(s.past).toBe(before.past);
    expect(s.future).toBe(before.future);
    expect(s.rejectedEdit).toMatchObject({
      label: 'Claude: Replace curve',
      reason: 'section-out-of-range',
      sections: [{ index: b.crossSections.length - 2 }],
    });
  });

  it('a drag may pass through it, but is refused when it ends there', () => {
    const store = loaded();
    const b = store.getState().board!;
    const pastBefore = store.getState().past.length;
    const i = noseIndex(b);
    const y = b.outline.knots[i]!.end.y;
    store.getState().beginEdit('Drag nose');
    // A drag can only move one point; shorten the nose wall's other knot first, in the
    // same grouped edit, so that the length really changes.
    const wall = noseIndex(b) - 1;
    const wy = b.outline.knots[wall]!.end.y;
    store.getState().moveControlPoint({ kind: 'outline' }, wall, { x: lastInterior(b) - 2, y: wy });
    store.getState().moveControlPoint({ kind: 'outline' }, i, { x: lastInterior(b) - 2, y });
    // Mid-drag: the temporary state is allowed, and the nose end section stays ahead of
    // the interior sections so the station list remains sorted.
    const mid = store.getState().board!;
    expect(sectionsOutOfRange(mid).length).toBe(1);
    const p = positions(mid);
    expect([...p].sort((a, c) => a - c)).toEqual(p);
    store.getState().endEdit();
    const s = store.getState();
    expect(s.board).toBe(b);
    expect(s.past.length).toBe(pastBefore);
    expect(s.editing).toBe(false);
    expect(s.rejectedEdit?.reason).toBe('section-out-of-range');
  });

  it('a drag that comes back inside before it ends is kept', () => {
    const store = loaded();
    const b = store.getState().board!;
    const i = noseIndex(b);
    const y = b.outline.knots[i]!.end.y;
    const wall = noseIndex(b) - 1;
    const wy = b.outline.knots[wall]!.end.y;
    store.getState().beginEdit('Drag nose');
    store.getState().moveControlPoint({ kind: 'outline' }, wall, { x: lastInterior(b) - 2, y: wy });
    store.getState().moveControlPoint({ kind: 'outline' }, i, { x: lastInterior(b) - 2, y });
    store.getState().moveControlPoint({ kind: 'outline' }, i, { x: getLength(b) - 1, y });
    store.getState().moveControlPoint({ kind: 'outline' }, wall, { x: getLength(b) - 1, y: wy });
    store.getState().endEdit();
    const s = store.getState();
    expect(getLength(s.board!)).toBeCloseTo(getLength(b) - 1, 9);
    expect(positions(s.board!).at(-1)).toBe(getLength(s.board!));
    expect(s.rejectedEdit).toBeNull();
    expect(s.past.at(-1)?.label).toBe('Move control point');
  });

  it('a board that already has one stays editable (only creating it is refused)', () => {
    const store = loaded();
    const b = store.getState().board!;
    // Build the invalid state directly, as an imported file could carry it.
    const nose = lastInterior(b) - 2;
    const bad = enforceJunctions({ ...b, outline: outlineWithLength(b, nose) });
    store.getState().load(bad);
    expect(sectionsOutOfRange(store.getState().board!).length).toBe(1);
    store.getState().setFinSetup('single');
    expect(store.getState().board!.fins.setup).toBe('single');
    expect(store.getState().rejectedEdit).toBeNull();
  });

  it('the next accepted edit clears the rejection', () => {
    const store = loaded();
    const b = store.getState().board!;
    store.getState().replaceSpline({ kind: 'outline' }, outlineWithLength(b, lastInterior(b) - 2));
    expect(store.getState().rejectedEdit).not.toBeNull();
    store.getState().setFinSetup('single');
    expect(store.getState().rejectedEdit).toBeNull();
  });
});
