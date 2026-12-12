// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Extended board metrics for get_board_metrics.
 *
 * Pure: depends only on the kernel, the store's spec selector and the units
 * package (no React, no DOM), so a server can run it as is. Every value carries
 * its unit in its name, and every position says where it is measured from
 * (cm from the tail tip, x = 0).
 *
 * Quantities that are easy to confuse are kept apart on purpose:
 *   - planform area (outline projected on the deck plane, the Specs panel value)
 *     vs envelope area (the whole closed 3D surface, from a triangle mesh);
 *   - stringer rocker as an absolute height (above the bottom curve's own zero)
 *     vs relative to the lowest point of the stringer;
 *   - the lowest point of the stringer vs the lowest point of the whole bottom
 *     surface, which a concave puts below the stringer;
 *   - the geometric centroid of the volume vs a physical centre of gravity.
 */
import {
  cachedOutlineSegments,
  cutoutStationBounds,
  getLegacyMaxRocker,
  getLength,
  getRockerAtPos,
  getThickness,
  getThicknessAtPos,
  getDeckAtPos,
  getVolume,
  hasTailCutout,
  loftPoint,
  loftSection,
  meshStationRange,
  notchClipRange,
  tessellateBoard,
  widthBoundsAt,
  type BezierBoard,
  type BoardMesh,
  type RefPoints,
  type Spline,
} from '@openshaper/kernel';
import { selectSpecs } from '@openshaper/store';
import { convertLengthToUnit, INCH, Unit } from '@openshaper/units';

/** One foot in centimeters: the industry's 12" stations. */
export const FOOT_CM = 30.48;
const SQ_INCH_CM2 = INCH * INCH;
const CUBIC_INCH_CM3 = INCH * INCH * INCH;

/** Mesh resolutions for the envelope area: the default view mesh and one twice as fine. */
export const ENVELOPE_MESH = Object.freeze({ lengthSteps: 120, ringSteps: 48 });
export const ENVELOPE_MESH_FINE = Object.freeze({ lengthSteps: 240, ringSteps: 96 });

/** Sampling used to find the lowest point of the bottom surface. */
export const LOWEST_SEARCH = Object.freeze({
  coarseStepXCm: 0.5,
  coarseArcSamples: 400,
  fineHalfWindowXCm: 1,
  fineStepXCm: 0.02,
  fineHalfWindowArc: 0.02,
  fineArcStep: 0.0002,
});

/** The analytic search and the mesh agree when their minima differ by at most this. */
export const LOWEST_MESH_TOLERANCE_CM = 0.01;

/** Two stations closer than this (cm) are reported as overlapping. */
export const STATION_OVERLAP_CM = 0.5;

const NOSE_TIP_INSET_CM = 0.005; // as the Specs panel samples the tip
const TAIL_TIP_INSET_CM = 0.001;

// --- units -------------------------------------------------------------------

/** A length in imperial: exact decimal inches plus the shaper display string. */
export interface ImperialLength {
  readonly in: number;
  /** OpenShaper's own ft/in formatter: fractions truncated down to 1/16". */
  readonly display: string;
}

/**
 * `ftIn`: feet and inches for lengths (5' 5"); otherwise inches with fractions (20 7/8").
 *
 * Two guards around the units formatter, which is left unchanged:
 *  - a value a hair below a 1/16" step (41" stored as 40.99999999999999") truncates its
 *    whole inches to 40 while its fraction rounds up to 16/16, printing "3' 4 1/1"";
 *    such values are snapped onto the step first;
 *  - float noise around zero (−4e-16) would print "-0"".
 */
export function imperialLength(cm: number, ftIn = false): ImperialLength {
  const inches = cm / INCH;
  const sign = inches < 0 ? -1 : 1;
  const abs = Math.abs(inches);
  const step = Math.round(abs * 16) / 16;
  let shown = abs;
  if (Math.abs(abs - step) < 1e-6) shown = step === 0 ? 0 : step + 1e-9;
  const display = shown === 0 ? '0"' : convertLengthToUnit(sign * shown * INCH, ftIn, Unit.INCHES);
  return { in: Math.abs(inches) < 1e-12 ? 0 : inches, display };
}

// --- mesh area -----------------------------------------------------------------

/** Total area of a triangle mesh, in the mesh's units squared. */
export function meshSurfaceArea(mesh: BoardMesh): number {
  const p = mesh.positions;
  const idx = mesh.indices;
  let sum = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t]! * 3;
    const b = idx[t + 1]! * 3;
    const c = idx[t + 2]! * 3;
    const ux = p[b]! - p[a]!;
    const uy = p[b + 1]! - p[a + 1]!;
    const uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!;
    const vy = p[c + 1]! - p[a + 1]!;
    const vz = p[c + 2]! - p[a + 2]!;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const area = 0.5 * Math.hypot(cx, cy, cz);
    if (Number.isFinite(area)) sum += area;
  }
  return sum;
}

