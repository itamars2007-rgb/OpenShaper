// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `validate_board`: a read-only geometry report against Board-Geometry-Standard §11.
 *
 * Three things are kept apart (Personal Shaper, Projects/02 §9.4):
 *   - geometry validity (`geometryStatus`) — the checks below;
 *   - design quality — reported as W/I findings, never as failures;
 *   - manufacturing readiness — always NOT_RUN here: a PASS is not "ready for CNC".
 *
 * A check that did not run is NOT_RUN and never counts as passing. When a critical
 * check (type E) did not run, a PASS carries that as a qualification.
 *
 * Meshes (thresholds approved 2026-12-12, Validation/08 §5):
 *   - topology and volume (M-01..M-05, S-07) on the STL the app actually exports;
 *   - self-intersection (M-06) on the 120×48 display mesh, within a time budget.
 */
import { exportStl } from '@openshaper/export';
import { readBoardJson, writeBoardJson } from '@openshaper/io';
import { sectionProfile } from './section-profile';
import type { BottomType } from './section-profile';
import {
  checkMesh,
  csCenterThickness,
  csWidth,
  curvatureCombRuns,
  curvatureInflections,
  findSelfIntersections,
  getLength,
  getMaxThickness,
  getMaxWidth,
  getMaxWidthPos,
  getThickness,
  getThicknessAtPos,
  getVolume,
  hasTailCutout,
  resolveFins,
  tessellateBoard,
  trianglesFromMesh,
  widthBoundsAt,
  yValue,
  type BezierBoard,
  type Knot,
  type MeshCheckReport,
  type RefPoints,
  type Spline,
  type TriangleList,
} from '@openshaper/kernel';
import { stringerLowestPoint } from './board-metrics';
import { lockConflicts } from './curve-edit';

export const STANDARD = 'Board-Geometry-Standard 1.5 §11';

/** Approved thresholds (Validation/08 §5) and standard tolerances (§11). */
export const VALIDATE_LIMITS = Object.freeze({
  weldCm: 0.001,
  degenerateAreaCm2: 1e-8,
  meshVolumeWarnRel: 0.01,
  selfIntersectionBudgetMs: 1500,
  g1MaxDeg: 0.1,
  sectionToleranceCm: 0.01,
  sectionGapWarnCm: 0.5,
  inflectionFlat: 1e-3,
  inflectionWarnRange: [0.05, 0.95] as const,
  roundTripCm: 1e-6,
  stringerZeroCm: 0.005,
  outlineYMinCm: -0.001,
  targetDimensionCm: 0.05,
  targetVolumeRel: 0.01,
  stlFaceSizeCm: 0.5,
  displayMesh: Object.freeze({ lengthSteps: 120, ringSteps: 48 }),
  splineKnots: [2, 100] as const,
  junctionCm: 0.001,
  /** V-07b: concave depth change per 10 cm of length (mm). */
  concaveRateMmPer10Cm: 2,
  /** V-07c: a target section matches the nearest section within this distance (cm). */
  sectionMatchCm: 2,
  /** V-07c: default depth tolerance against a target (mm). */
  sectionDepthToleranceMm: 0.5,
});

export type CheckType = 'E' | 'W' | 'I';
export type CheckStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_RUN' | 'INFO';

export interface ValidationCheck {
  readonly code: string;
  readonly title: string;
  readonly type: CheckType;
  readonly status: CheckStatus;
  readonly value?: unknown;
  readonly tolerance?: string;
  readonly method: string;
  readonly details?: unknown;
  /** The board has nothing to check here (no swallow tail, no fins): never a qualification. */
  readonly notApplicable?: true;
}

export interface ValidateTargets {
  readonly lengthCm?: number;
  readonly maxWidthCm?: number;
  readonly centerThicknessCm?: number;
  readonly volumeL?: number;
  /** Absolute volume tolerance in litres; default ±1% (±0.01 L after set_target_volume). */
  readonly volumeToleranceL?: number;
  /**
   * Bottom shape per section, from the spec (V-07c). Depth is compared with chordDevMm
   * for a double concave and with |depthMm| otherwise.
   */
  readonly sections?: readonly SectionTarget[];
}

export interface SectionTarget {
  /** Position of the section from the tail (cm); matched within ±2 cm. */
  readonly x: number;
  readonly type: BottomType;
  readonly depthMm?: number;
  /** Default ±0.5 mm. */
  readonly toleranceMm?: number;
}

export interface ValidateOptions {
  readonly targets?: ValidateTargets;
  readonly selfIntersectionBudgetMs?: number;
}

