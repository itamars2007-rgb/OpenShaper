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

  it('the lock is kept unchanged and the locked handles keep their direction (WP9 9c)', () => {
    const target = initialVolume * 1.1;
    const withLock = fitTargetVolume(locked, target);
    expect(Math.abs(withLock.after - target)).toBeLessThanOrEqual(0.01);

    expect(li).toBeGreaterThan(0);
    const k = withLock.board.deck.knots[li]!;
    expect(k.lock).toEqual(locked.deck.knots[li]!.lock);
    const prev = unit(k.end, k.tangentToPrev);
    const next = unit(k.end, k.tangentToNext);
    expect(prev.x).toBeCloseTo(k.lock!.prev!.x, 12);
    expect(prev.y).toBeCloseTo(k.lock!.prev!.y, 12);
    expect(next.x).toBeCloseTo(k.lock!.next!.x, 12);
    expect(next.y).toBeCloseTo(k.lock!.next!.y, 12);
    // A locked handle keeps its length too: only the knot moves.
    expect(Math.hypot(k.tangentToPrev.x - k.end.x, k.tangentToPrev.y - k.end.y)).toBeCloseTo(
      Math.hypot(k1.tangentToPrev.x - k1.end.x, k1.tangentToPrev.y - k1.end.y),
      9,
    );
    // Knots without a lock do not gain one.
    expect(withLock.board.deck.knots.filter((x) => x.lock)).toHaveLength(1);
  });
});