/** Lowest vertex of a mesh (z = up). */
function meshLowestVertex(mesh: BoardMesh): { x: number; y: number; z: number } | null {
  const p = mesh.positions;
  let best: { x: number; y: number; z: number } | null = null;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const z = p[i + 2]!;
    if (Number.isFinite(z) && (best === null || z < best.z)) best = { x: p[i]!, y: p[i + 1]!, z };
  }
  return best;
}

// --- rocker ----------------------------------------------------------------------

/** Lowest point of the stringer rocker: 1 mm scan, then golden-section refinement. */
export function stringerLowestPoint(board: BezierBoard): { xFromTailCm: number; heightCm: number } {
  const length = getLength(board);
  const f = (x: number) => getRockerAtPos(board, Math.max(0, Math.min(length, x)));
  const step = 0.1;
  let bx = 0;
  let by = f(0);
  for (let x = step; x < length; x += step) {
    const y = f(x);
    if (y < by) {
      by = y;
      bx = x;
    }
  }
  const yL = f(length);
  if (yL < by) {
    by = yL;
    bx = length;
  }
  let lo = Math.max(0, bx - step);
  let hi = Math.min(length, bx + step);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const c = hi - g * (hi - lo);
    const d = lo + g * (hi - lo);
    if (f(c) < f(d)) hi = d;
    else lo = c;
  }
  const x = (lo + hi) / 2;
  const y = f(x);
  return y <= by ? { xFromTailCm: x, heightCm: y } : { xFromTailCm: bx, heightCm: by };
}

export interface BottomLowestPoint {
  readonly xFromTailCm: number;
  /** Lateral distance from the stringer (either side: the board is symmetric). */
  readonly yFromStringerCm: number;
  readonly heightCm: number;
  /** How far below the lowest point of the stringer it sits (≥ 0 when a concave dips). */
  readonly belowStringerLowestCm: number;
  /**
   * Height difference to the stringer at the same x. Not necessarily the concave depth:
   * tuck, edge and vee change it too.
   */
  readonly belowStringerAtSameXCm: number;
  readonly method: string;
  readonly resolution: typeof LOWEST_SEARCH;
  /** The stations searched: exactly the x range and the notch clipping the mesh uses. */
  readonly domain: {
    readonly xFromCm: number;
    readonly xToCm: number;
    readonly tailCutout: boolean;
    readonly notchClipped: boolean;
    readonly pointedTail: boolean;
    readonly pointedNose: boolean;
  };
  readonly limitations: readonly string[];
  readonly meshCheck: {
    readonly lowestVertexHeightCm: number | null;
    readonly lowestVertexXCm: number | null;
    readonly lowestVertexYCm: number | null;
    readonly mesh: typeof ENVELOPE_MESH_FINE;
    /** analytic − mesh (≤ 0 expected: mesh vertices lie on the surface). */
    readonly deltaCm: number | null;
    readonly toleranceCm: number;
    readonly status: 'PASS' | 'WARNING' | 'NOT_RUN';
  };
}

