// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Scale the deck for set_target_volume so the foil keeps its shape (Personal Shaper WP9
 * stage 9c: REQ-02, finding 4.10).
 *
 * The ideal new deck is rocker + f·(deck − rocker): every thickness times f. It is not a
 * Bezier on the same knots, so it has to be approximated. The old code moved every
 * control point by the rocker under that point. Two faults followed:
 *   - the two handles of a knot sit over different rocker heights, so they moved by
 *     different amounts and a smooth knot bent (4.10: up to 0.42 deg on the templates);
 *   - between the knots the thickness ratio drifted from f by up to 0.09 (REQ-02 asks
 *     for 0.005; measured in Validation/07-tests, test B).
 *
 * Here the knot ends still go exactly to rocker + f·(y − rocker). The handles are then
 * fitted to the ideal curve by least squares on the relative thickness error:
 *   - a smooth knot has ONE slope for both handles, so G1 holds by construction;
 *   - each handle's length may change by at most HANDLE_STRETCH (±25 %), so the curve
 *     keeps its character (a free fit shrank one board-01 handle from 15 cm to 0.5 cm);
 *   - a locked handle keeps its direction and length;
 *   - a vertical handle (an end wall) or a collapsed one moves as before.
 * No knot is added, moved along x or removed.
 */
import {
  getDeckAtPos,
  getLength,
  getRockerAtPos,
  coeffsOf,
  curveFromKnots,
  xValue,
  yValue,
  type BezierBoard,
  type Knot,
  type Vec2,
} from '@openshaper/kernel';

/** A handle may become this much shorter or longer (fraction of its length). */
export const HANDLE_STRETCH = 0.25;
/** Thickness under which the relative error is measured against this floor (cm). */
const THICKNESS_FLOOR_CM = 0.3;
/** A handle whose x moves less than this is vertical or collapsed: not fitted. */
const VERTICAL_CM = 1e-6;
const SAMPLES_PER_SEGMENT = 32;
const TABLE_STEPS = 2000;
const ITERATIONS = 25;

interface Side {
  readonly knot: number;
  readonly side: 'prev' | 'next';
  /** Original handle x offset from its knot (signed, cm). */
  readonly dx0: number;
  /** Index of this side's slope parameter, or -1 when the slope is fixed. */
  readonly slope: number;
  /** Fixed slope when `slope` is -1. */
  readonly fixedSlope: number;
}

const handleOf = (k: Knot, side: 'prev' | 'next'): Vec2 =>
  side === 'prev' ? k.tangentToPrev : k.tangentToNext;

/**
 * A rule that says where a deck point at (x, y) belongs, given the original board.
 * The ideal new deck is this rule applied to every point of the original deck.
 */
export type DeckMap = (x: number, y: number) => number;

/**
 * New deck knots for thickness factor `f`. Same knot count, same knot x, same flags and
 * locks; see the file comment for what moves.
 */
export function fitDeckToFoil(b: BezierBoard, f: number): Knot[] {
  const length = getLength(b);
  const rocker = (x: number) => getRockerAtPos(b, Math.max(0, Math.min(length, x)));
  return fitDeckToMap(b, (x, y) => {
    const r = rocker(x);
    return r + (y - r) * f;
  });
}

/**
 * New deck knots whose curve follows `map` applied to the original deck: the knot ends
 * exactly, the handles by the fit described above (WP9 9c; 9d uses it for a new rocker
 * under the same foil). The error is weighed against the ORIGINAL thickness.
 */
