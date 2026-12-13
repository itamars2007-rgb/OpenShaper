// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Clean-up of a freshly inserted cross-section (finding 4.3, Validation/10 §5 and 11 §5;
 * Personal Shaper WP8, Projects/12 §2).
 *
 * An inserted station blends its two neighbours knot by knot, and the blend can leave a
 * knot flagged smooth that is not:
 *   1. the flag comes from one neighbour only, so a corner on the other side becomes a
 *      "smooth" corner (seen on board-01 at x=45);
 *   2. the two handles are blended separately, so when the neighbours' handle-length
 *      ratios differ they are no longer collinear (2.16° on the shortboard at x=50).
 *
 * On the golden boards both known cases (shortboard x=50, longboard x=30) are the first:
 * the neighbour has a real corner there, so the blend is a partial corner.
 *
 * The kernel's interpolation is left alone: volume and display use it everywhere. Only a
 * knot of the inserted section that is flagged smooth but bent past ALIGN_FROM_DEG (the
 * V-03a tolerance) is touched, and the end knots never are:
 *   - a corner in either neighbour (same knot count): flagged a corner, shape unchanged;
 *   - bent by more than CORNER_DEG: a real corner, flagged as one, shape unchanged;
 *   - otherwise aligned to the mean direction, keeping both handle lengths;
 *   - a locked knot is never reshaped.
 * Every other section comes back as the very same object.
 */
import type { BezierBoard, CrossSection, Knot, Vec2 } from '@openshaper/kernel';
import { crossSection, splineFromKnots } from '@openshaper/kernel';

export const ALIGN_FROM_DEG = 0.1;
export const CORNER_DEG = 10;

export interface InsertFix {
  readonly knot: number;
  readonly action: 'flag-from-neighbours' | 'aligned' | 'corner';
  readonly angleDeg?: number;
}

const DEG = 180 / Math.PI;

/** Angle between the two handles of a knot, 0 when they are collinear and opposite. */
export function handleAngleDeg(k: Knot): number | null {
  const ax = k.tangentToPrev.x - k.end.x;
  const ay = k.tangentToPrev.y - k.end.y;
  const bx = k.tangentToNext.x - k.end.x;
  const by = k.tangentToNext.y - k.end.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return null;
  const cos = (-ax * bx - ay * by) / (la * lb);
  return Math.acos(Math.max(-1, Math.min(1, cos))) * DEG;
}

function aligned(k: Knot): Knot {
  const end = k.end;
  const p: Vec2 = { x: k.tangentToPrev.x - end.x, y: k.tangentToPrev.y - end.y };
  const n: Vec2 = { x: k.tangentToNext.x - end.x, y: k.tangentToNext.y - end.y };
  const lp = Math.hypot(p.x, p.y);
  const ln = Math.hypot(n.x, n.y);
  // Mean outgoing direction: the next handle's direction and the reversed prev's.
  const dx = n.x / ln - p.x / lp;
  const dy = n.y / ln - p.y / lp;
  const ld = Math.hypot(dx, dy);
  const ux = dx / ld;
  const uy = dy / ld;
  return {
    ...k,
    tangentToPrev: { x: end.x - ux * lp, y: end.y - uy * lp },
    tangentToNext: { x: end.x + ux * ln, y: end.y + uy * ln },
  };
}

export function fixInsertedSection(
  b: BezierBoard,
  cs: CrossSection,
): { section: CrossSection; fixes: InsertFix[] } {
  const knots = cs.spline.knots;
  const before = [...b.crossSections].filter((s) => s.position < cs.position).pop();
  const after = b.crossSections.find((s) => s.position > cs.position);
  const sameTopology =
    before &&
    after &&
    before.spline.knots.length === knots.length &&
    after.spline.knots.length === knots.length;

  const fixes: InsertFix[] = [];
  const out = knots.map((k, i) => {
    const next = k;
    if (!next.continuous || i === 0 || i === knots.length - 1) return next;
    const angle = handleAngleDeg(next);
    if (angle === null || angle <= ALIGN_FROM_DEG) return next;
    const neighbourCorner =
      sameTopology && !(before.spline.knots[i]!.continuous && after.spline.knots[i]!.continuous);
    if (neighbourCorner) {
      fixes.push({ knot: i, action: 'flag-from-neighbours', angleDeg: angle });
      return { ...next, continuous: false };
    }
    if (next.lock) return next;
    if (angle > CORNER_DEG) {
      fixes.push({ knot: i, action: 'corner', angleDeg: angle });
      return { ...next, continuous: false };
    }
    fixes.push({ knot: i, action: 'aligned', angleDeg: angle });
    return aligned(next);
  });

  if (!fixes.length) return { section: cs, fixes };
  return { section: crossSection(cs.position, splineFromKnots(out)), fixes };
}