/**
 * Lowest point of the whole bottom surface.
 *
 * Samples the lofted surface (the point blend between stations that the mesh and the
 * STL use), so concave between existing cross-sections is found too. It looks at the
 * surface the mesh really has: the same station range ({@link meshStationRange}) and,
 * in a swallow/fish notch, the same clipping ({@link notchClipRange}) — the part of a
 * section inside the notch is not board and is not searched.
 */
export function bottomLowestPoint(
  board: BezierBoard,
  fineMesh: BoardMesh,
  stringerLowestHeight: number,
): BottomLowestPoint {
  const length = getLength(board);
  const S = LOWEST_SEARCH;
  const range = meshStationRange(board, length);
  const segments = range.cutout ? cachedOutlineSegments(board.outline) : null;
  let notchClipped = false;
  let best = { x: NaN, f: NaN, y: NaN, z: Infinity };
  const scan = (x: number, f0: number, f1: number, df: number) => {
    const sec = loftSection(board, x);
    if (!sec) return;
    let lo = 0;
    let hi = 1;
    if (segments) {
      const { yIn } = cutoutStationBounds(segments, x);
      if (yIn > 0) {
        ({ start: lo, end: hi } = notchClipRange(sec, yIn));
        notchClipped = true;
      }
    }
    const a = Math.max(f0, lo);
    const b = Math.min(f1, hi);
    if (!(b >= a)) return;
    const visit = (f: number) => {
      const p = loftPoint(sec, f);
      const z = p.y + sec.rocker;
      if (Number.isFinite(z) && z < best.z) best = { x, f, y: Math.abs(p.x), z };
    };
    for (let f = a; f < b; f += df) visit(f);
    visit(b); // the clip boundary itself is a mesh vertex
  };
  const { x0, x1 } = range;
  for (let x = x0; x < x1; x += S.coarseStepXCm) scan(x, 0, 1, 1 / S.coarseArcSamples);
  scan(x1, 0, 1, 1 / S.coarseArcSamples);
  if (Number.isFinite(best.x)) {
    const cx = best.x;
    const cf = best.f;
    const fx0 = Math.max(x0, cx - S.fineHalfWindowXCm);
    const fx1 = Math.min(x1, cx + S.fineHalfWindowXCm);
    const f0 = Math.max(0, cf - S.fineHalfWindowArc);
    const f1 = Math.min(1, cf + S.fineHalfWindowArc);
    for (let x = fx0; x < fx1; x += S.fineStepXCm) scan(x, f0, f1, S.fineArcStep);
    scan(fx1, f0, f1, S.fineArcStep);
  }
  const meshLow = meshLowestVertex(fineMesh);
  const delta = meshLow && Number.isFinite(best.z) ? best.z - meshLow.z : null;
  const limitations = [
    'Sampled, not solved: the true minimum can lie between samples; the fine pass bounds the x spacing to 0.02 cm and the arc spacing to 0.0002 of the section perimeter.',
    `Searched over the mesh's own station range, x = ${x0.toFixed(4)}–${x1.toFixed(4)} cm. Beyond it a pointed end is closed by a cap fanned to the end ring's centroid, which is never lower than the ring itself.`,
    'Near the tips the loft floors the section width and thickness at 0.5 cm (MIN_DIM), as the mesh does.',
    'Analytic vs mesh: the analytic minimum is on the lofted surface; the mesh is flat between vertices that lie on that surface, so its lowest point is its lowest vertex and can sit slightly above the analytic minimum. meshCheck measures that gap.',
    'The reported volume uses a different blend between stations (control points, not sampled points); this search follows the surface the mesh and the STL use.',
  ];
  if (range.cutout) {
    limitations.push(
      'Swallow/fish tail: inside the notch each section is clipped exactly as the mesh clips it (notchClipRange); the profile inside the notch is not board and is not searched.',
    );
  }
  const stringerHere = Number.isFinite(best.x) ? getRockerAtPos(board, best.x) : NaN;
  return {
    xFromTailCm: best.x,
    yFromStringerCm: best.y,
    heightCm: best.z,
    belowStringerLowestCm: stringerLowestHeight - best.z,
    belowStringerAtSameXCm: stringerHere - best.z,
    method:
      "dense sampling of the lofted bottom surface over the mesh's station range, with the mesh's notch clipping (coarse pass over the whole length, fine pass around the minimum)",
    resolution: S,
    domain: {
      xFromCm: x0,
      xToCm: x1,
      tailCutout: range.cutout,
      notchClipped,
      pointedTail: range.pointed0,
      pointedNose: range.pointed1,
    },
    limitations,
    meshCheck: {
      lowestVertexHeightCm: meshLow ? meshLow.z : null,
      lowestVertexXCm: meshLow ? meshLow.x : null,
      lowestVertexYCm: meshLow ? Math.abs(meshLow.y) : null,
      mesh: ENVELOPE_MESH_FINE,
      deltaCm: delta,
      toleranceCm: LOWEST_MESH_TOLERANCE_CM,
      status:
        delta === null
          ? 'NOT_RUN'
          : Math.abs(delta) <= LOWEST_MESH_TOLERANCE_CM
            ? 'PASS'
            : 'WARNING',
    },
  };
}