export interface ValidationReport {
  readonly standard: string;
  readonly geometryStatus: 'PASS' | 'WARNING' | 'FAIL';
  /** Critical (E) checks that did not run: a PASS is qualified by these. */
  readonly qualifications: readonly string[];
  readonly manufacturing: { readonly status: 'NOT_RUN'; readonly note: string };
  readonly summary: {
    readonly fail: number;
    readonly warning: number;
    readonly pass: number;
    readonly notRun: number;
    readonly info: number;
  };
  readonly checks: readonly ValidationCheck[];
  readonly mesh: {
    readonly stl: {
      readonly faceSizeCm: number;
      readonly triangles: number;
      readonly shells: number;
      readonly timeMs: number;
    };
    readonly display: {
      readonly lengthSteps: number;
      readonly ringSteps: number;
      readonly triangles: number;
      readonly timeMs: number;
    };
  };
  readonly timeMs: number;
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Flat triangles from a binary STL (as written by exportStl). */
export function trianglesFromStl(bytes: Uint8Array): TriangleList {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint32(80, true);
  const out = new Float64Array(n * 9);
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
  return out;
}

const splinesOf = (b: BezierBoard): { name: string; s: Spline }[] => [
  { name: 'outline', s: b.outline },
  { name: 'bottom', s: b.bottom },
  { name: 'deck', s: b.deck },
  ...b.crossSections.map((c, i) => ({
    name: `crossSection ${i} (x=${r4(c.position)})`,
    s: c.spline,
  })),
];

const finitePoint = (k: Knot): boolean =>
  [k.end, k.tangentToPrev, k.tangentToNext].every(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y),
  );

// ------------------------------------------------------------------ structure

function structureChecks(b: BezierBoard, refPoints: RefPoints): ValidationCheck[] {
  const L = VALIDATE_LIMITS;
  const out: ValidationCheck[] = [];
  const [minK, maxK] = L.splineKnots;

  const s01: string[] = [];
  const last = b.crossSections.length - 1;
  const endDummies = new Set([`crossSection 0`, `crossSection ${last}`]);
  for (const { name, s } of splinesOf(b)) {
    // The tail/nose end sections are the format's dummy stations (BoardCAD): a single
    // knot is normal there. Every other curve needs at least two.
    const isDummy = endDummies.has(name.split(' (')[0]!);
    const min = isDummy ? 1 : minK;
    if (s.knots.length < min || s.knots.length > maxK) s01.push(`${name}: ${s.knots.length} knots`);
    s.knots.forEach((k, i) => {
      if (!finitePoint(k)) s01.push(`${name} knot ${i}: non-finite point`);
    });
  }
  out.push({
    code: 'S-01',
    title: 'Finite values, 2–100 knots per curve, valid handles',
    type: 'E',
    status: s01.length ? 'FAIL' : 'PASS',
    value: s01.length,
    method: 'every knot of every curve',
    details: s01.slice(0, 20),
  });
  if (s01.length) return out; // nothing downstream is meaningful on non-finite geometry

  const len = getLength(b);
  const endX = (s: Spline): number => Math.max(...s.knots.map((k) => k.end.x));
  const outlineMinX = Math.min(...b.outline.knots.map((k) => k.end.x));
  const s02: string[] = [];
  if (Math.abs(endX(b.bottom) - len) > L.junctionCm)
    s02.push(`bottom ends at ${r4(endX(b.bottom))}, outline at ${r4(len)}`);
  if (Math.abs(endX(b.deck) - len) > L.junctionCm)
    s02.push(`deck ends at ${r4(endX(b.deck))}, outline at ${r4(len)}`);
  if (Math.abs(outlineMinX) > L.junctionCm)
    s02.push(`outline tail tip at x=${r4(outlineMinX)}, expected 0`);
  b.crossSections.forEach((c, i) => {
    const k = c.spline.knots;
    if (
      k.length &&
      (Math.abs(k[0]!.end.x) > L.junctionCm || Math.abs(k[k.length - 1]!.end.x) > L.junctionCm)
    )
      s02.push(`crossSection ${i}: ends are not on the stringer (x=0)`);
  });
  out.push({
    code: 'S-02',
    title:
      'Junctions: outline length = bottom end = deck end; tip at x=0; sections end on the stringer',
    type: 'E',
    status: s02.length ? 'FAIL' : 'PASS',
    tolerance: `${L.junctionCm} cm`,
    method: 'knot end points',
    details: s02,
  });

  const cs = b.crossSections;
  const s03: string[] = [];
  for (let i = 1; i < cs.length; i++)
    if (!(cs[i]!.position > cs[i - 1]!.position))
      s03.push(
        `crossSection ${i} at ${r4(cs[i]!.position)} is not after ${r4(cs[i - 1]!.position)}`,
      );
  if (cs.length < 2) s03.push('fewer than two cross-sections');
  else {
    if (Math.abs(cs[0]!.position) > L.junctionCm)
      s03.push(`tail end section at ${r4(cs[0]!.position)}, expected 0`);
    if (Math.abs(cs[cs.length - 1]!.position - len) > L.junctionCm)
      s03.push(`nose end section at ${r4(cs[cs.length - 1]!.position)}, expected ${r4(len)}`);
    cs.slice(1, -1).forEach((c, i) => {
      if (!(c.position > 0 && c.position < len))
        s03.push(`crossSection ${i + 1} at ${r4(c.position)} is outside (0, ${r4(len)})`);
    });
  }
  out.push({
    code: 'S-03',
    title: 'Cross-sections sorted, unique, inside (0, L); end sections at 0 and L',
    type: 'E',
    status: s03.length ? 'FAIL' : 'PASS',
    method: 'section positions',
    details: s03,
  });

  let minGap = Infinity;
  let gapAt = 0;
  for (let i = 1; i < cs.length; i++) {
    const g = cs[i]!.position - cs[i - 1]!.position;
    if (g < minGap) {
      minGap = g;
      gapAt = i;
    }
  }
  out.push({
    code: 'S-04',
    title: 'Minimum spacing between cross-sections',
    type: 'W',
    status: minGap < L.sectionGapWarnCm ? 'WARNING' : 'PASS',
    value: r4(minGap),
    tolerance: `≥ ${L.sectionGapWarnCm} cm`,
    method: 'adjacent section positions',
    details: { between: [gapAt - 1, gapAt] },
  });

  const s05: string[] = [];
  let locks = 0;
  let others = 0;
  for (const { name, s } of splinesOf(b))
    s.knots.forEach((k, i) => {
      if (k.lock) locks++;
      if (k.other) others++;
      for (const which of lockConflicts(k))
        s05.push(`${name} knot ${i}: ${which} handle off its lock direction`);
    });
  out.push({
    code: 'S-05',
    title: 'Locks: handle direction matches the lock',
    type: 'W',
    status: s05.length ? 'WARNING' : 'PASS',
    value: s05.length,
    method: 'lock unit vector vs handle',
    details: s05,
  });
  out.push({
    code: 'S-06',
    title: 'Locks, "other" flags and reference points',
    type: 'I',
    status: 'INFO',
    value: { locks, otherFlags: others, referencePoints: refPoints.length },
    method: 'count',
  });
  return out;
}

