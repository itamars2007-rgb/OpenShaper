// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * WP9 stage 9e (REQ-01): resize with a choice of what happens to the rocker.
 *
 * - 'scale'    (default, unchanged): rocker heights are multiplied by the thickness factor,
 *              exactly as `scaleBoard` always did.
 * - 'keep'     rocker heights stay in cm (nose and tail rocker unchanged); the rocker is
 *              only stretched along the length. Thickness changes in the deck alone.
 * - 'relative' rocker heights scale with the length factor (rocker as a fraction of L).
 *
 * For 'keep' and 'relative' the bottom is scaled by the rocker factor fR, and the deck is
 * fitted so every thickness is multiplied by fT (the 9c fit: knot ends exact, smooth knots
 * stay smooth, handles within ±25 %). The fit leaves the thickest point a hair off, so the
 * factor is corrected (up to 3 times) until the maximum thickness is on target.
 */
import {
  adjustCrossSectionsToThicknessAndWidth,
  getThickness,
  splineFromKnots,
  type BezierBoard,
} from '@openshaper/kernel';
import { fitDeckToFoil } from './deck-foil-fit';
import { scaleBoard } from './edits';

export type ResizeRocker = 'scale' | 'keep' | 'relative';
export const RESIZE_ROCKER_MODES: readonly ResizeRocker[] = ['scale', 'keep', 'relative'];

/** Max-thickness tolerance (cm) for the correction loop. */
const THICKNESS_TOL_CM = 1e-4;

export function resizeBoard(
  b: BezierBoard,
  fL: number,
  fW: number,
  fT: number,
  rocker: ResizeRocker = 'scale',
): BezierBoard {
  if (rocker === 'scale') return scaleBoard(b, fL, fW, fT);
  const fR = rocker === 'keep' ? 1 : fL;
  const base = scaleBoard(b, fL, fW, fR);
  const target = getThickness(b) * fT;
  const build = (f: number): BezierBoard =>
    Math.abs(f - 1) < 1e-12
      ? base
      : adjustCrossSectionsToThicknessAndWidth({
          ...base,
          deck: splineFromKnots(fitDeckToFoil(base, f)),
        });

  let f = fT / fR;
  let next = build(f);
  for (let i = 0; i < 3; i++) {
    const t = getThickness(next);
    if (!(t > 0) || Math.abs(t - target) <= THICKNESS_TOL_CM) break;
    f *= target / t;
    next = build(f);
  }
  // Fins: depth follows the thickness, as in scaleBoard.
  const fins = {
    ...next.fins,
    fins: next.fins.fins.map((fin, i) => ({ ...fin, depth: b.fins.fins[i]!.depth * fT })),
  };
  return { ...next, fins };
}