// --- stations ----------------------------------------------------------------------

/** The stations of Board-Library/00-Board-Geometry-Standard §3 (distances in cm). */
export const STANDARD_STATIONS: readonly {
  id: string;
  from: 'tail' | 'nose' | 'center';
  distanceCm: number;
}[] = [
  { id: 'T0', from: 'tail', distanceCm: 0 },
  { id: 'T3', from: 'tail', distanceCm: 3 * INCH },
  { id: 'T6', from: 'tail', distanceCm: 6 * INCH },
  { id: 'T12', from: 'tail', distanceCm: 12 * INCH },
  { id: 'T24', from: 'tail', distanceCm: 24 * INCH },
  { id: 'C', from: 'center', distanceCm: 0 },
  { id: 'N24', from: 'nose', distanceCm: 24 * INCH },
  { id: 'N12', from: 'nose', distanceCm: 12 * INCH },
  { id: 'N6', from: 'nose', distanceCm: 6 * INCH },
  { id: 'N0', from: 'nose', distanceCm: 0 },
];

export interface StationRow {
  readonly id: string;
  readonly definition: string;
  readonly xFromTailCm: number;
  readonly xFromNoseCm: number;
  readonly inRange: boolean;
  readonly note?: string;
  readonly overlapsWith: readonly string[];
  readonly widthSource?: string;
  /** Where the values were sampled, when that differs from xFromTailCm (tips only). */
  readonly sampledAtFromTailCm?: number;
  readonly fullWidthCm?: number;
  /** Width of the swallow notch at this station (0 outside it). */
  readonly notchWidthCm?: number;
  readonly thicknessCm?: number;
  readonly deckHeightCm?: number;
  readonly stringerRockerCm?: number;
  readonly stringerRockerAboveLowestCm?: number;
  readonly imperial?: {
    readonly fullWidth: ImperialLength;
    readonly thickness: ImperialLength;
    readonly stringerRocker: ImperialLength;
    readonly stringerRockerAboveLowest: ImperialLength;
    readonly xFromTail: ImperialLength;
  };
}

/**
 * Full width at a tip from the outline's own knots there (e.g. the spread of a
 * swallow's two points, or a blunt nose), or null when no knot sits on the tip.
 * Exactly at a tip the sampled outline is degenerate, so the knots are the honest
 * answer.
 */
function tipWidthFromKnots(board: BezierBoard, xTip: number): number | null {
  let best: number | null = null;
  for (const k of board.outline.knots) {
    if (Math.abs(k.end.x - xTip) < 1e-6 && (best === null || k.end.y > best)) best = k.end.y;
  }
  return best === null ? null : 2 * best;
}