// ------------------------------------------------------------------ standard §11 (analytic)

/** V-07b and V-07c: the bottom profile of every interior section (§7.3). */
function concaveChecks(
  b: BezierBoard,
  targets: readonly SectionTarget[] | undefined,
): ValidationCheck[] {
  const L = VALIDATE_LIMITS;
  const sections = b.crossSections.slice(1, -1).map((c) => ({
    x: r4(c.position),
    m: sectionProfile(c.spline.knots),
  }));
  const rows = sections.map(({ x, m }) =>
    m.ok
      ? {
          x,
          type: m.type,
          profileMm: m.profileMm,
          depthMm: m.depthMm,
          lowestAt: m.lowestAt,
          tuckAt: m.tuckAt,
          monotonic: m.monotonic,
          chordDevMm: m.chordDevMm,
        }
      : { x, notMeasured: m.reason },
  );

  const rates: { from: number; to: number; mmPer10Cm: number }[] = [];
  for (let i = 1; i < sections.length; i++) {
    const a = sections[i - 1]!;
    const c = sections[i]!;
    if (!a.m.ok || !c.m.ok || c.x === a.x) continue;
    rates.push({
      from: a.x,
      to: c.x,
      mmPer10Cm: r4((Math.abs(c.m.depthMm - a.m.depthMm) / (c.x - a.x)) * 10),
    });
  }
  const steep = rates.filter((r) => r.mmPer10Cm > L.concaveRateMmPer10Cm);
  const unmeasured = rows.filter((r) => 'notMeasured' in r).map((r) => r.x);

  const out: ValidationCheck[] = [
    {
      code: 'V-07b',
      title: 'Concave depth change ≤ 2 mm per 10 cm',
      type: 'W',
      status: steep.length ? 'WARNING' : rates.length ? 'PASS' : 'NOT_RUN',
      value: rates.length ? Math.max(...rates.map((r) => r.mmPer10Cm)) : undefined,
      tolerance: `≤ ${L.concaveRateMmPer10Cm} mm / 10 cm (design warning, not a failure)`,
      method: 'signed depthMm (§7.3) between adjacent interior sections',
      details: { rates, ...(unmeasured.length ? { notMeasured: unmeasured } : {}) },
    },
  ];

  if (!targets?.length) {
    out.push({
      code: 'V-07c',
      title: 'Concave profile across the section',
      type: 'I',
      status: 'INFO',
      method: '§7.3: y at 0..0.9 of the half width, tuck at a 1-in-10 rise',
      details: rows,
    });
    return out;
  }

  const mismatches: string[] = [];
  for (const t of targets) {
    let best: (typeof sections)[number] | undefined;
    for (const s of sections) if (!best || Math.abs(s.x - t.x) < Math.abs(best.x - t.x)) best = s;
    if (!best || Math.abs(best.x - t.x) > L.sectionMatchCm) {
      mismatches.push(`x=${t.x}: no section within ±${L.sectionMatchCm} cm`);
      continue;
    }
    if (!best.m.ok) {
      mismatches.push(`x=${t.x}: section at ${best.x} not measured (${best.m.reason})`);
      continue;
    }
    if (best.m.type !== t.type) {
      mismatches.push(`x=${t.x}: ${best.m.type}, target ${t.type}`);
      continue;
    }
    if (t.depthMm !== undefined) {
      const got = t.type === 'Double' ? best.m.chordDevMm : Math.abs(best.m.depthMm);
      const tol = t.toleranceMm ?? L.sectionDepthToleranceMm;
      if (Math.abs(got - t.depthMm) > tol)
        mismatches.push(`x=${t.x}: depth ${got} mm, target ${t.depthMm} ± ${tol} mm`);
    }
  }
  out.push({
    code: 'V-07c',
    title: 'Concave profile across the section, against the target sections',
    type: 'W',
    status: mismatches.length ? 'WARNING' : 'PASS',
    method: '§7.3 profile of the nearest section (±2 cm) against targets.sections',
    details: { mismatches, sections: rows },
  });
  return out;
}

