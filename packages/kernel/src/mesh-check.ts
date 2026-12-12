// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Structural checks on a triangle mesh: is it a closed, manifold, consistently and
 * outward-oriented solid, and does it cross itself? Pure and allocation-light; used by
 * board validation on the display mesh and on the exported STL.
 *
 * Triangles come as a flat `Float64Array` of 9 numbers per triangle (three xyz
 * vertices), so indexed meshes and triangle soups (STL) go through the same code.
 * Vertices are welded by position (`weldCm`) before edges are counted — an indexed
 * mesh can duplicate a vertex along a seam, and an STL has no indices at all.
 *
 * Self-intersection is best effort: a hit is a real crossing (an edge passing
 * through the interior of a non-adjacent triangle), but finding none is not a proof,
 * and the search stops at a time budget.
 */
import type { BoardMesh } from './tessellate';

/** Flat triangle list: 9 numbers (x0 y0 z0 x1 y1 z1 x2 y2 z2) per triangle. */
export type TriangleList = Float64Array;

export const trianglesFromMesh = (mesh: BoardMesh): TriangleList => {
  const { positions, indices } = mesh;
  const out = new Float64Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]! * 3;
    out[i * 3] = positions[v]!;
    out[i * 3 + 1] = positions[v + 1]!;
    out[i * 3 + 2] = positions[v + 2]!;
  }
  return out;
};

export interface MeshShellReport {
  readonly triangles: number;
  /** Edges used by exactly one triangle (holes). */
  readonly boundaryEdges: number;
  /** Edges used by more than two triangles. */
  readonly nonManifoldEdges: number;
  /** Edges used twice in the same direction (neighbouring faces disagree on orientation). */
  readonly inconsistentEdges: number;
  /** Triangles whose vertices weld together (zero-length edge). */
  readonly collapsedTriangles: number;
  /** Triangles with area below `degenerateAreaCm2`. */
  readonly degenerateTriangles: number;
  readonly minAreaCm2: number;
  /** Divergence-theorem volume, cm³: positive when the faces point outward. */
  readonly signedVolumeCm3: number;
  readonly bounds: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
}

export interface MeshCheckReport {
  readonly triangles: number;
  readonly weldedVertices: number;
  readonly weldCm: number;
  /** Connected components, largest first. */
  readonly shells: readonly MeshShellReport[];
}

export interface MeshCheckOptions {
  /** Vertex weld distance (cm). Default 0.001. */
  readonly weldCm?: number;
  /** Area below which a triangle counts as degenerate (cm²). Default 1e-8. */
  readonly degenerateAreaCm2?: number;
}

