// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Bottom profile of one cross-section, as defined in Board-Geometry-Standard §7.3
 * (definitions approved 2026-12-13, Personal Shaper Projects/11 §2).
 *
 * Coordinates are the section's own (cm): x out from the stringer, y up toward the
 * deck. Every height is reported in mm relative to the bottom at the stringer, so a
 * concave is negative and a vee positive.
 *
 *   - half width `w` = the section's maximum x (the apex);
 *   - bottom branch = from the first knot (stringer) out to the apex;
 *   - tuck = the first point of the branch beyond 0.5·w that rises toward the deck at
 *     a slope of 1 in 10 (dy/dx ≥ 0.1): the rail starts there. No such point → the apex;
 *   - depthMm = the extreme of the branch between stringer and tuck: the lowest point
 *     when the branch ends lower than it starts, else the highest;
 *   - chordDevMm = the largest height of the profile above the straight line from the
 *     stringer to 0.9·w (the depth of a double concave; 0 when nothing is above it).
 */
import type { Knot } from '@openshaper/kernel';
import { coeffsOf, curveFromKnots, xDeriv, xValue, yDeriv, yValue } from '@openshaper/kernel';

export type BottomType = 'Flat' | 'Single' | 'Double' | 'Vee' | 'Rolled';

export interface SectionProfile {
  /** Half width w (cm). */
  readonly halfWidthCm: number;
  /** y (mm) at 0, 0.1, … 0.9 of w. */
  readonly profileMm: readonly number[];
  /** Signed extreme height between stringer and tuck (mm). */
  readonly depthMm: number;
  /** Where that extreme is, as a fraction of w. */
  readonly lowestAt: number;
  /** Where the tuck is, as a fraction of w. */
  readonly tuckAt: number;
  /** Height of the tuck above the stringer (mm; negative = below it, as in a concave). */
  readonly tuckMm: number;
  /** Height of the widest point (the rail apex) above the stringer (mm). */
  readonly apexMm: number;
  readonly monotonic: boolean;
  readonly chordDevMm: number;
  readonly type: BottomType;
}

export type SectionProfileResult =
  | ({ readonly ok: true } & SectionProfile)
  | { readonly ok: false; readonly reason: string };

/** Heights inside ±FLAT_MM read as flat; an estimated threshold ([estimate], Projects/11 §2). */
export const FLAT_MM = 0.5;
/** A double concave rises at least this far above its chord. */
export const DOUBLE_MM = 0.5;
/** Steps smaller than this do not break monotonicity. */
export const MONOTONIC_TOLERANCE_MM = 0.05;

/**
 * The tuck: the first point beyond TUCK_FROM·w where the bottom rises toward the deck
 * at TUCK_SLOPE (1 in 10, about 6°). A 45° rule was tried first and failed: on a hard
 * rail the bottom has already climbed above the stringer by then (Projects/11, 2026-12-13).
 */
export const TUCK_SLOPE = 0.1;
export const TUCK_FROM = 0.5;
const SAMPLES_PER_SEGMENT = 2000;
const STATIONS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

interface Sample {
  readonly x: number;
  readonly y: number;
  readonly slope: number; // signed dy/dx (+ = toward the deck), Infinity where x does not move
}

const round = (v: number, d: number): number => {
  const f = 10 ** d;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r; // no -0
};

export function sectionProfile(knots: readonly Knot[]): SectionProfileResult {
  if (knots.length < 2) return { ok: false, reason: 'fewer than 2 knots' };

  // Dense samples along the whole section, in order.
  const samples: Sample[] = [];
  for (let i = 0; i + 1 < knots.length; i++) {
    const k = coeffsOf(curveFromKnots(knots[i]!, knots[i + 1]!));
    for (let s = i === 0 ? 0 : 1; s <= SAMPLES_PER_SEGMENT; s++) {
      const t = s / SAMPLES_PER_SEGMENT;
      const dx = xDeriv(k, t);
      const dy = yDeriv(k, t);
      samples.push({
        x: xValue(k, t),
        y: yValue(k, t),
        slope: Math.abs(dx) < 1e-12 ? Infinity : dy / dx,
      });
    }
  }

  let apex = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i]!.x > samples[apex]!.x) apex = i;
  const x0 = samples[0]!.x;
  const y0 = samples[0]!.y;
  const w = samples[apex]!.x - x0;
  if (!(w > 1e-6)) return { ok: false, reason: 'section has no width' };

  // The bottom branch must move outward: a branch that turns back is not a function of x.
  for (let i = 1; i <= apex; i++) {
    if (samples[i]!.x < samples[i - 1]!.x - 1e-9)
      return { ok: false, reason: 'bottom branch turns back on itself; not measured' };
  }

  let tuck = apex;
  for (let i = 1; i <= apex; i++) {
    if (samples[i]!.x - x0 >= TUCK_FROM * w && samples[i]!.slope >= TUCK_SLOPE) {
      tuck = i;
      break;
    }
  }

  // y at a given x on the branch, by linear interpolation between dense samples.
  const yAt = (x: number): number => {
    let lo = 0;
    let hi = apex;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid]!.x < x) lo = mid;
      else hi = mid;
    }
    const a = samples[lo]!;
    const b = samples[hi]!;
    const f = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
    return a.y + f * (b.y - a.y);
  };

  const profileMm = STATIONS.map((f) => round((yAt(x0 + f * w) - y0) * 10, 2));

  // Extreme between stringer and tuck: the low one if the branch ends lower.
  const endsLower = samples[tuck]!.y < y0;
  let ext = 0;
  for (let i = 1; i <= tuck; i++) {
    const better = endsLower ? samples[i]!.y < samples[ext]!.y : samples[i]!.y > samples[ext]!.y;
    if (better) ext = i;
  }
  const depthMm = round((samples[ext]!.y - y0) * 10, 2);

  let up = true;
  let down = true;
  for (let i = 1; i < profileMm.length; i++) {
    const d = profileMm[i]! - profileMm[i - 1]!;
    if (d > MONOTONIC_TOLERANCE_MM) down = false;
    if (d < -MONOTONIC_TOLERANCE_MM) up = false;
  }
  const monotonic = up || down;

  const end = profileMm[profileMm.length - 1]!;
  let chordDev = 0;
  for (let i = 0; i < profileMm.length; i++) {
    const chord = (end * STATIONS[i]!) / 0.9;
    chordDev = Math.max(chordDev, profileMm[i]! - chord);
  }
  const chordDevMm = round(chordDev, 2);

  let type: BottomType;
  if (profileMm.every((v) => Math.abs(v) <= FLAT_MM) && Math.abs(depthMm) <= FLAT_MM) type = 'Flat';
  else if (!monotonic) type = chordDevMm >= DOUBLE_MM ? 'Double' : 'Rolled';
  else type = down ? 'Single' : 'Vee';

  return {
    ok: true,
    halfWidthCm: round(w, 4),
    profileMm,
    depthMm,
    lowestAt: round((samples[ext]!.x - x0) / w, 3),
    tuckAt: round((samples[tuck]!.x - x0) / w, 3),
    tuckMm: round((samples[tuck]!.y - y0) * 10, 2),
    apexMm: round((samples[apex]!.y - y0) * 10, 2),
    monotonic,
    chordDevMm,
    type,
  };
}