function analyticChecks(b: BezierBoard, targets: ValidateTargets | undefined): ValidationCheck[] {
  const L = VALIDATE_LIMITS;
  const out: ValidationCheck[] = [];
  const len = getLength(b);
  const volL = getVolume(b) / 1000;

  // V-01 targets
  if (
    !targets ||
    [targets.lengthCm, targets.maxWidthCm, targets.centerThicknessCm].every((v) => v === undefined)
  ) {
    out.push({
      code: 'V-01a',
      title: 'Dimensions vs target',
      type: 'E',
      status: 'NOT_RUN',
      method: 'needs targets',
      details: 'no target dimensions given',
    });
  } else {
    const rows = [
      ['lengthCm', targets.lengthCm, len],
      ['maxWidthCm', targets.maxWidthCm, getMaxWidth(b)],
      ['centerThicknessCm', targets.centerThicknessCm, getThickness(b)],
    ] as const;
    const diffs = rows
      .filter(([, t]) => t !== undefined)
      .map(([k, t, v]) => ({ field: k, target: t, actual: r4(v), diff: r4(v - t!) }));
    const bad = diffs.filter((d) => Math.abs(d.diff) > L.targetDimensionCm);
    out.push({
      code: 'V-01a',
      title: 'Dimensions vs target',
      type: 'E',
      status: bad.length ? 'FAIL' : 'PASS',
      tolerance: `±${L.targetDimensionCm} cm`,
      method: 'kernel dimensions',
      details: diffs,
    });
  }
  if (targets?.volumeL === undefined) {
    out.push({
      code: 'V-01b',
      title: 'Volume vs target',
      type: 'E',
      status: 'NOT_RUN',
      method: 'needs targets.volumeL',
      details: 'no target volume given',
    });
  } else {
    const tol = targets.volumeToleranceL ?? targets.volumeL * L.targetVolumeRel;
    const diff = volL - targets.volumeL;
    out.push({
      code: 'V-01b',
      title: 'Volume vs target',
      type: 'E',
      status: Math.abs(diff) > tol ? 'FAIL' : 'PASS',
      value: { target: targets.volumeL, actual: r4(volL), diff: r4(diff) },
      tolerance: `±${r4(tol)} L`,
      method: 'getVolume',
    });
  }

  // V-02
  const low = stringerLowestPoint(b);
  out.push({
    code: 'V-02',
    title: 'min(stringer rocker) = 0',
    type: 'E',
    status: Math.abs(low.heightCm) > L.stringerZeroCm ? 'FAIL' : 'PASS',
    value: r4(low.heightCm),
    tolerance: `|min| ≤ ${L.stringerZeroCm} cm`,
    method: 'lowest point of the bottom curve',
    details: { xFromTailCm: r4(low.xFromTailCm) },
  });

  // V-03a / V-03b
  const g1: { curve: string; knot: number; deg: number }[] = [];
  let c1 = 0;
  let continuous = 0;
  for (const { name, s } of splinesOf(b))
    s.knots.forEach((k, i) => {
      if (i === 0 || i === s.knots.length - 1 || !k.continuous) return;
      const ax = k.end.x - k.tangentToPrev.x,
        ay = k.end.y - k.tangentToPrev.y;
      const bx = k.tangentToNext.x - k.end.x,
        by = k.tangentToNext.y - k.end.y;
      const la = Math.hypot(ax, ay),
        lb = Math.hypot(bx, by);
      if (la < 1e-9 || lb < 1e-9) return; // a collapsed handle has no direction
      continuous++;
      const deg = (Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180) / Math.PI;
      if (deg > L.g1MaxDeg) g1.push({ curve: name, knot: i, deg: r4(deg) });
      if (Math.abs(la - lb) <= 0.01 * Math.max(la, lb)) c1++;
    });
  out.push({
    code: 'V-03a',
    title: 'G1 at every continuous knot',
    type: 'E',
    status: g1.length ? 'FAIL' : 'PASS',
    value: { evaluated: continuous, over: g1.length },
    tolerance: `≤ ${L.g1MaxDeg}°`,
    method: 'angle between the two handles',
    details: g1.slice(0, 20),
  });
  out.push({
    code: 'V-03b',
    title: 'C1 (equal handle lengths)',
    type: 'I',
    status: 'INFO',
    value: { c1, of: continuous },
    method: 'handle lengths within 1%',
  });

  // V-04 thickness every 1 mm
  let minT = Infinity;
  let minAt = 0;
  for (let x = 0.1; x <= len - 0.1 + 1e-9; x += 0.1) {
    const t = getThicknessAtPos(b, x);
    if (!(t > minT)) {
      minT = t;
      minAt = x;
    }
  }
  out.push({
    code: 'V-04',
    title: 'Thickness > 0 along the board (end walls excluded)',
    type: 'E',
    status: minT > 0 ? 'PASS' : 'FAIL',
    value: r4(minT),
    tolerance: '> 0',
    method: 'deck − rocker every 0.1 cm on [0.1, L−0.1]',
    details: { atCm: r4(minAt) },
  });

  // V-05a / V-05b
  let minY = Infinity;
  for (const c of b.outline.coeffs)
    for (let i = 0; i <= 64; i++) minY = Math.min(minY, yValue(c, i / 64));
  // A rounded nose can carry several knots at x = L (a short vertical run into the tip);
  // the outline must still reach the centreline there.
  const noseY = Math.min(
    ...b.outline.knots
      .filter((k) => Math.abs(k.end.x - len) <= L.junctionCm)
      .map((k) => Math.abs(k.end.y)),
  );
  const v05: string[] = [];
  if (minY < L.outlineYMinCm) v05.push(`outline dips to y=${r4(minY)}`);
  if (!(noseY <= -L.outlineYMinCm))
    v05.push(`outline does not reach y=0 at the nose (closest knot at y=${r4(noseY)})`);
  out.push({
    code: 'V-05a',
    title: 'Outline y ≥ 0 and y = 0 at the nose',
    type: 'E',
    status: v05.length ? 'FAIL' : 'PASS',
    value: r4(minY),
    tolerance: `y ≥ ${L.outlineYMinCm} cm`,
    method: 'outline curve sampled 65 points per segment; nose knot',
    details: v05,
  });
  out.push({
    code: 'V-05b',
    title: 'Wide point',
    type: 'I',
    status: 'INFO',
    value: { xCm: r4(getMaxWidthPos(b)), maxWidthCm: r4(getMaxWidth(b)) },
    method: 'outline maximum',
  });

  // V-06 section vs outline and thickness
  const rows = b.crossSections.slice(1, -1).map((c) => ({
    x: r4(c.position),
    widthDevCm: r4(csWidth(c) - 2 * widthBoundsAt(b, c.position).yOut),
    thicknessDevCm: r4(csCenterThickness(c) - getThicknessAtPos(b, c.position)),
  }));
  const v06 = rows.filter(
    (r) =>
      Math.abs(r.widthDevCm) > L.sectionToleranceCm ||
      Math.abs(r.thicknessDevCm) > L.sectionToleranceCm,
  );
  const worst = Math.max(
    0,
    ...rows.map((r) => Math.max(Math.abs(r.widthDevCm), Math.abs(r.thicknessDevCm))),
  );
  out.push({
    code: 'V-06',
    title: 'Section width vs 2·yOut and section thickness vs thickness at the station',
    type: 'E',
    status: v06.length ? 'FAIL' : 'PASS',
    value: r4(worst),
    tolerance: `≤ ${L.sectionToleranceCm} cm`,
    method: 'interior sections',
    details: v06.length ? v06 : rows,
  });

  // V-07
  const counts = b.crossSections.map((c) => c.spline.knots.length);
  const v07a: string[] = [];
  for (let i = 2; i < counts.length - 1; i++)
    if (counts[i] !== counts[i - 1])
      v07a.push(`sections ${i - 1}→${i}: ${counts[i - 1]} vs ${counts[i]} knots`);
  out.push({
    code: 'V-07a',
    title: 'Same section topology in adjacent sections',
    type: 'W',
    status: v07a.length ? 'WARNING' : 'PASS',
    value: counts,
    method: 'knot count of interior sections',
    details: v07a,
  });
  out.push(...concaveChecks(b, targets?.sections));

  // V-08 swallow
  if (!hasTailCutout(b.outline)) {
    out.push({
      code: 'V-08',
      title: 'Swallow: thickness at the tips, notch clear of the stringer',
      type: 'E',
      status: 'NOT_RUN',
      method: 'no tail cutout',
      details: 'not a swallow/fish tail',
      notApplicable: true,
    });
  } else {
    const tip = b.outline.knots.reduce((p, k) => (k.end.x < p.end.x ? k : p));
    const notchEnd = Math.max(
      ...b.outline.knots.filter((k) => k.end.y <= 1e-6 && k.end.x < len / 2).map((k) => k.end.x),
      0,
    );
    const tipT = getThicknessAtPos(b, Math.max(0.1, tip.end.x + 0.1));
    let minIn = Infinity;
    for (let x = 0.1; x <= notchEnd; x += 0.1) minIn = Math.min(minIn, widthBoundsAt(b, x).yIn);
    const bad: string[] = [];
    if (!(tipT > 0)) bad.push(`thickness at the tips ${r4(tipT)} cm`);
    if (minIn < L.outlineYMinCm) bad.push(`notch wall crosses the stringer (yIn=${r4(minIn)})`);
    out.push({
      code: 'V-08',
      title: 'Swallow: thickness at the tips, notch clear of the stringer',
      type: 'E',
      status: bad.length ? 'FAIL' : 'PASS',
      value: {
        tipThicknessCm: r4(tipT),
        notchDepthCm: r4(notchEnd),
        minInnerHalfWidthCm: Number.isFinite(minIn) ? r4(minIn) : null,
      },
      method: 'thickness at the tip station; notch inner wall every 0.1 cm',
      details: bad,
    });
  }

  // V-09 fins (geometric part)
  const fins = resolveFins(b);
  if (!fins.length) {
    out.push({
      code: 'V-09',
      title: 'Fins inside the planform, positive base and depth',
      type: 'E',
      status: 'NOT_RUN',
      method: 'no fins',
      notApplicable: true,
    });
  } else {
    const bad: string[] = [];
    fins.forEach((f, i) => {
      if (!(f.spec.base > 0)) bad.push(`fin ${i}: base ${f.spec.base}`);
      if (!(f.spec.depth > 0)) bad.push(`fin ${i}: depth ${f.spec.depth}`);
      for (const [label, p] of [
        ['fore', f.baseLine.fore],
        ['aft', f.baseLine.aft],
        ['centre', f.center],
      ] as const) {
        if (!(p.x > 0 && p.x < len)) {
          bad.push(`fin ${i} ${label} at x=${r4(p.x)} is off the board`);
          continue;
        }
        const w = widthBoundsAt(b, p.x);
        const ay = Math.abs(p.y);
        if (ay >= w.yOut)
          bad.push(`fin ${i} ${label} outside the rail (|y|=${r4(ay)} ≥ ${r4(w.yOut)})`);
        else if (w.yIn > 0 && ay <= w.yIn)
          bad.push(`fin ${i} ${label} inside the tail notch (|y|=${r4(ay)} ≤ ${r4(w.yIn)})`);
      }
    });
    out.push({
      code: 'V-09',
      title: 'Fins inside the planform (not in the notch), positive base and depth',
      type: 'E',
      status: bad.length ? 'FAIL' : 'PASS',
      value: { fins: fins.length, setup: b.fins.setup },
      method: 'resolved base line vs outline',
      details: bad.length
        ? bad
        : 'box depth vs board thickness depends on the box maker: not checked',
    });
  }
  out.push({
    code: 'V-10',
    title: 'Fins vs tail rocker',
    type: 'I',
    status: 'NOT_RUN',
    method: 'assessment, not a computed check',
  });

  // V-11
  const c = (volL * 1000) / (len * getMaxWidth(b) * getMaxThickness(b));
  out.push({
    code: 'V-11',
    title: 'Volume coefficient c = V / (L·W·T) — for comparison only',
    type: 'I',
    status: 'INFO',
    value: r4(c),
    method: 'kernel volume, length, max width, max thickness',
  });

  // V-12 inflections
  const infl: Record<string, number[]> = {};
  const warn: string[] = [];
  const [lo, hi] = L.inflectionWarnRange;
  for (const name of ['outline', 'bottom', 'deck'] as const) {
    const xs = curvatureInflections(curvatureCombRuns(b[name], 32), L.inflectionFlat).map((p) =>
      r4(p.x),
    );
    infl[name] = xs;
    if (name !== 'outline')
      for (const x of xs)
        if (x > lo * len && x < hi * len) warn.push(`${name} changes curvature sign at x=${x}`);
  }
  out.push({
    code: 'V-12',
    title: 'Unplanned curvature sign change',
    type: 'W',
    status: warn.length ? 'WARNING' : 'PASS',
    value: infl,
    tolerance: `bottom/deck between ${lo * 100}% and ${hi * 100}% of the length warns; others are listed`,
    method: `curvature comb, |k| ≤ ${L.inflectionFlat} treated as straight`,
    details: warn,
  });

  // V-13 round trip in memory
  out.push(roundTripCheck(b));
  return out;
}

