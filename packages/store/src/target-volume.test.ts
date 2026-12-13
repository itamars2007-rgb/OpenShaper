import { describe, expect, it } from 'vitest';
import { getVolume, getThickness } from '@openshaper/kernel';
import type { BezierBoard } from '@openshaper/kernel';
import { fitTargetVolume } from './target-volume';
import fish from '../../kernel/src/test-support/fish-diagnostic.json';

const original = fish as unknown as BezierBoard;
const initialVolume = getVolume(original) / 1000;

describe('Target volume', () => {
  for (const factor of [0.9, 1.1, 1.2]) {
    it(`fits volume factor ${factor}`, () => {
      const target = initialVolume * factor;
      const result = fitTargetVolume(original, target);

      console.log({
        target,
        achieved: result.after,
        error: Math.abs(result.after - target),
        oldThickness: getThickness(original),
        newThickness: getThickness(result.board),
      });

      expect(Math.abs(result.after - target)).toBeLessThanOrEqual(0.01);

      expect(result.board.bottom).toBe(original.bottom);
      expect(result.board.outline).toBe(original.outline);
      expect(result.board.fins).toBe(original.fins);

      expect(result.board.crossSections.map((s) => s.position)).toEqual(
        original.crossSections.map((s) => s.position),
      );

      expect(getVolume(original) / 1000).toBe(initialVolume);
    });
  }

  it('rejects invalid targets', () => {
    expect(() => fitTargetVolume(original, -10)).toThrow();
    expect(() => fitTargetVolume(original, 1000)).toThrow();
  });
});

describe('Target volume keeps deck locks (finding 4.1)', () => {
  // Lock an interior deck knot with two real handles, along their current directions.
  const unit = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    return { x: (to.x - from.x) / len, y: (to.y - from.y) / len };
  };
  const far = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y) > 1e-3;
  const li = original.deck.knots.findIndex(
    (k, i) => i > 0 && far(k.end, k.tangentToPrev) && far(k.end, k.tangentToNext),
  );
  const k1 = original.deck.knots[li]!;
  const locked: BezierBoard = {
    ...original,
    deck: {
      ...original.deck,
      knots: original.deck.knots.map((k, i) =>
        i === li
          ? {
              ...k,
              lock: { prev: unit(k1.end, k1.tangentToPrev), next: unit(k1.end, k1.tangentToNext) },
            }
          : k,
      ),
    },
  };

  it('the geometry is identical to an unlocked board; only the lock is added, turned', () => {
    const target = initialVolume * 1.1;
    const plain = fitTargetVolume(original, target);
    const withLock = fitTargetVolume(locked, target);
    expect(withLock.after).toBe(plain.after);
    expect(withLock.factor).toBe(plain.factor);
    const strip = (b: BezierBoard) => b.deck.knots.map(({ lock: _lock, ...rest }) => rest);
    expect(strip(withLock.board)).toEqual(strip(plain.board));
    expect(withLock.board.crossSections).toEqual(plain.board.crossSections);

    expect(li).toBeGreaterThan(0);
    const k = withLock.board.deck.knots[li]!;
    expect(k.lock?.prev).toBeDefined();
    expect(k.lock?.next).toBeDefined();
    const prev = unit(k.end, k.tangentToPrev);
    const next = unit(k.end, k.tangentToNext);
    expect(k.lock!.prev!.x).toBeCloseTo(prev.x, 12);
    expect(k.lock!.prev!.y).toBeCloseTo(prev.y, 12);
    expect(k.lock!.next!.x).toBeCloseTo(next.x, 12);
    expect(k.lock!.next!.y).toBeCloseTo(next.y, 12);
    // Knots without a lock do not gain one.
    expect(withLock.board.deck.knots.filter((x) => x.lock)).toHaveLength(1);
  });
});