export function stationProfile(
  board: BezierBoard,
  extra: readonly { id: string; definition: string; xFromTailCm: number }[],
  stringerLowestHeight: number,
): StationRow[] {
  const length = getLength(board);
  const rows = [
    ...STANDARD_STATIONS.map((s) => ({
      id: s.id,
      definition:
        s.from === 'center'
          ? 'L/2'
          : `${(s.distanceCm / INCH).toFixed(0)}" (${s.distanceCm.toFixed(2)} cm) from the ${s.from}`,
      xFromTailCm:
        s.from === 'tail' ? s.distanceCm : s.from === 'nose' ? length - s.distanceCm : length / 2,
      side: s.from,
    })),
    ...extra.map((e) => ({ ...e, side: 'derived' as const })),
  ];
  const out = rows.map((r) => {
    const x = r.xFromTailCm;
    const inRange = x >= -1e-9 && x <= length + 1e-9;
    const notes: string[] = [];
    if (!inRange) notes.push('beyond the board at this length: not measured');
    // A tail-based station past the centre, or a nose-based one before it: on a short board
    // the two families of stations cross.
    if (inRange && r.side === 'tail' && x > length / 2 + 1e-9)
      notes.push('tail station lies past the centre on this length');
    if (inRange && r.side === 'nose' && x < length / 2 - 1e-9)
      notes.push('nose station lies before the centre on this length');
    const base = {
      id: r.id,
      definition: r.definition,
      xFromTailCm: x,
      xFromNoseCm: length - x,
      inRange,
      ...(notes.length ? { note: notes.join('; ') } : {}),
    };
    if (!inRange) return base;
    // At the very tip the outline and the deck end-wall are degenerate (a swallow's
    // tips, a nose point, a vertical tail wall): sample just inside, as the Specs panel does.
    let xc = Math.max(0, Math.min(length, x));
    if (xc < TAIL_TIP_INSET_CM) xc = TAIL_TIP_INSET_CM;
    if (xc > length - NOSE_TIP_INSET_CM) xc = length - NOSE_TIP_INSET_CM;
    const inset = xc !== x;
    const { yIn, yOut } = widthBoundsAt(board, xc);
    const atTip = x <= 1e-9 || x >= length - 1e-9;
    const tipWidth = atTip ? tipWidthFromKnots(board, x <= 1e-9 ? 0 : length) : null;
    const fullWidth = tipWidth ?? 2 * yOut;
    const rocker = getRockerAtPos(board, xc);
    const thickness = getThicknessAtPos(board, xc);
    const rel = rocker - stringerLowestHeight;
    return {
      ...base,
      ...(inset ? { sampledAtFromTailCm: xc } : {}),
      fullWidthCm: fullWidth,
      ...(tipWidth !== null ? { widthSource: 'outline knot(s) on the tip' } : {}),
      ...(atTip ? {} : { notchWidthCm: 2 * Math.max(0, yIn) }),
      thicknessCm: thickness,
      deckHeightCm: getDeckAtPos(board, xc),
      stringerRockerCm: rocker,
      stringerRockerAboveLowestCm: rel,
      imperial: {
        fullWidth: imperialLength(fullWidth),
        thickness: imperialLength(thickness),
        stringerRocker: imperialLength(rocker),
        stringerRockerAboveLowest: imperialLength(rel),
        xFromTail: imperialLength(x, true),
      },
    };
  });
  out.sort((a, b) => a.xFromTailCm - b.xFromTailCm);
  return out.map((row) => ({
    ...row,
    overlapsWith: out
      .filter((o) => o !== row && Math.abs(o.xFromTailCm - row.xFromTailCm) < STATION_OVERLAP_CM)
      .map((o) => o.id),
  }));
}

// --- the report --------------------------------------------------------------------

const countKnots = (splines: readonly Spline[]) => {
  let knots = 0;
  let locked = 0;
  let other = 0;
  for (const s of splines) {
    for (const k of s.knots) {
      knots += 1;
      if (k.lock) locked += 1;
      if (k.other) other += 1;
    }
  }
  return { knots, locked, other };
};

export interface EnvelopeArea {
  readonly valueCm2: number;
  readonly valueSqIn: number;
  readonly method: string;
  readonly includes: string;
  readonly mesh: { lengthSteps: number; ringSteps: number; triangles: number };
  readonly fineMeshValueCm2: number;
  readonly fineMesh: { lengthSteps: number; ringSteps: number; triangles: number };
  /** |fine − default| / fine. */
  readonly relativeDifferenceToFineMesh: number;
  readonly interpretation: string;
}