function roundTripCheck(b: BezierBoard): ValidationCheck {
  let back: BezierBoard;
  try {
    back = readBoardJson(writeBoardJson(b)).board;
  } catch (e) {
    return {
      code: 'V-13',
      title: 'Round trip (in memory: board JSON → read back)',
      type: 'E',
      status: 'FAIL',
      method: 'writeBoardJson / readBoardJson',
      details: String(e),
    };
  }
  const tol = VALIDATE_LIMITS.roundTripCm;
  const diffs: string[] = [];
  let maxDelta = 0;
  const cmp = (path: string, x: unknown, y: unknown): void => {
    if (diffs.length > 20) return;
    if (typeof x === 'number' && typeof y === 'number') {
      const d = Math.abs(x - y);
      if (d > maxDelta) maxDelta = d;
      if (d > tol) diffs.push(`${path}: ${x} → ${y}`);
    } else if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) diffs.push(`${path}: length ${x.length} → ${y.length}`);
      else x.forEach((v, i) => cmp(`${path}[${i}]`, v, y[i]));
    } else if (x && y && typeof x === 'object' && typeof y === 'object') {
      const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
      for (const k of keys)
        if (k !== 'coeffs')
          cmp(`${path}.${k}`, (x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]);
    } else if (x !== y) diffs.push(`${path}: ${String(x)} → ${String(y)}`);
  };
  cmp('outline', b.outline.knots, back.outline.knots);
  cmp('bottom', b.bottom.knots, back.bottom.knots);
  cmp('deck', b.deck.knots, back.deck.knots);
  cmp(
    'crossSections',
    b.crossSections.map((c) => ({ position: c.position, knots: c.spline.knots })),
    back.crossSections.map((c) => ({ position: c.position, knots: c.spline.knots })),
  );
  cmp('fins', b.fins, back.fins);
  cmp('interpolationType', b.interpolationType, back.interpolationType);
  return {
    code: 'V-13',
    title: 'Round trip (in memory: board JSON → read back)',
    type: 'E',
    status: diffs.length ? 'FAIL' : 'PASS',
    value: { maxDeltaCm: maxDelta, differences: diffs.length },
    tolerance: `|Δ| ≤ ${tol} cm, every field identical`,
    method: 'writeBoardJson → readBoardJson; file round trip is save_board/load_board',
    details: diffs,
  };
}

