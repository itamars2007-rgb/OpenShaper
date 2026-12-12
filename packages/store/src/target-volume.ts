import {
  getLength,
  getVolume,
  getThicknessAtPos,
  getRockerAtPos,
  splineFromKnots,
  adjustCrossSectionsToThicknessAndWidth,
  type BezierBoard,
  type Vec2,
} from '@openshaper/kernel';

export function fitTargetVolume(original: BezierBoard, targetLiters: number) {
  if (!Number.isFinite(targetLiters) || targetLiters <= 0) throw new Error('Invalid target volume');

  const before = getVolume(original) / 1000;
  const length = getLength(original);
  const tolerance = 0.01;

  if (!Number.isFinite(before) || before <= 0) throw new Error('Invalid original volume');

  if (Math.abs(before - targetLiters) <= tolerance)
    return { board: original, before, after: before, factor: 1 };

  function candidate(factor: number): BezierBoard {
    const transform = (p: Vec2): Vec2 => {
      const rocker = getRockerAtPos(original, Math.max(0, Math.min(length, p.x)));

      return {
        x: p.x,
        y: rocker + (p.y - rocker) * factor,
      };
    };

    const knots = original.deck.knots.map((k) => {
      const { lock: _lock, ...rest } = k; // deck locks are dropped (known finding, Validation/11)
      return {
        ...rest,
        end: transform(k.end),
        tangentToPrev: transform(k.tangentToPrev),
        tangentToNext: transform(k.tangentToNext),
      };
    });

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
