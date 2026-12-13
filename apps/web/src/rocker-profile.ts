// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Rocker profile of the open board (Personal Shaper WP9 stage 9b, REQ-05): read only.
 *
 *   - curvature of the bottom (stringer rocker) and the deck along the length, and the
 *     G2 jump at every interior knot: the curvature on each side of it;
 *   - rail rocker: the height of the bottom at the tuck (Board-Geometry-Standard 1.5
 *     §7.3, the same rule V-07c uses) and at the rail apex, at the standard stations
 *     and at every interior cross-section;
 *   - foil: thickness at the same places, to compare before and after an edit.
 *
 * Sections are read from the lofted surface (`loftCrossSection`), the one the mesh and
 * the STL are built from, not from a control-point blend. At a stored section the two
 * agree to well under 0.1 mm.
 *
 * Signs: curvature is positive where the curve bends up toward the deck when read from
 * tail to nose (a rocker curve is positive). Rail heights are relative to the stringer
 * at that station: negative where the rail sits lower than the stringer, as in a
 * concave; positive in a vee.
 */
import {
  curvature,
  getLength,
  getRockerAtPos,
  getThicknessAtPos,
  loftCrossSection,
  xValue,
  type BezierBoard,
  type Coeffs,
  type Spline,
} from '@openshaper/kernel';
import { sectionProfile } from './section-profile';

const IN = 2.54;
/** Segments shorter than this in x (cm) are the deck's vertical end walls: no curvature. */
const WALL_CM = 1e-6;

const r = (v: number, d: number): number => {
  const f = 10 ** d;
  const out = Math.round(v * f) / f;
  return out === 0 ? 0 : out;
};

/** t on a segment whose x runs monotonically from x(0) to x(1), for a given x. */
const tAtX = (c: Coeffs, x: number): number => {
  let lo = 0;
  let hi = 1;
  const rising = xValue(c, 1) >= xValue(c, 0);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (xValue(c, mid) < x === rising) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
};

/** Curvature in 1/m (curvature() is in 1/cm). */
const perM = (c: Coeffs, t: number): number => curvature(c, t) * 100;

export interface CurveCurvature {
  /** x (cm from the tail) of each sample. */
  readonly xCm: readonly number[];
  /** Curvature (1/m) at each x; null where the curve has none (an end wall). */
  readonly kPerM: readonly (number | null)[];
  /** Smallest radius of curvature (m) on the curve and where it is. */
  readonly minRadius: { readonly m: number; readonly xCm: number } | null;
}

export interface G2Jump {
  readonly curve: 'bottom' | 'deck';
  readonly knot: number;
  readonly xCm: number;
  readonly continuous: boolean;
  readonly kBeforePerM: number;
  readonly kAfterPerM: number;
  readonly jumpPerM: number;
}

export interface StationRocker {
  readonly id: string;
  readonly xCm: number;
  readonly stringerRockerCm: number;
  readonly thicknessCm: number;
  /** null where there is no section to read, with the reason. */
  readonly rail:
    | {
        readonly tuckAt: number;
        /** Height of the tuck above the stringer (mm). */
        readonly tuckMm: number;
        /** Rail rocker at the tuck: stringer rocker + tuck height (cm). */
        readonly tuckRockerCm: number;
        readonly apexMm: number;
        readonly apexRockerCm: number;
      }
    | { readonly reason: string };
}

export interface RockerProfile {
  readonly lengthCm: number;
  readonly stepCm: number;
  readonly curvature: { readonly bottom: CurveCurvature; readonly deck: CurveCurvature };
  readonly g2Jumps: readonly G2Jump[];
  readonly stations: readonly StationRocker[];
  readonly sections: readonly StationRocker[];
  readonly notes: readonly string[];
}

/** Segments whose x span is real (not an end wall), with their x range. */
const spans = (s: Spline) =>
  s.coeffs
    .map((c, i) => {
      const a = xValue(c, 0);
      const b = xValue(c, 1);
      return { c, i, lo: Math.min(a, b), hi: Math.max(a, b) };
    })
    .filter((g) => g.hi - g.lo > WALL_CM);

