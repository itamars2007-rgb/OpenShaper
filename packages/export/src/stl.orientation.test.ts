// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The exported STL must be a closed, consistently oriented solid with outward-facing
 * triangles: a CAM tool or slicer that reads the winding (or computes volume from it)
 * otherwise sees the board inside out. Checked on the file's own bytes, for both
 * export paths — the mirror loft (ordinary outlines) and the kernel cutout mesh
 * (swallow / fish tails) — and for blunt as well as pointed ends.
 */
import {
  board,
  crossSection,
  getVolume,
  hasTailCutout,
  knot,
  splineFromKnots,
  vec2,
  type BezierBoard,
  type Spline,
} from '@openshaper/kernel';
import { describe, expect, it } from 'vitest';
import { makeTestBoard } from './fixture.test-helper';
import { exportStl } from './stl';

/** Straight-segment spline through the points (handles at the chord thirds). */
const polyline = (pts: readonly [number, number][]): Spline =>
  splineFromKnots(
    pts.map(([x, y], i) => {
      const [px, py] = pts[i - 1] ?? pts[i]!;
      const [nx, ny] = pts[i + 1] ?? pts[i]!;
      return knot(
        vec2(x, y),
        vec2(x + (px - x) / 3, y + (py - y) / 3),
        vec2(x + (nx - x) / 3, y + (ny - y) / 3),
      );
    }),
  );

/** Blunt ends: constant half-width, rectangular sections (the caps carry real area). */
const boxBoard = (): BezierBoard => {
  const rect = (pos: number) =>
    crossSection(
      pos,
      polyline([
        [0, 0],
        [20, 0],
        [20, 5],
        [0, 5],
      ]),
    );
  return board(
    polyline([
      [0, 20],
      [100, 20],
    ]),
    polyline([
      [0, 0],
      [100, 0],
    ]),
    polyline([
      [0, 5],
      [100, 5],
    ]),
    [rect(0), rect(50), rect(100)],
    'controlPoint',
  );
};

/** The test board with a swallow outline, so the export takes the kernel cutout path. */
const swallowBoard = (): BezierBoard => {
  const b = makeTestBoard();
  const third = (ax: number, ay: number, bx: number, by: number) =>
    vec2(ax + (bx - ax) / 3, ay + (by - ay) / 3);
  const outline = splineFromKnots([
    knot(vec2(10, 0), vec2(10, 0), third(10, 0, 0, 12), false),
    knot(vec2(0, 12), third(0, 12, 10, 0), third(0, 12, 50, 25), false),
    knot(vec2(50, 25), third(50, 25, 0, 12), third(50, 25, 100, 0), false),
    knot(vec2(100, 0), third(100, 0, 50, 25), vec2(100, 0), false),
  ]);
  return board(outline, b.bottom, b.deck, b.crossSections, b.interpolationType, b.fins);
};

interface StlReport {
  facets: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  inconsistentEdges: number;
  signedVolumeCm3: number;
  normalsDisagreeingWithWinding: number;
}

/** Weld at 0.001 cm, then count edge uses and their direction; signed volume by divergence. */
const inspect = (bytes: Uint8Array): StlReport => {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const facets = dv.getUint32(80, true);
  const ids = new Map<string, number>();
  const id = (x: number, y: number, z: number): number => {
    const k = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let v = ids.get(k);
    if (v === undefined) ids.set(k, (v = ids.size));
    return v;
  };
  const edges = new Map<string, { count: number; balance: number }>();
  let volume = 0;
  let disagree = 0;
  for (let i = 0; i < facets; i++) {
    const o = 84 + i * 50;
    const f = (k: number) => dv.getFloat32(o + k * 4, true);
    const [nx, ny, nz] = [f(0), f(1), f(2)];
    const p = [0, 1, 2].map((v) => [f(3 + v * 3), f(4 + v * 3), f(5 + v * 3)] as const);
    const a = p[0]!;
    const b = p[1]!;
    const c = p[2]!;
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const w = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const cr = [
      u[1]! * w[2]! - u[2]! * w[1]!,
      u[2]! * w[0]! - u[0]! * w[2]!,
      u[0]! * w[1]! - u[1]! * w[0]!,
    ];
    volume += (a[0]! * cr[0]! + a[1]! * cr[1]! + a[2]! * cr[2]!) / 6;
    if (Math.hypot(cr[0]!, cr[1]!, cr[2]!) > 1e-12 && nx * cr[0]! + ny * cr[1]! + nz * cr[2]! <= 0)
      disagree++;
    const vs = p.map(([x, y, z]) => id(x, y, z));
    for (let e = 0; e < 3; e++) {
      const s = vs[e]!;
      const t = vs[(e + 1) % 3]!;
      if (s === t) continue;
      const k = s < t ? `${s}:${t}` : `${t}:${s}`;
      const r = edges.get(k) ?? { count: 0, balance: 0 };
      r.count++;
      r.balance += s < t ? 1 : -1;
      edges.set(k, r);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let inconsistentEdges = 0;
  for (const e of edges.values()) {
    if (e.count === 1) boundaryEdges++;
    else if (e.count > 2) nonManifoldEdges++;
    else if (e.balance !== 0) inconsistentEdges++;
  }
  return {
    facets,
    boundaryEdges,
    nonManifoldEdges,
    inconsistentEdges,
    signedVolumeCm3: volume,
    normalsDisagreeingWithWinding: disagree,
  };
};

const cases: { name: string; make: () => BezierBoard; cutout: boolean }[] = [
  { name: 'pointed ends (mirror loft)', make: makeTestBoard, cutout: false },
  { name: 'blunt ends (mirror loft)', make: boxBoard, cutout: false },
  { name: 'swallow tail (kernel cutout mesh)', make: swallowBoard, cutout: true },
];

describe('exportStl: closed, outward-facing solid', () => {
  for (const { name, make, cutout } of cases) {
    describe(name, () => {
      const b = make();
      const report = inspect(exportStl(b, { includeFins: false, targetFaceSize: 1 }));

      it('takes the expected export path', () => {
        expect(hasTailCutout(b.outline)).toBe(cutout);
      });

      it('is closed and manifold', () => {
        expect(report.facets).toBeGreaterThan(0);
        expect(report.boundaryEdges).toBe(0);
        expect(report.nonManifoldEdges).toBe(0);
      });

      it('is consistently oriented', () => {
        expect(report.inconsistentEdges).toBe(0);
      });

      it('faces outward: positive volume within 1% of the kernel volume', () => {
        const kernel = getVolume(b);
        expect(report.signedVolumeCm3).toBeGreaterThan(0);
        expect(Math.abs(report.signedVolumeCm3 - kernel) / kernel).toBeLessThan(0.01);
      });

      it('stores each facet normal on the side its winding faces', () => {
        expect(report.normalsDisagreeingWithWinding).toBe(0);
      });
    });
  }
});
