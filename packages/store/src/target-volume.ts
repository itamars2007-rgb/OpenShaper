import {
  getLength,
  getVolume,
  getThicknessAtPos,
  splineFromKnots,
  adjustCrossSectionsToThicknessAndWidth,
  type BezierBoard,
} from '@openshaper/kernel';
import { fitDeckToFoil } from './deck-foil-fit';

export function fitTargetVolume(original: BezierBoard, targetLiters: number) {
  if (!Number.isFinite(targetLiters) || targetLiters <= 0) throw new Error('Invalid target volume');

  const before = getVolume(original) / 1000;
  const length = getLength(original);
  const tolerance = 0.01;

  if (!Number.isFinite(before) || before <= 0) throw new Error('Invalid original volume');

  if (Math.abs(before - targetLiters) <= tolerance)
    return { board: original, before, after: before, factor: 1 };

  function candidate(factor: number): BezierBoard {
    // Knot ends go to rocker + f·(y − rocker); handles are fitted so the foil keeps
    // its shape and smooth knots stay smooth (WP9 9c, deck-foil-fit.ts). Locks are kept:
    // a locked handle keeps its direction.
    const knots = fitDeckToFoil(original, factor);

    const next = adjustCrossSectionsToThicknessAndWidth({
      ...original,
      deck: splineFromKnots(knots),
    });

    for (let i = 1; i < 1000; i++) {
      const x = (length * i) / 1000;
      const thickness = getThicknessAtPos(next, x);

      if (!Number.isFinite(thickness) || thickness <= 0)
        throw new Error('Invalid thickness profile');
    }

    return next;
  }

  let low = 0.65;
  let high = 1.45;

  const minVolume = getVolume(candidate(low)) / 1000;
  const maxVolume = getVolume(candidate(high)) / 1000;

  if (targetLiters < minVolume || targetLiters > maxVolume)
    throw new Error(
      'Target outside supported range: ' +
        minVolume.toFixed(2) +
        ' - ' +
        maxVolume.toFixed(2) +
        ' L',
    );

  for (let i = 0; i < 24; i++) {
    const factor = (low + high) / 2;
    const next = candidate(factor);
    const after = getVolume(next) / 1000;

    if (!Number.isFinite(after)) throw new Error('Invalid calculated volume');

    if (Math.abs(after - targetLiters) <= tolerance) return { board: next, before, after, factor };

    if (after < targetLiters) low = factor;
    else high = factor;
  }

  throw new Error('Target volume did not converge');
}