export const checkMesh = (tris: TriangleList, opts: MeshCheckOptions = {}): MeshCheckReport => {
  const weld = opts.weldCm ?? 0.001;
  const degenerateArea = opts.degenerateAreaCm2 ?? 1e-8;
  const n = Math.floor(tris.length / 9);

  // Weld vertices by quantised position.
  const ids = new Int32Array(n * 3);
  const map = new Map<string, number>();
  for (let v = 0; v < n * 3; v++) {
    const key = `${Math.round(tris[v * 3]! / weld)},${Math.round(tris[v * 3 + 1]! / weld)},${Math.round(tris[v * 3 + 2]! / weld)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = map.size;
      map.set(key, id);
    }
    ids[v] = id;
  }

  // Shells: union-find over welded vertices.
  const parent = new Int32Array(map.size);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  for (let t = 0; t < n; t++) {
    const a = find(ids[t * 3]!);
    parent[find(ids[t * 3 + 1]!)] = a;
    parent[find(ids[t * 3 + 2]!)] = a;
  }

  interface Acc {
    triangles: number;
    collapsed: number;
    degenerate: number;
    minArea: number;
    volume: number;
    edges: Map<number, { count: number; balance: number }>;
    min: [number, number, number];
    max: [number, number, number];
  }
  const shells = new Map<number, Acc>();
  const nv = map.size;
  for (let t = 0; t < n; t++) {
    const a = ids[t * 3]!;
    const b = ids[t * 3 + 1]!;
    const c = ids[t * 3 + 2]!;
    const root = find(a);
    let s = shells.get(root);
    if (!s) {
      s = {
        triangles: 0,
        collapsed: 0,
        degenerate: 0,
        minArea: Infinity,
        volume: 0,
        edges: new Map(),
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity],
      };
      shells.set(root, s);
    }
    s.triangles++;
    const o = t * 9;
    for (let k = 0; k < 9; k++) {
      const axis = k % 3;
      const val = tris[o + k]!;
      if (val < s.min[axis]!) s.min[axis] = val;
      if (val > s.max[axis]!) s.max[axis] = val;
    }
    const ax = tris[o]!,
      ay = tris[o + 1]!,
      az = tris[o + 2]!;
    const ux = tris[o + 3]! - ax,
      uy = tris[o + 4]! - ay,
      uz = tris[o + 5]! - az;
    const vx = tris[o + 6]! - ax,
      vy = tris[o + 7]! - ay,
      vz = tris[o + 8]! - az;
    const cx = uy * vz - uz * vy,
      cy = uz * vx - ux * vz,
      cz = ux * vy - uy * vx;
    const area = Math.hypot(cx, cy, cz) / 2;
    if (area < s.minArea) s.minArea = area;
    if (area < degenerateArea) s.degenerate++;
    s.volume += (ax * cx + ay * cy + az * cz) / 6;
    if (a === b || b === c || a === c) {
      s.collapsed++;
      continue;
    }
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = p < q ? p * nv + q : q * nv + p;
      const e = s.edges.get(key);
      if (e) {
        e.count++;
        e.balance += p < q ? 1 : -1;
      } else s.edges.set(key, { count: 1, balance: p < q ? 1 : -1 });
    }
  }

  const reports: MeshShellReport[] = [];
  for (const s of shells.values()) {
    let boundaryEdges = 0,
      nonManifoldEdges = 0,
      inconsistentEdges = 0;
    for (const e of s.edges.values()) {
      if (e.count === 1) boundaryEdges++;
      else if (e.count > 2) nonManifoldEdges++;
      else if (e.balance !== 0) inconsistentEdges++;
    }
    reports.push({
      triangles: s.triangles,
      boundaryEdges,
      nonManifoldEdges,
      inconsistentEdges,
      collapsedTriangles: s.collapsed,
      degenerateTriangles: s.degenerate,
      minAreaCm2: s.minArea,
      signedVolumeCm3: s.volume,
      bounds: { min: s.min, max: s.max },
    });
  }
  reports.sort((p, q) => q.triangles - p.triangles);
  return { triangles: n, weldedVertices: map.size, weldCm: weld, shells: reports };
};

export interface SelfIntersectionReport {
  /** `complete`: every candidate pair was tested; `budget`: stopped at the time budget. */
  readonly status: 'complete' | 'budget';
  readonly intersectingPairs: number;
  /** A few intersection locations (first vertex of the crossed triangle), cm. */
  readonly sample: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  readonly timeMs: number;
}

/**
 * Best-effort self-intersection search: each triangle edge is tested against the
 * interior of every non-adjacent triangle sharing a grid cell. Triangles that share a
 * vertex (within `weldCm`) are neighbours and never count as crossing.
 */
export const findSelfIntersections = (
  tris: TriangleList,
  opts: { readonly budgetMs?: number; readonly weldCm?: number; readonly maxPairs?: number } = {},
): SelfIntersectionReport => {
  const budget = opts.budgetMs ?? 1500;
  const weld = opts.weldCm ?? 0.001;
  const maxPairs = opts.maxPairs ?? 1000;
  const start = performance.now();
  const n = Math.floor(tris.length / 9);
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let v = 0; v < n * 3; v++) {
    const x = tris[v * 3]!,
      y = tris[v * 3 + 1]!,
      z = tris[v * 3 + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const volume = (maxX - minX + 1e-9) * (maxY - minY + 1e-9) * (maxZ - minZ + 1e-9);
  const cell = Math.max(0.05, Math.cbrt(volume / Math.max(1, n)) * 2);
  const ci = (v: number, lo: number) => Math.floor((v - lo) / cell);
  const grid = new Map<string, number[]>();
  for (let t = 0; t < n; t++) {
    const o = t * 9;
    const x0 = ci(Math.min(tris[o]!, tris[o + 3]!, tris[o + 6]!), minX),
      x1 = ci(Math.max(tris[o]!, tris[o + 3]!, tris[o + 6]!), minX);
    const y0 = ci(Math.min(tris[o + 1]!, tris[o + 4]!, tris[o + 7]!), minY),
      y1 = ci(Math.max(tris[o + 1]!, tris[o + 4]!, tris[o + 7]!), minY);
    const z0 = ci(Math.min(tris[o + 2]!, tris[o + 5]!, tris[o + 8]!), minZ),
      z1 = ci(Math.max(tris[o + 2]!, tris[o + 5]!, tris[o + 8]!), minZ);
    for (let a = x0; a <= x1; a++)
      for (let b = y0; b <= y1; b++)
        for (let c = z0; c <= z1; c++) {
          const k = `${a},${b},${c}`;
          const list = grid.get(k);
          if (list) list.push(t);
          else grid.set(k, [t]);
        }
  }

  const near = (i: number, vi: number, j: number, vj: number): boolean => {
    const a = i * 9 + vi * 3,
      b = j * 9 + vj * 3;
    return (
      Math.abs(tris[a]! - tris[b]!) <= weld &&
      Math.abs(tris[a + 1]! - tris[b + 1]!) <= weld &&
      Math.abs(tris[a + 2]! - tris[b + 2]!) <= weld
    );
  };
  const adjacent = (i: number, j: number): boolean => {
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (near(i, a, j, b)) return true;
    return false;
  };
  const EPS = 1e-7;
  // Segment p→q against the strict interior of triangle j (Möller–Trumbore).
  const crosses = (
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    j: number,
  ): boolean => {
    const o = j * 9;
    const e1x = tris[o + 3]! - tris[o]!,
      e1y = tris[o + 4]! - tris[o + 1]!,
      e1z = tris[o + 5]! - tris[o + 2]!;
    const e2x = tris[o + 6]! - tris[o]!,
      e2y = tris[o + 7]! - tris[o + 1]!,
      e2z = tris[o + 8]! - tris[o + 2]!;
    const dx = qx - px,
      dy = qy - py,
      dz = qz - pz;
    const hx = dy * e2z - dz * e2y,
      hy = dz * e2x - dx * e2z,
      hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-12) return false;
    const f = 1 / det;
    const sx = px - tris[o]!,
      sy = py - tris[o + 1]!,
      sz = pz - tris[o + 2]!;
    const u = f * (sx * hx + sy * hy + sz * hz);
    if (u <= EPS || u >= 1 - EPS) return false;
    const rx = sy * e1z - sz * e1y,
      ry = sz * e1x - sx * e1z,
      rz = sx * e1y - sy * e1x;
    const v = f * (dx * rx + dy * ry + dz * rz);
    if (v <= EPS || u + v >= 1 - EPS) return false;
    const s = f * (e2x * rx + e2y * ry + e2z * rz);
    return s > EPS && s < 1 - EPS;
  };
  const edgeOfCrosses = (i: number, j: number): boolean => {
    const o = i * 9;
    for (let e = 0; e < 3; e++) {
      const a = o + e * 3,
        b = o + ((e + 1) % 3) * 3;
      if (crosses(tris[a]!, tris[a + 1]!, tris[a + 2]!, tris[b]!, tris[b + 1]!, tris[b + 2]!, j))
        return true;
    }
    return false;
  };

  const found = new Set<number>();
  const sample: { x: number; y: number; z: number }[] = [];
  let status: SelfIntersectionReport['status'] = 'complete';
  let cells = 0;
  outer: for (const list of grid.values()) {
    if ((++cells & 63) === 0 && performance.now() - start > budget) {
      status = 'budget';
      break;
    }
    for (let p = 0; p < list.length; p++)
      for (let q = p + 1; q < list.length; q++) {
        const i = list[p]!,
          j = list[q]!;
        const key = i < j ? i * n + j : j * n + i;
        if (found.has(key) || adjacent(i, j)) continue;
        if (edgeOfCrosses(i, j) || edgeOfCrosses(j, i)) {
          found.add(key);
          if (sample.length < 5)
            sample.push({ x: tris[j * 9]!, y: tris[j * 9 + 1]!, z: tris[j * 9 + 2]! });
          if (found.size >= maxPairs) break outer;
        }
      }
  }
  return {
    status,
    intersectingPairs: found.size,
    sample,
    timeMs: Math.round(performance.now() - start),
  };
};
