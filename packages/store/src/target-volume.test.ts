import { describe, expect, it } from 'vitest';
import {
  getVolume,
  getThickness
} from '@openshaper/kernel';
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
        newThickness: getThickness(result.board)
      });

      expect(Math.abs(result.after - target))
        .toBeLessThanOrEqual(0.01);

      expect(result.board.bottom).toBe(original.bottom);
      expect(result.board.outline).toBe(original.outline);
      expect(result.board.fins).toBe(original.fins);

      expect(result.board.crossSections.map(s => s.position))
        .toEqual(original.crossSections.map(s => s.position));

      expect(getVolume(original) / 1000)
        .toBe(initialVolume);
    });
  }

  it('rejects invalid targets', () => {
    expect(() => fitTargetVolume(original, -10)).toThrow();
    expect(() => fitTargetVolume(original, 1000)).toThrow();
  });
});