function curveCurvature(s: Spline, length: number, stepCm: number): CurveCurvature {
  const segs = spans(s);
  const xCm: number[] = [];
  const kPerM: (number | null)[] = [];
  const n = Math.max(1, Math.round(length / stepCm));
  for (let i = 0; i <= n; i++) {
    const x = Math.min(length, i * stepCm);
    const seg = segs.find((g) => x >= g.lo && x <= g.hi);
    xCm.push(r(x, 2));
    if (!seg) {
      kPerM.push(null);
      continue;
    }
    const k = perM(seg.c, tAtX(seg.c, x));
    kPerM.push(Number.isFinite(k) ? r(k, 4) : null);
  }
  // Smallest radius from a dense scan of every real segment, not only the samples.
  let min: { m: number; xCm: number } | null = null;
  for (const g of segs) {
    for (let j = 0; j <= 400; j++) {
      const t = j / 400;
      const k = Math.abs(perM(g.c, t));
      if (!Number.isFinite(k) || k < 1e-9) continue;
      const m = 1 / k;
      if (!min || m < min.m) min = { m, xCm: xValue(g.c, t) };
    }
  }
  return { xCm, kPerM, minRadius: min ? { m: r(min.m, 3), xCm: r(min.xCm, 2) } : null };
}

function g2Jumps(curve: 'bottom' | 'deck', s: Spline): G2Jump[] {
  const out: G2Jump[] = [];
  for (let i = 1; i < s.knots.length - 1; i++) {
    const before = s.coeffs[i - 1]!;
    const after = s.coeffs[i]!;
    const kb = perM(before, 1);
    const ka = perM(after, 0);
    // A knot next to an end wall has no curvature on that side.
    if (!Number.isFinite(kb) || !Number.isFinite(ka)) continue;
    if (Math.abs(xValue(before, 1) - xValue(before, 0)) <= WALL_CM) continue;
    if (Math.abs(xValue(after, 1) - xValue(after, 0)) <= WALL_CM) continue;
    out.push({
      curve,
      knot: i,
      xCm: r(s.knots[i]!.end.x, 3),
      continuous: s.knots[i]!.continuous,
      kBeforePerM: r(kb, 4),
      kAfterPerM: r(ka, 4),
      jumpPerM: r(ka - kb, 4),
    });
  }
  return out;
}

function stationRocker(b: BezierBoard, id: string, x: number): StationRocker {
  const stringer = getRockerAtPos(b, x);
  const base = {
    id,
    xCm: r(x, 3),
    stringerRockerCm: r(stringer, 4),
    thicknessCm: r(getThicknessAtPos(b, x), 4),
  };
  const cs = loftCrossSection(b, x);
  if (!cs) return { ...base, rail: { reason: 'no section here (outside the stations)' } };
  const p = sectionProfile(cs.spline.knots);
  if (!p.ok) return { ...base, rail: { reason: p.reason } };
  return {
    ...base,
    rail: {
      tuckAt: p.tuckAt,
      tuckMm: p.tuckMm,
      tuckRockerCm: r(stringer + p.tuckMm / 10, 4),
      apexMm: p.apexMm,
      apexRockerCm: r(stringer + p.apexMm / 10, 4),
    },
  };
}

/** The standard's length stations (§3), tips excluded: a tip has no section to read. */
const STATIONS: readonly [string, number][] = [
  ['T6', 6],
  ['T12', 12],
  ['T24', 24],
  ['N24', -24],
  ['N12', -12],
  ['N6', -6],
];

export function rockerProfile(b: BezierBoard, opts: { stepCm?: number } = {}): RockerProfile {
  const length = getLength(b);
  const stepCm = Math.min(20, Math.max(0.5, opts.stepCm ?? 1));
  const stations: StationRocker[] = [];
  for (const [id, inches] of STATIONS) {
    const x = inches > 0 ? inches * IN : length + inches * IN;
    if (x > 0 && x < length) stations.push(stationRocker(b, id, x));
    if (id === 'T24') stations.push(stationRocker(b, 'C', length / 2));
  }
  const interior = b.crossSections.slice(1, -1);
  return {
    lengthCm: r(length, 4),
    stepCm,
    curvature: {
      bottom: curveCurvature(b.bottom, length, stepCm),
      deck: curveCurvature(b.deck, length, stepCm),
    },
    g2Jumps: [...g2Jumps('bottom', b.bottom), ...g2Jumps('deck', b.deck)],
    stations,
    sections: interior.map((c, i) => stationRocker(b, `S${i + 1}`, c.position)),
    notes: [
      'Curvature in 1/m, + where the curve bends up toward the deck from tail to nose.',
      'Rail heights are from the stringer at the same x: negative = rail lower (concave), positive = higher (vee).',
      'Tuck = first point past half the half-width rising 1 in 10 (Standard 1.5 §7.3), as in V-07c.',
      'Sections are read from the lofted surface the mesh and STL use; in a swallow notch the board is clipped, the profile is not.',
    ],
  };
}
