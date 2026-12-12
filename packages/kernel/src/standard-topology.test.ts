import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tessellateBoard } from './tessellate';
import { parseBrdGeometry } from './test-support/brd-geometry';
import { boxBoard, curvyBoard } from './test-support/synthetic-boards';

const cases = [
  ...['shortboard', 'funboard', 'longboard'].map((name) => ({
    name,
    board: parseBrdGeometry(
      readFileSync(new URL(`../../../docs/specs/golden/${name}.brd`, import.meta.url), 'utf8'),
    ),
  })),
  { name: 'Blunt ends', board: boxBoard() },
  { name: 'Pointed ends', board: curvyBoard() },
];

describe('Standard mesh topology', () => {
  for (const { name, board } of cases) {
    for (const face of [1.5, 0.5]) {
      it(`${name} at ${face} cm`, () => {
        const mesh = tessellateBoard(board, {
          targetFaceSize: face,
        });

        const welded = new Map<string, number>();
        const ids: number[] = [];
        const p = mesh.positions;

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
            const e = edges.get(key) ?? {
              count: 0,
              balance: 0,
            };

            e.count++;
            e.balance += u < v ? 1 : -1;
            edges.set(key, e);
          }
        }

        const values = [...edges.values()];

        const report = {
          name,
          face,
          degenerate,
          boundaryEdges: values.filter((e) => e.count === 1).length,
          nonManifoldEdges: values.filter((e) => e.count > 2).length,
          inconsistentEdges: values.filter((e) => e.count === 2 && e.balance !== 0).length,
        };

        console.log(JSON.stringify(report));

        expect(report.degenerate).toBe(0);
        expect(report.boundaryEdges).toBe(0);
        expect(report.nonManifoldEdges).toBe(0);
        expect(report.inconsistentEdges).toBe(0);
      });
    }
  }
});
