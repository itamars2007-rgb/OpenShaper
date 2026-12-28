/**
 * Rocker helpers for the shape controls (shape.ts): measuring the rocker and
 * building the bottom knots that give a requested nose and tail rocker.
 */
import { splineFromKnots, type BezierBoard, type Knot, type Vec2 } from '@openshaper/kernel';
import { computeBoardMetrics } from '@ps-web/board-metrics';

/** Nose and tail rocker (cm above the lowest point). */
export type Tweaks = { noseRockerCm: number; tailRockerCm: number };

/** Rocker heights are reached within this (cm). */
export const ROCKER_TOLERANCE_CM = 0.02;
const MAX_ROUNDS = 6;

export interface Rocker {
  noseCm: number;
  tailCm: number;
  lowX: number;
  lowY: number;
}

export function rockerOf(board: BezierBoard): Rocker {
  const r = computeBoardMetrics(board).stringerRocker;
  return {
    noseCm: r.aboveLowest.noseTipCm,
    tailCm: r.aboveLowest.tailTipCm,
    lowX: r.lowestPoint.xFromTailCm,
    lowY: r.lowestPoint.heightCm,
  };
}

/**
 * Every bottom point's height above the lowest point is multiplied: by fNose on
 * the nose side of the lowest point, by fTail on the tail side. Lengths and the
 * x of every point are kept, so the outline and the stations do not move.
 */
function scaleBottom(knots: readonly Knot[], r: Rocker, fNose: number, fTail: number): Knot[] {
  const p = (v: Vec2): Vec2 => ({
    x: v.x,
    y: r.lowY + (v.y - r.lowY) * (v.x >= r.lowX ? fNose : fTail),
  });
  return knots.map((k) => ({
    ...k,
    end: p(k.end),
    tangentToPrev: p(k.tangentToPrev),
    tangentToNext: p(k.tangentToNext),
  }));
}

/** The bottom knots that give the requested rocker (a few rounds of correction). */
export function rockerBottom(board: BezierBoard, target: Tweaks): Knot[] {
  let knots = [...board.bottom.knots];
  for (let i = 0; i < MAX_ROUNDS; i++) {
    const r = rockerOf({ ...board, bottom: splineFromKnots(knots) });
    const dn = target.noseRockerCm - r.noseCm;
    const dt = target.tailRockerCm - r.tailCm;
    if (Math.abs(dn) < ROCKER_TOLERANCE_CM / 2 && Math.abs(dt) < ROCKER_TOLERANCE_CM / 2) break;
    knots = scaleBottom(knots, r, target.noseRockerCm / r.noseCm, target.tailRockerCm / r.tailCm);
  }
  return knots;
}

export class TweakRefused extends Error {}
