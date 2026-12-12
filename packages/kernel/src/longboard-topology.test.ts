import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type BezierBoard } from './board';
import { tessellateBoard } from './tessellate';

const b = JSON.parse(
  readFileSync(
    new URL('./test-support/longboard-diagnostic.json', import.meta.url),
    'utf8',
  ).replace(/^\uFEFF/, ''),
) as BezierBoard;

describe('Longboard mesh topology', () => {
  it('checks mesh integrity', () => {
    const mesh = tessellateBoard(b, {
      lengthSteps: 800,
      ringSteps: 200,
    });

    const p = mesh.positions;
    const welded = new Map<string, number>();
    const ids: number[] = [];

    for (let i = 0; i < p.length; i += 3) {
      const key = [p[i]!, p[i + 1]!, p[i + 2]!].map((v) => Math.round(v * 1000)).join(',');

      if (!welded.has(key)) welded.set(key, welded.size);

      ids.push(welded.get(key)!);
    }

    const edges = new Map<
      string,
      {
        count: number;
        balance: number;
      }
    >();

    let degenerate = 0;

    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = ids[mesh.indices[i]!]!;
      const b = ids[mesh.indices[i + 1]!]!;
      const c = ids[mesh.indices[i + 2]!]!;

      if (a === b || b === c || c === a) {
        degenerate++;
        continue;
      }

      for (const [u, v] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        const key = u < v ? `${u}:${v}` : `${v}:${u}`;
        const e = edges.get(key) ?? { count: 0, balance: 0 };

        e.count++;
        e.balance += u < v ? 1 : -1;
        edges.set(key, e);
      }
    }

    const values = [...edges.values()];

    expect(degenerate).toBe(0);
    expect(values.filter((e) => e.count === 1)).toHaveLength(0);
    expect(values.filter((e) => e.count > 2)).toHaveLength(0);
    expect(values.filter((e) => e.count === 2 && e.balance !== 0)).toHaveLength(0);

    console.log(
      JSON.stringify(
        {
          vertices: p.length / 3,
          weldedVertices: welded.size,
          triangles: mesh.indices.length / 3,
          degenerateTriangles: degenerate,
          boundaryEdges: values.filter((e) => e.count === 1).length,
          nonManifoldEdges: values.filter((e) => e.count > 2).length,
          inconsistentEdges: values.filter((e) => e.count === 2 && e.balance !== 0).length,
        },
        null,
        2,
      ),
    );
  });
});