// ------------------------------------------------------------------ meshes

function meshChecks(b: BezierBoard, budgetMs: number) {
  const L = VALIDATE_LIMITS;
  const out: ValidationCheck[] = [];
  const kernelCm3 = getVolume(b);

  const t0 = performance.now();
  const stlTris = trianglesFromStl(
    exportStl(b, { targetFaceSize: L.stlFaceSizeCm, includeFins: true }),
  );
  const stl: MeshCheckReport = checkMesh(stlTris, {
    weldCm: L.weldCm,
    degenerateAreaCm2: L.degenerateAreaCm2,
  });
  const stlMs = Math.round(performance.now() - t0);
  const [body, ...finShells] = stl.shells;
  const method = `exported STL (${L.stlFaceSizeCm} cm faces, fins included), vertices welded at ${L.weldCm} cm`;

  if (!body) {
    out.push({
      code: 'M-01',
      title: 'Closed mesh',
      type: 'E',
      status: 'FAIL',
      method,
      details: 'the STL has no triangles',
    });
  } else {
    out.push({
      code: 'M-01',
      title: 'Closed mesh: no open edges (board body)',
      type: 'E',
      status: body.boundaryEdges ? 'FAIL' : 'PASS',
      value: body.boundaryEdges,
      tolerance: '0',
      method,
    });
    const finOpen = finShells.reduce((n, s) => n + s.boundaryEdges, 0);
    if (finShells.length)
      out.push({
        code: 'M-01f',
        title: 'Closed mesh: fin blade shells',
        type: 'W',
        status: finOpen ? 'WARNING' : 'PASS',
        value: { shells: finShells.length, openEdges: finOpen },
        tolerance: '0',
        method,
        details: finOpen ? 'a fin blade shell is open (buildFinBladeMesh)' : undefined,
      });
    const nonManifold = stl.shells.reduce((n, s) => n + s.nonManifoldEdges, 0);
    out.push({
      code: 'M-02',
      title: 'Manifold: no edge shared by more than two triangles',
      type: 'E',
      status: nonManifold ? 'FAIL' : 'PASS',
      value: nonManifold,
      tolerance: '0',
      method,
    });
    const degenerate = stl.shells.reduce((n, s) => n + s.degenerateTriangles, 0);
    out.push({
      code: 'M-03',
      title: 'Degenerate triangles',
      type: 'W',
      status: degenerate ? 'WARNING' : 'PASS',
      value: { count: degenerate, bodyMinAreaCm2: body.minAreaCm2 },
      tolerance: `area ≥ ${L.degenerateAreaCm2} cm²`,
      method,
    });
    const inconsistent = stl.shells.reduce((n, s) => n + s.inconsistentEdges, 0);
    out.push({
      code: 'M-04',
      title: 'Consistent face orientation',
      type: 'E',
      status: inconsistent ? 'FAIL' : 'PASS',
      value: inconsistent,
      tolerance: '0',
      method,
    });
    out.push({
      code: 'M-05',
      title: 'Faces point outward (positive signed volume)',
      type: 'E',
      status: body.signedVolumeCm3 > 0 ? 'PASS' : 'FAIL',
      value: r4(body.signedVolumeCm3 / 1000),
      tolerance: '> 0 L',
      method: `${method}; divergence theorem`,
    });
    const rel = (body.signedVolumeCm3 - kernelCm3) / kernelCm3;
    out.push({
      code: 'S-07',
      title: 'Mesh volume vs kernel volume',
      type: 'W',
      status: Math.abs(rel) > L.meshVolumeWarnRel ? 'WARNING' : 'INFO',
      value: {
        meshL: r4(body.signedVolumeCm3 / 1000),
        kernelL: r4(kernelCm3 / 1000),
        diffPercent: r4(rel * 100),
      },
      tolerance: `≤ ${L.meshVolumeWarnRel * 100}%`,
      method: 'STL body shell vs getVolume',
    });
  }

  const t1 = performance.now();
  const display = trianglesFromMesh(tessellateBoard(b, L.displayMesh));
  const si = findSelfIntersections(display, { budgetMs, weldCm: L.weldCm });
  const displayMs = Math.round(performance.now() - t1);
  out.push({
    code: 'M-06',
    title: 'Self-intersection (best effort)',
    type: 'E',
    status: si.intersectingPairs > 0 ? 'FAIL' : si.status === 'budget' ? 'NOT_RUN' : 'PASS',
    value: { intersectingPairs: si.intersectingPairs, searched: si.status },
    tolerance: 'none found',
    method: `display mesh ${L.displayMesh.lengthSteps}×${L.displayMesh.ringSteps}, edge-through-triangle on a grid, ${budgetMs} ms budget. Finding none is not a proof.`,
    details: si.intersectingPairs
      ? si.sample
      : si.status === 'budget'
        ? 'time budget reached before every pair was tested'
        : undefined,
  });

  return {
    checks: out,
    mesh: {
      stl: {
        faceSizeCm: L.stlFaceSizeCm,
        triangles: stl.triangles,
        shells: stl.shells.length,
        timeMs: stlMs,
      },
      display: { ...L.displayMesh, triangles: display.length / 9, timeMs: displayMs },
    },
  };
}