export type BoardMetrics = ReturnType<typeof computeBoardMetrics>;

/** Every metric of `board`, read-only. Throws only on a board with no length. */
export function computeBoardMetrics(board: BezierBoard, refPoints: RefPoints = []) {
  const length = getLength(board);
  if (!Number.isFinite(length) || length <= 0) throw new Error('Board has no length');
  const s = selectSpecs(board);
  const volumeCm3 = getVolume(board);

  const mesh = tessellateBoard(board, ENVELOPE_MESH);
  const fine = tessellateBoard(board, ENVELOPE_MESH_FINE);
  const envelope = meshSurfaceArea(mesh);
  const envelopeFine = meshSurfaceArea(fine);

  const sections = board.crossSections.map((c) => c.spline);
  const counts = countKnots([board.outline, board.bottom, board.deck, ...sections]);

  const low = stringerLowestPoint(board);
  const rel = (cm: number) => cm - low.heightCm;
  const bottomLow = bottomLowestPoint(board, fine, low.heightCm);

  const coefficientBox = length * s.maxWidth * s.maxThickness;

  const stations = stationProfile(
    board,
    [
      { id: 'WP', definition: 'wide point (max width)', xFromTailCm: s.maxWidthPos },
      { id: 'MAXT', definition: 'max thickness', xFromTailCm: s.maxThicknessPos },
      {
        id: 'LOW',
        definition: 'lowest point of the stringer rocker',
        xFromTailCm: low.xFromTailCm,
      },
    ],
    low.heightCm,
  );

  const noseTip = getRockerAtPos(board, length);
  const tailTip = getRockerAtPos(board, 0);

  return {
    units: {
      length: 'cm',
      area: 'cm²',
      volume: 'L (liters)',
      positions: 'cm from the tail tip (x = 0) along the length axis',
      imperial:
        'in, sq in, cu in; display strings use OpenShaper’s formatter (fractions truncated down to 1/16")',
    },
    conventions: {
      rockerMax:
        'stringerRocker.maxCm is the highest point of the whole stringer rocker, as the Specs panel shows it (every bottom segment); maxOverWholeCurveCm is the same value, kept for compatibility; legacyScanCm is the old BoardCAD value that skipped the last segment',
      rocker:
        'stringer rocker. "…Cm" = absolute height of the bottom curve above its own zero; "…AboveLowestCm" = height above the lowest point of the stringer',
      '12in': `${FOOT_CM} cm in from the tip`,
      tipInset: `tip values (rocker in the Specs panel, and every station at a tip) are sampled just inside the tip: ${TAIL_TIP_INSET_CM} cm from the tail, ${NOSE_TIP_INSET_CM} cm from the nose; the exact tip rocker is also given`,
      planformArea:
        'outline projected on the deck plane (2 × half-width integrated over length); a swallow notch is excluded',
      envelopeArea: 'whole closed 3D surface from the triangle mesh; approximate',
      volumeCentroid:
        'geometric centroid of the board volume (uniform density). Not the physical centre of gravity, which also depends on glassing, fins, plugs and density variations',
    },
    lengthCm: length,
    lengthOverBottomCurveCm: s.lengthOverCurve,
    width: {
      maxCm: s.maxWidth,
      maxPosFromTailCm: s.maxWidthPos,
      widePointOffsetFromCenterCm: s.maxWidthPos - length / 2,
      atCenterCm: s.centerWidth,
      at12inFromNoseCm: s.noseWidth,
      at12inFromTailCm: s.tailWidth,
    },
    thickness: {
      atCenterCm: getThickness(board),
      maxCm: s.maxThickness,
      maxPosFromTailCm: s.maxThicknessPos,
      at12inFromNoseCm: s.noseThickness,
      at12inFromTailCm: s.tailThickness,
    },
    stringerRocker: {
      /** Highest point of the whole stringer rocker (the Specs panel value). */
      maxCm: s.maxRocker,
      /** Legacy BoardCAD scan (every bottom segment but the last); for comparison only. */
      legacyScanCm: getLegacyMaxRocker(board),
      /** Highest point of the whole stringer rocker (every segment). */
      maxOverWholeCurveCm: Math.max(noseTip, tailTip, s.maxRocker),
      noseTipCm: noseTip,
      tailTipCm: tailTip,
      noseTipInsetCm: s.noseRocker,
      tailTipInsetCm: s.tailRocker,
      at12inFromNoseCm: s.noseRocker1,
      at24inFromNoseCm: s.noseRocker2,
      at12inFromTailCm: s.tailRocker1,
      at24inFromTailCm: s.tailRocker2,
      lowestPoint: low,
      aboveLowest: {
        noseTipCm: rel(noseTip),
        tailTipCm: rel(tailTip),
        at12inFromNoseCm: rel(s.noseRocker1),
        at24inFromNoseCm: rel(s.noseRocker2),
        at12inFromTailCm: rel(s.tailRocker1),
        at24inFromTailCm: rel(s.tailRocker2),
      },
    },
    bottomSurfaceLowestPoint: bottomLow,
    volumeL: volumeCm3 / 1000,
    volumeCoefficient: {
      value: volumeCm3 / coefficientBox,
      formula:
        'V / (L × max width × max thickness), all in cm (dimensionless, so unit-independent)',
      boxVolumeL: coefficientBox / 1000,
      use: 'for comparing boards; not a measure of shape quality',
    },
    volumeCentroidFromTailCm: s.centerOfMass,
    /** @deprecated same value as volumeCentroidFromTailCm; kept for compatibility. */
    centerOfMassFromTailCm: s.centerOfMass,
    planformAreaCm2: s.area,
    envelopeArea: {
      valueCm2: envelope,
      valueSqIn: envelope / SQ_INCH_CM2,
      method: 'triangle mesh (same tessellation as the 3D view and STL export)',
      includes: 'deck, bottom, rails, swallow notch walls and blunt end faces; fins excluded',
      mesh: { ...ENVELOPE_MESH, triangles: mesh.indices.length / 3 },
      fineMeshValueCm2: envelopeFine,
      fineMesh: { ...ENVELOPE_MESH_FINE, triangles: fine.indices.length / 3 },
      relativeDifferenceToFineMesh:
        envelopeFine > 0 ? Math.abs(envelopeFine - envelope) / envelopeFine : NaN,
      interpretation:
        'The difference between the two meshes indicates convergence of the calculation; it is not a proof of absolute accuracy.',
    } satisfies EnvelopeArea,
    imperial: {
      length: imperialLength(length, true),
      lengthOverBottomCurve: imperialLength(s.lengthOverCurve, true),
      maxWidth: imperialLength(s.maxWidth),
      maxWidthPosFromTail: imperialLength(s.maxWidthPos, true),
      widePointOffsetFromCenter: imperialLength(s.maxWidthPos - length / 2),
      centerThickness: imperialLength(getThickness(board)),
      maxThickness: imperialLength(s.maxThickness),
      noseRockerAboveLowest: imperialLength(rel(noseTip)),
      tailRockerAboveLowest: imperialLength(rel(tailTip)),
      volumeCuIn: volumeCm3 / CUBIC_INCH_CM3,
      planformAreaSqIn: s.area / SQ_INCH_CM2,
      envelopeAreaSqIn: envelope / SQ_INCH_CM2,
      volumeCentroidFromTail: imperialLength(s.centerOfMass, true),
    },
    stations,
    structure: {
      interpolationType: board.interpolationType,
      hasTailCutout: hasTailCutout(board.outline),
      crossSections: board.crossSections.length,
      knots: counts.knots,
      lockedKnots: counts.locked,
      otherFlagKnots: counts.other,
      referencePoints: refPoints.length,
      fins: board.fins.fins.length,
      finSetup: board.fins.setup,
    },
  };
}

export { NOSE_TIP_INSET_CM, TAIL_TIP_INSET_CM };
