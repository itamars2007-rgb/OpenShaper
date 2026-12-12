// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  checkMesh,
  findSelfIntersections,
  trianglesFromMesh,
  type TriangleList,
} from './mesh-check';
import { tessellateBoard } from './tessellate';
import { boxBoard, curvyBoard } from './test-support/synthetic-boards';
import { getVolume } from './board';

type V = readonly [number, number, number];

/** Outward-wound tetrahedron (volume = 1/6 · s³) with its corner at `o`. */
const tetra = (o: V = [0, 0, 0], s = 1): V[][] => {
  const [x, y, z] = o;
  const a: V = [x, y, z],
    b: V = [x + s, y, z],
    c: V = [x, y + s, z],
    d: V = [x, y, z + s];
  return [
    [a, c, b],
    [a, b, d],
    [a, d, c],
    [b, c, d],
  ];
};
const pack = (faces: readonly (readonly V[])[]): TriangleList =>
  new Float64Array(faces.flatMap((f) => f.flatMap((v) => [...v])));
const flip = (f: readonly V[]): V[] => [f[0]!, f[2]!, f[1]!];

describe('checkMesh', () => {
  it('a closed outward tetrahedron is clean, one shell, positive volume', () => {
    const r = checkMesh(pack(tetra()));
    expect(r.shells).toHaveLength(1);
    const s = r.shells[0]!;
    expect([
      s.boundaryEdges,
      s.nonManifoldEdges,
      s.inconsistentEdges,
      s.collapsedTriangles,
      s.degenerateTriangles,
    ]).toEqual([0, 0, 0, 0, 0]);
    expect(s.signedVolumeCm3).toBeCloseTo(1 / 6, 12);
  });

  it('an inside-out tetrahedron has negative volume but consistent edges', () => {
    const s = checkMesh(pack(tetra().map(flip))).shells[0]!;
    expect(s.signedVolumeCm3).toBeCloseTo(-1 / 6, 12);
    expect(s.inconsistentEdges).toBe(0);
  });

  it('one flipped face makes its three edges inconsistent', () => {
    const f = tetra();
    f[3] = flip(f[3]!);
    expect(checkMesh(pack(f)).shells[0]!.inconsistentEdges).toBe(3);
  });

  it('a missing face leaves three boundary edges', () => {
    expect(checkMesh(pack(tetra().slice(0, 3))).shells[0]!.boundaryEdges).toBe(3);
  });

  it('a fin-like extra triangle on an edge makes it non-manifold', () => {
    const f = tetra();
    f.push([
      [0, 0, 0],
      [1, 0, 0],
      [0.5, -1, 0.5],
    ]);
    expect(checkMesh(pack(f)).shells[0]!.nonManifoldEdges).toBeGreaterThan(0);
  });

  it('counts zero-area and collapsed triangles', () => {
    const f = tetra();
    f.push([
      [2, 0, 0],
      [3, 0, 0],
      [4, 0, 0],
    ]); // collinear: zero area
    f.push([
      [5, 0, 0],
      [5, 0, 0],
      [6, 1, 0],
    ]); // two vertices weld
    const r = checkMesh(pack(f));
    const degenerate = r.shells.reduce((n, s) => n + s.degenerateTriangles, 0);
    const collapsed = r.shells.reduce((n, s) => n + s.collapsedTriangles, 0);
    expect(degenerate).toBe(2);
    expect(collapsed).toBe(1);
  });

  it('separates disjoint parts into shells, largest first', () => {
    const r = checkMesh(pack([...tetra([0, 0, 0]), ...tetra([10, 0, 0], 2), ...tetra([20, 0, 0])]));
    expect(r.shells).toHaveLength(3);
    expect(r.shells.every((s) => s.boundaryEdges === 0 && s.signedVolumeCm3 > 0)).toBe(true);
  });

  it('welds seam duplicates within weldCm, not beyond', () => {
    const f = tetra();
    const nudged = f.map((face, i) =>
      i === 3 ? face.map(([x, y, z]) => [x + 0.0004, y, z] as V) : face,
    );
    expect(checkMesh(pack(nudged), { weldCm: 0.001 }).shells[0]!.boundaryEdges).toBe(0);
    expect(
      checkMesh(pack(nudged), { weldCm: 0.0001 }).shells.reduce((n, s) => n + s.boundaryEdges, 0),
    ).toBeGreaterThan(0);
  });

  for (const [name, board] of [
    ['box', boxBoard()],
    ['curvy', curvyBoard()],
  ] as const) {
    it(`the kernel mesh of a ${name} board is a clean outward solid`, () => {
      const r = checkMesh(
        trianglesFromMesh(tessellateBoard(board, { lengthSteps: 60, ringSteps: 24 })),
      );
      expect(r.shells).toHaveLength(1);
      const s = r.shells[0]!;
      expect([s.boundaryEdges, s.nonManifoldEdges, s.inconsistentEdges]).toEqual([0, 0, 0]);
      expect(Math.abs(s.signedVolumeCm3 - getVolume(board)) / getVolume(board)).toBeLessThan(0.02);
    });
  }
});

describe('findSelfIntersections', () => {
  it('finds none on a clean solid and finishes', () => {
    const r = findSelfIntersections(
      trianglesFromMesh(tessellateBoard(curvyBoard(), { lengthSteps: 60, ringSteps: 24 })),
    );
    expect(r.status).toBe('complete');
    expect(r.intersectingPairs).toBe(0);
  });

  it('finds two interpenetrating tetrahedra', () => {
    const r = findSelfIntersections(pack([...tetra([0, 0, 0], 1), ...tetra([0.2, 0.2, 0.2], 1)]));
    expect(r.intersectingPairs).toBeGreaterThan(0);
    expect(r.sample.length).toBeGreaterThan(0);
  });

  it('does not count triangles that only touch at a shared vertex or edge', () => {
    expect(findSelfIntersections(pack(tetra())).intersectingPairs).toBe(0);
  });

  it('stops at the time budget', () => {
    const r = findSelfIntersections(
      trianglesFromMesh(tessellateBoard(curvyBoard(), { lengthSteps: 400, ringSteps: 200 })),
      { budgetMs: 0 },
    );
    expect(r.status).toBe('budget');
  });
});