// ------------------------------------------------------------------ report

export function validateBoard(
  b: BezierBoard,
  refPoints: RefPoints = [],
  opts: ValidateOptions = {},
): ValidationReport {
  const t0 = performance.now();
  const checks: ValidationCheck[] = structureChecks(b, refPoints);
  let mesh: ValidationReport['mesh'] = {
    stl: { faceSizeCm: VALIDATE_LIMITS.stlFaceSizeCm, triangles: 0, shells: 0, timeMs: 0 },
    display: { ...VALIDATE_LIMITS.displayMesh, triangles: 0, timeMs: 0 },
  };
  const structureBroken = checks.some((c) => c.code === 'S-01' && c.status === 'FAIL');
  if (!structureBroken) {
    checks.push(...analyticChecks(b, opts.targets));
    const m = meshChecks(
      b,
      opts.selfIntersectionBudgetMs ?? VALIDATE_LIMITS.selfIntersectionBudgetMs,
    );
    checks.push(...m.checks);
    mesh = m.mesh;
  }

  const count = (s: CheckStatus) => checks.filter((c) => c.status === s).length;
  const fail = checks.some((c) => c.status === 'FAIL' && c.type === 'E');
  const warning = checks.some(
    (c) => c.status === 'WARNING' || (c.status === 'FAIL' && c.type !== 'E'),
  );
  const qualifications = checks
    .filter((c) => c.type === 'E' && c.status === 'NOT_RUN' && !c.notApplicable)
    .map((c) => `${c.code} not run: ${typeof c.details === 'string' ? c.details : c.method}`);
  if (structureBroken) qualifications.push('S-01 failed: the remaining checks were not run');

  return {
    standard: STANDARD,
    geometryStatus: fail ? 'FAIL' : warning ? 'WARNING' : 'PASS',
    qualifications,
    manufacturing: {
      status: 'NOT_RUN',
      note: 'Not a CNC-readiness assessment. Not checked: machine requirements, fin-box depth against board thickness, tool length. The STL is written in centimetres; fin blades are separate shells that overlap the hull.',
    },
    summary: {
      fail: count('FAIL'),
      warning: count('WARNING'),
      pass: count('PASS'),
      notRun: count('NOT_RUN'),
      info: count('INFO'),
    },
    checks,
    mesh,
    timeMs: Math.round(performance.now() - t0),
  };
}