export function fitDeckToMap(b: BezierBoard, map: DeckMap): Knot[] {
  const length = getLength(b);
  const clampX = (x: number) => Math.max(0, Math.min(length, x));
  const knots = b.deck.knots;

  // The ideal curve, from tables of the original rocker and deck.
  const thickTab: number[] = [];
  const targetTab: number[] = [];
  for (let i = 0; i <= TABLE_STEPS; i++) {
    const x = (length * i) / TABLE_STEPS;
    const d = getDeckAtPos(b, x);
    thickTab.push(d - getRockerAtPos(b, x));
    targetTab.push(map(x, d));
  }
  const lookup = (tab: readonly number[], x: number): number => {
    const u = (clampX(x) / length) * TABLE_STEPS;
    const i = Math.min(TABLE_STEPS - 1, Math.floor(u));
    return tab[i]! + (u - i) * (tab[i + 1]! - tab[i]!);
  };

  // Points that are not fitted move as the old code moved them.
  const scalePoint = (p: Vec2): Vec2 => ({ x: p.x, y: map(clampX(p.x), p.y) });
  const ends = knots.map((k) => scalePoint(k.end));

  // Parameters: one length per fitted side, one slope per slope group.
  const sides: Side[] = [];
  let slopes = 0;
  const initSlope: number[] = [];
  knots.forEach((k, i) => {
    const fitted = (side: 'prev' | 'next') => {
      if (side === 'prev' ? i === 0 : i === knots.length - 1) return false;
      if (side === 'prev' ? k.lock?.prev : k.lock?.next) return false;
      return Math.abs(handleOf(k, side).x - k.end.x) > VERTICAL_CM;
    };
    const slopeAfterScale = (side: 'prev' | 'next') => {
      const h = scalePoint(handleOf(k, side));
      return (h.y - ends[i]!.y) / (h.x - ends[i]!.x);
    };
    const lockedSlope = (side: 'prev' | 'next'): number | null => {
      const h = handleOf(k, side);
      const dx = h.x - k.end.x;
      const locked = side === 'prev' ? k.lock?.prev : k.lock?.next;
      return locked && Math.abs(dx) > VERTICAL_CM ? (h.y - k.end.y) / dx : null;
    };
    const fp = fitted('prev');
    const fn = fitted('next');
    if (k.continuous && fp && fn) {
      const id = slopes++;
      initSlope.push((slopeAfterScale('prev') + slopeAfterScale('next')) / 2);
      for (const side of ['prev', 'next'] as const)
        sides.push({ knot: i, side, dx0: handleOf(k, side).x - k.end.x, slope: id, fixedSlope: 0 });
      return;
    }
    for (const side of ['prev', 'next'] as const) {
      if (!(side === 'prev' ? fp : fn)) continue;
      const other = side === 'prev' ? 'next' : 'prev';
      // Smooth next to a locked handle: follow the lock's direction, only the length is free.
      const tied = k.continuous ? lockedSlope(other) : null;
      if (tied !== null) {
        sides.push({
          knot: i,
          side,
          dx0: handleOf(k, side).x - k.end.x,
          slope: -1,
          fixedSlope: tied,
        });
      } else {
        const id = slopes++;
        initSlope.push(slopeAfterScale(side));
        sides.push({ knot: i, side, dx0: handleOf(k, side).x - k.end.x, slope: id, fixedSlope: 0 });
      }
    }
  });

  const build = (theta: readonly number[]): Knot[] =>
    knots.map((k, i) => {
      const e = ends[i]!;
      const move = (side: 'prev' | 'next'): Vec2 => {
        const j = sides.findIndex((s) => s.knot === i && s.side === side);
        const h = handleOf(k, side);
        if (j < 0) {
          const locked = side === 'prev' ? k.lock?.prev : k.lock?.next;
          // A locked handle keeps its vector; a vertical or collapsed one scales as before.
          return locked ? { x: e.x + (h.x - k.end.x), y: e.y + (h.y - k.end.y) } : scalePoint(h);
        }
        const s = sides[j]!;
        const dx = theta[j]!;
        const slope = s.slope >= 0 ? theta[sides.length + s.slope]! : s.fixedSlope;
        return { x: e.x + dx, y: e.y + slope * dx };
      };
      return { ...k, end: e, tangentToPrev: move('prev'), tangentToNext: move('next') };
    });

  const residuals = (theta: readonly number[]): number[] => {
    const ks = build(theta);
    const out: number[] = [];
    for (let i = 0; i + 1 < ks.length; i++) {
      if (Math.abs(ks[i + 1]!.end.x - ks[i]!.end.x) <= VERTICAL_CM) continue; // end wall
      const c = coeffsOf(curveFromKnots(ks[i]!, ks[i + 1]!));
      for (let j = 1; j < SAMPLES_PER_SEGMENT; j++) {
        const t = j / SAMPLES_PER_SEGMENT;
        const x = xValue(c, t);
        out.push(
          (yValue(c, t) - lookup(targetTab, x)) / Math.max(THICKNESS_FLOOR_CM, lookup(thickTab, x)),
        );
      }
    }
    return out;
  };
  const cost = (theta: readonly number[]) => residuals(theta).reduce((s, v) => s + v * v, 0);
  const clampLengths = (theta: number[]): number[] =>
    theta.map((v, j) => {
      if (j >= sides.length) return v;
      const d0 = sides[j]!.dx0;
      const lo = Math.min(d0 * (1 - HANDLE_STRETCH), d0 * (1 + HANDLE_STRETCH));
      const hi = Math.max(d0 * (1 - HANDLE_STRETCH), d0 * (1 + HANDLE_STRETCH));
      return Math.max(lo, Math.min(hi, v));
    });

  let theta = [...sides.map((s) => s.dx0), ...initSlope];
  if (theta.length === 0) return build(theta);
  let c0 = cost(theta);

  // Damped Gauss-Newton with a finite-difference Jacobian (a handful of parameters).
  let lambda = 1e-6;
  for (let it = 0; it < ITERATIONS; it++) {
    const r0 = residuals(theta);
    const n = theta.length;
    const J = theta.map((v, j) => {
      const h = 1e-6 * Math.max(1, Math.abs(v));
      const th = [...theta];
      th[j] = v + h;
      return residuals(th).map((rv, k) => (rv - r0[k]!) / h);
    });
    const g = J.map((col) => col.reduce((s, v, k) => s + v * r0[k]!, 0));
    const JtJ = J.map((a) => J.map((c) => a.reduce((s, v, k) => s + v * c[k]!, 0)));
    let improved = false;
    for (let tries = 0; tries < 12 && !improved; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => v + (i === j ? lambda * (1 + v) : 0)));
      const step = solve(
        A,
        g.map((v) => -v),
      );
      if (!step) break;
      const next = clampLengths(theta.map((v, i) => v + step[i]!));
      const c1 = cost(next);
      if (Number.isFinite(c1) && c1 < c0) {
        improved = true;
        const gain = (c0 - c1) / Math.max(c0, 1e-30);
        theta = next;
        c0 = c1;
        lambda = Math.max(1e-9, lambda / 10);
        if (gain < 1e-9) it = ITERATIONS;
      } else lambda *= 10;
    }
    if (!improved || n === 0) break;
  }
  return build(theta);
}

/** Gaussian elimination with partial pivoting; null if singular. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-300) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r]![c]! / M[c]![c]!;
      for (let j = c; j <= n; j++) M[r]![j] = M[r]![j]! - k * M[c]![j]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}
