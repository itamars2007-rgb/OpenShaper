// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'vitest';
import { readBoardJson } from '@openshaper/io';
import {
  cachedOutlineSegments,
  cutoutStationBounds,
  getArea,
  getLength,
  getMaxWidth,
  getRockerAtPos,
  getThickness,
  getThicknessAtPos,
  getVolume,
  loftPoint,
  loftSection,
  meshStationRange,
  type BoardMesh,
} from '@openshaper/kernel';
import { createBoardStore, scaleBoard } from '@openshaper/store';
import { INCH } from '@openshaper/units';
import retroFishJson from './retro-fish.board.json?raw';
import { BOARD_TEMPLATES, loadBoardTemplate } from './templates';
import {
  computeBoardMetrics,
  FOOT_CM,
  imperialLength,
  meshSurfaceArea,
  STANDARD_STATIONS,
  STATION_OVERLAP_CM,
  type BoardMetrics,
} from './board-metrics';

const mesh = (positions: number[], indices: number[]): BoardMesh => ({
  positions: new Float32Array(positions),
  indices: new Uint32Array(indices),
  normals: new Float32Array(positions.length),
});

describe('meshSurfaceArea (analytic oracles)', () => {
  test('unit square from two triangles', () => {
    expect(
      meshSurfaceArea(mesh([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 1, 2, 0, 2, 3])),
    ).toBeCloseTo(1, 12);
  });
  test('closed unit cube = 6', () => {
    const p = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
    const f = [
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
    expect(meshSurfaceArea(mesh(p, f))).toBeCloseTo(6, 12);
  });
  test('right triangle with legs 3 and 4 in a tilted plane = 6', () => {
    expect(meshSurfaceArea(mesh([0, 0, 0, 3, 0, 0, 0, 0, 4], [0, 1, 2]))).toBeCloseTo(6, 12);
  });
  test('empty and degenerate meshes are 0', () => {
    expect(meshSurfaceArea(mesh([], []))).toBe(0);
    expect(meshSurfaceArea(mesh([0, 0, 0, 1, 1, 1, 2, 2, 2], [0, 1, 2]))).toBe(0);
  });
});

describe('Retro Fish template', () => {
  const board = readBoardJson(retroFishJson).board;
  const m = computeBoardMetrics(board);

  test('agrees with the kernel and with get_board', () => {
    expect(m.lengthCm).toBe(getLength(board));
    expect(m.width.maxCm).toBe(getMaxWidth(board));
    expect(m.thickness.atCenterCm).toBe(getThickness(board));
    expect(m.volumeL).toBe(getVolume(board) / 1000);
    expect(m.stringerRocker.noseTipCm).toBe(getRockerAtPos(board, getLength(board)));
    expect(m.stringerRocker.tailTipCm).toBe(getRockerAtPos(board, 0));
    expect(m.planformAreaCm2).toBe(getArea(board));
  });

  test('known values of this board', () => {
    expect(m.lengthCm).toBeCloseTo(165.1, 9);
    expect(m.width.maxCm).toBeCloseTo(53.02, 9);
    expect(m.width.maxPosFromTailCm).toBeCloseTo(86, 3);
    expect(m.width.widePointOffsetFromCenterCm).toBeCloseTo(86 - 165.1 / 2, 3);
    expect(m.volumeL).toBeCloseTo(28.964715902393486, 9);
    expect(m.stringerRocker.noseTipCm).toBeCloseTo(9.6, 9);
    expect(m.stringerRocker.tailTipCm).toBeCloseTo(3.5, 9);
    // Max thickness: deck apex at x = 80 over a bottom whose low point is also at 80.
    expect(m.thickness.maxPosFromTailCm).toBeGreaterThan(78);
    expect(m.thickness.maxPosFromTailCm).toBeLessThan(82);
    expect(m.thickness.maxCm).toBeGreaterThanOrEqual(m.thickness.atCenterCm);
    expect(m.thickness.at12inFromTailCm).toBeCloseTo(getThicknessAtPos(board, FOOT_CM), 12);
  });

  test('structure counts', () => {
    expect(m.structure).toMatchObject({
      interpolationType: 'controlPoint',
      hasTailCutout: true,
      crossSections: 7,
      lockedKnots: 0,
      otherFlagKnots: 0,
      referencePoints: 0,
      fins: 2,
      finSetup: 'twin',
    });
    // 5 outline + 3 bottom + 5 deck + (1 + 5×5 + 1) section knots.
    expect(m.structure.knots).toBe(5 + 3 + 5 + 27);
  });

  test('envelope area: a closed surface is at least twice its projection, and the mesh has converged', () => {
    const env = m.envelopeArea;
    expect(env.valueCm2).toBeGreaterThan(2 * m.planformAreaCm2);
    // Rails and ends add a band of roughly perimeter × thickness: far less than the faces.
    expect(env.valueCm2).toBeLessThan(2.5 * m.planformAreaCm2);
    expect(env.relativeDifferenceToFineMesh).toBeLessThan(0.01);
    expect(env.mesh.triangles).toBeGreaterThan(0);
    expect(env.fineMesh.triangles).toBeGreaterThan(env.mesh.triangles);
  });

  test('units and conventions are explicit', () => {
    expect(m.units).toMatchObject({ length: 'cm', area: 'cm²', volume: 'L (liters)' });
    expect(m.conventions.planformArea).toMatch(/projected/);
    expect(m.conventions.envelopeArea).toMatch(/3D/);
  });

  test('is read-only: the board is not modified', () => {
    const before = JSON.stringify(board);
    computeBoardMetrics(board);
    expect(JSON.stringify(board)).toBe(before);
  });
});

describe('reference points and advanced fields are counted', () => {
  test('locks, other flags and reference points', () => {
    const doc = JSON.parse(retroFishJson);
    doc.outline[2].o = true;
    doc.outline[2].l = { p: [-1, 0], n: [1, 0] };
    doc.bottom[1].l = { p: [-1, 0], n: [1, 0] };
    doc.interpolationType = 'sLinear';
    doc.referencePoints = [{ id: 'r1', plane: 'outline', x: 86, y: 26.51 }];
    const { board, referencePoints } = readBoardJson(JSON.stringify(doc));
    const m = computeBoardMetrics(board, referencePoints);
    expect(m.structure).toMatchObject({
      lockedKnots: 2,
      otherFlagKnots: 1,
      referencePoints: 1,
      interpolationType: 'sLinear',
    });
  });
});

// --- C2 -------------------------------------------------------------------------

describe('imperial units', () => {
  test('exact inches plus the shaper display', () => {
    expect(imperialLength(2.54)).toEqual({ in: 1, display: '1"' });
    expect(imperialLength(165.1, true).in).toBeCloseTo(65, 12);
    expect(imperialLength(165.1, true).display).toBe(`5' 5"`);
    // 53.02 cm = 20.874 in: the display truncates down to the 1/16 below.
    expect(imperialLength(53.02).in).toBeCloseTo(53.02 / 2.54, 12);
    expect(imperialLength(53.02).display).toBe('20 13/16"');
  });
  test('values a hair below an inch step do not print 1/1, and no negative zero', () => {
    expect(imperialLength(165.1 - 60.96, true).display).toBe(`3' 5"`);
    expect(imperialLength(165.1 - 15.24, true).display).toBe(`4' 11"`);
    expect(imperialLength(165.1 - 15.24, true).display).not.toMatch(/1\/1"/);
    expect(imperialLength(-4.440892098500626e-16).display).toBe('0"');
    expect(imperialLength(-4.440892098500626e-16).in).toBe(0);
    // Negative values keep the formatter's own style.
    expect(imperialLength(-2.54).display).toBe('- 1"');
  });
});

describe('Retro Fish: C2 metrics', () => {
  const board = readBoardJson(retroFishJson).board;
  const m = computeBoardMetrics(board);

  test('volume coefficient uses the max thickness', () => {
    const box = m.lengthCm * m.width.maxCm * m.thickness.maxCm;
    expect(m.volumeCoefficient.value).toBeCloseTo((m.volumeL * 1000) / box, 12);
    expect(m.volumeCoefficient.value).toBeGreaterThan(0.5);
    expect(m.volumeCoefficient.value).toBeLessThan(0.6);
  });

  test('volume centroid is named as geometric, alias kept', () => {
    expect(m.volumeCentroidFromTailCm).toBe(m.centerOfMassFromTailCm);
    expect(m.conventions.volumeCentroid).toMatch(/not the physical centre of gravity/i);
  });

  test('imperial block', () => {
    expect(m.imperial.length.display).toBe(`5' 5"`);
    expect(m.imperial.volumeCuIn).toBeCloseTo((m.volumeL * 1000) / INCH ** 3, 9);
    expect(m.imperial.planformAreaSqIn).toBeCloseTo(m.planformAreaCm2 / INCH ** 2, 9);
  });

  test('rocker max: the whole curve, with the legacy scan alongside', () => {
    // Stage E fix: the kernel's getMaxRocker now scans every bottom segment, so the Specs
    // value is the nose rocker (9.6 cm), not the tail rocker the legacy scan returned
    // (3.5 cm, which this test pinned before). maxCm follows the kernel; the legacy value
    // is still reported under its own name. 1e-3: the max search resolves to ~1e-4 cm.
    expect(m.stringerRocker.maxCm).toBeCloseTo(9.6, 3);
    expect(m.stringerRocker.maxOverWholeCurveCm).toBeCloseTo(9.6, 3);
    expect(m.stringerRocker.legacyScanCm).toBeCloseTo(3.5, 9);
  });

  test('no station display prints 1/1 or a negative zero', () => {
    for (const s of m.stations) {
      for (const v of Object.values(s.imperial ?? {})) {
        expect(v.display, s.id).not.toMatch(/1\/1"|^-0"/);
      }
    }
  });

  test('stringer lowest point and relative rocker', () => {
    const low = m.stringerRocker.lowestPoint;
    expect(low.xFromTailCm).toBeCloseTo(80, 2);
    expect(Math.abs(low.heightCm)).toBeLessThan(1e-6);
    expect(m.stringerRocker.aboveLowest.noseTipCm).toBeCloseTo(
      m.stringerRocker.noseTipCm - low.heightCm,
      12,
    );
    for (let x = 0; x <= m.lengthCm; x += 0.25) {
      expect(getRockerAtPos(board, x)).toBeGreaterThanOrEqual(low.heightCm - 1e-9);
    }
  });

  test('bottom lowest point: the concave dips below the stringer, between sections, matching the mesh', () => {
    const b = m.bottomSurfaceLowestPoint;
    expect(b.heightCm).toBeLessThan(m.stringerRocker.lowestPoint.heightCm);
    expect(b.belowStringerAtSameXCm).toBeGreaterThan(0.3);
    expect(b.belowStringerAtSameXCm).toBeLessThan(0.6);
    expect(b.yFromStringerCm).toBeGreaterThan(15);
    // No cross-section sits there: it was found between sections.
    const nearest = Math.min(
      ...board.crossSections.map((c) => Math.abs(c.position - b.xFromTailCm)),
    );
    expect(nearest).toBeGreaterThan(1);
    expect(b.meshCheck.lowestVertexHeightCm).not.toBeNull();
    expect(Math.abs(b.heightCm - b.meshCheck.lowestVertexHeightCm!)).toBeLessThan(0.02);
    // The sampled minimum is not above what the mesh found (mesh vertices lie on the same surface).
    expect(b.heightCm).toBeLessThanOrEqual(b.meshCheck.lowestVertexHeightCm! + 1e-4);
    expect(b.limitations.some((l) => /swallow/i.test(l))).toBe(true);
    expect(b.meshCheck.status).toBe('PASS');
    expect(b.domain).toMatchObject({ tailCutout: true, notchClipped: true });
    expect(b.domain.xFromCm).toBeCloseTo(Math.min(0.5, m.lengthCm * 1e-3), 12);
  });

  test('station profile: every standard station, sorted, with WP / MAXT / LOW', () => {
    const ids = m.stations.map((s) => s.id);
    for (const s of STANDARD_STATIONS) expect(ids).toContain(s.id);
    expect(ids).toEqual(expect.arrayContaining(['WP', 'MAXT', 'LOW']));
    expect(m.stations.every((s) => s.inRange)).toBe(true);
    const xs = m.stations.map((s) => s.xFromTailCm);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    const at = (id: string) => m.stations.find((s) => s.id === id)!;
    expect(at('T12').xFromTailCm).toBeCloseTo(12 * INCH, 12);
    expect(at('N12').xFromNoseCm).toBeCloseTo(12 * INCH, 9);
    expect(at('T12').fullWidthCm).toBeCloseTo(m.width.at12inFromTailCm, 9);
    expect(at('N12').thicknessCm).toBeCloseTo(m.thickness.at12inFromNoseCm, 9);
    // The kernel's max width is the analytic max of the outline curve; the station samples
    // the outline at the reported wide-point x. On this board they differ by ≈0.0014 cm.
    expect(Math.abs(at('WP').fullWidthCm! - m.width.maxCm)).toBeLessThan(0.01);
    // Swallow: T0 width from the outline knots (both points), notch measured in the notch.
    expect(at('T0').fullWidthCm).toBeGreaterThan(20);
    expect(at('T0').widthSource).toMatch(/knot/);
    expect(at('T3').notchWidthCm).toBeGreaterThan(0);
    expect(at('T24').notchWidthCm).toBe(0);
    for (const s of m.stations) {
      expect(s.stringerRockerAboveLowestCm).toBeGreaterThanOrEqual(-1e-9);
      expect(s.imperial?.fullWidth.display).toMatch(/"$/);
    }
  });

  test('envelope wording: convergence, not absolute accuracy', () => {
    expect(m.envelopeArea.interpretation).toMatch(/convergence/);
    expect(m.envelopeArea.interpretation).toMatch(/not a proof/);
  });
});

const sanity = (name: string, m: BoardMetrics) => {
  expect(m.lengthCm, name).toBeGreaterThan(0);
  expect(m.volumeL, name).toBeGreaterThan(0);
  expect(m.volumeCoefficient.value, name).toBeGreaterThan(0.4);
  expect(m.volumeCoefficient.value, name).toBeLessThan(0.75);
  expect(m.thickness.maxCm, name).toBeGreaterThanOrEqual(m.thickness.atCenterCm - 1e-9);
  expect(m.volumeCentroidFromTailCm, name).toBeGreaterThan(0.3 * m.lengthCm);
  expect(m.volumeCentroidFromTailCm, name).toBeLessThan(0.7 * m.lengthCm);
  expect(m.envelopeArea.valueCm2, name).toBeGreaterThan(2 * m.planformAreaCm2);
  expect(m.envelopeArea.relativeDifferenceToFineMesh, name).toBeLessThan(0.01);
  expect(m.bottomSurfaceLowestPoint.heightCm, name).toBeLessThanOrEqual(
    m.stringerRocker.lowestPoint.heightCm + 1e-6,
  );
  const low = m.bottomSurfaceLowestPoint;
  expect(low.meshCheck.status, name).toBe('PASS');
  expect(Math.abs(low.meshCheck.deltaCm!), name).toBeLessThanOrEqual(low.meshCheck.toleranceCm);
  expect(low.xFromTailCm, name).toBeGreaterThanOrEqual(low.domain.xFromCm);
  expect(low.xFromTailCm, name).toBeLessThanOrEqual(low.domain.xToCm);
  const xs = m.stations.map((s) => s.xFromTailCm);
  expect(
    [...xs].sort((a, b) => a - b),
    name,
  ).toEqual(xs);
  for (const s of m.stations.filter((s) => s.inRange)) {
    expect(s.fullWidthCm!, `${name} ${s.id}`).toBeGreaterThanOrEqual(0);
    expect(s.thicknessCm!, `${name} ${s.id}`).toBeGreaterThan(0);
    expect(s.stringerRockerAboveLowestCm!, `${name} ${s.id}`).toBeGreaterThanOrEqual(-1e-9);
  }
};

describe('other families (bundled templates)', () => {
  for (const t of BOARD_TEMPLATES) {
    test(t.name, () => {
      const board = loadBoardTemplate(t);
      const before = JSON.stringify(board);
      const m = computeBoardMetrics(board);
      sanity(t.name, m);
      expect(
        m.stations.every((s) => s.inRange),
        t.name,
      ).toBe(true);
      expect(m.volumeL).toBeCloseTo(getVolume(board) / 1000, 12);
      expect(JSON.stringify(board)).toBe(before);
    });
  }

  test('lengths and volumes increase from shortboard to longboard', () => {
    const [s, f, l] = ['Shortboard', 'Funboard', 'Longboard'].map((n) =>
      computeBoardMetrics(loadBoardTemplate(BOARD_TEMPLATES.find((t) => t.name === n)!)),
    );
    expect(s!.lengthCm).toBeLessThan(f!.lengthCm);
    expect(f!.lengthCm).toBeLessThan(l!.lengthCm);
    expect(s!.volumeL).toBeLessThan(f!.volumeL);
    expect(f!.volumeL).toBeLessThan(l!.volumeL);
    expect(l!.imperial.length.display).toMatch(/^9'/);
  });
});

describe('short boards: stations that cross or fall off', () => {
  const short = loadBoardTemplate(BOARD_TEMPLATES.find((t) => t.name === 'Shortboard')!);

  test('100 cm: tail and nose stations cross the centre and are flagged', () => {
    const board = scaleBoard(short, 100 / getLength(short), 1, 1);
    const m = computeBoardMetrics(board);
    sanity('100 cm', m);
    const at = (id: string) => m.stations.find((s) => s.id === id)!;
    expect(at('T24').note).toMatch(/past the centre/);
    expect(at('N24').note).toMatch(/before the centre/);
    expect(m.stations.every((s) => s.inRange)).toBe(true);
  });

  test('50 cm: stations beyond the board are kept, flagged and not measured', () => {
    const board = scaleBoard(short, 50 / getLength(short), 1, 1);
    const m = computeBoardMetrics(board);
    sanity('50 cm', m);
    const out = m.stations
      .filter((s) => !s.inRange)
      .map((s) => s.id)
      .sort();
    expect(out).toEqual(['N24', 'T24']);
    for (const s of m.stations.filter((s) => !s.inRange)) {
      expect(s.note).toMatch(/beyond the board/);
      expect(s.fullWidthCm).toBeUndefined();
    }
    expect(m.stations).toHaveLength(STANDARD_STATIONS.length + 3);
  });

  test('overlaps are reported both ways', () => {
    const m = computeBoardMetrics(scaleBoard(short, 50 / getLength(short), 1, 1));
    for (const s of m.stations) {
      for (const o of s.overlapsWith) {
        const other = m.stations.find((x) => x.id === o)!;
        expect(Math.abs(other.xFromTailCm - s.xFromTailCm)).toBeLessThan(STATION_OVERLAP_CM);
        expect(other.overlapsWith).toContain(s.id);
      }
    }
    expect(m.stations.find((s) => s.id === 'C')!.overlapsWith.length).toBeGreaterThan(0);
  });
});

// --- stage E: the lowest point follows the mesh ------------------------------------

describe('lowest point: notch and ends as the mesh has them', () => {
  /**
   * A fish whose first section (x = 0.84, inside the notch) has a 2 cm dip at 7 cm from
   * the stringer, and whose tail rocker is lowered to 0.5 cm, so that the dip would be
   * the lowest point of the board if the profile inside the notch counted. It does not:
   * the notch reaches ~14 cm there, and the mesh cuts that part of the section away.
   */
  const notchDip = () => {
    const doc = JSON.parse(retroFishJson);
    doc.crossSections[1].knots[1].e = [7, -2];
    doc.crossSections[1].knots[1].p = [5, -2];
    doc.crossSections[1].knots[1].n = [9, -2];
    // The deck and bottom share the tail tip (the deck's wins), so lower both.
    doc.bottom[0].e[1] = 0.5;
    doc.bottom[0].p[1] = 0.5;
    doc.deck[0].e[1] = 0.5;
    doc.deck[0].p[1] -= 3;
    const store = createBoardStore();
    store.getState().setAdjustThickness(false); // keep the dip as drawn
    store.getState().load(readBoardJson(JSON.stringify(doc)).board);
    return store.getState().board!;
  };

  test('a dip inside the notch is not board: the search clips it as the mesh does', () => {
    const b = notchDip();
    const low = computeBoardMetrics(b).bottomSurfaceLowestPoint;
    expect(low.domain.notchClipped).toBe(true);
    // The reported point lies on the part of its station that the mesh keeps.
    const segments = cachedOutlineSegments(b.outline);
    const { yIn } = cutoutStationBounds(segments, low.xFromTailCm);
    expect(low.yFromStringerCm).toBeGreaterThanOrEqual(yIn - 1e-6);
    // Mesh vertices lie on the same surface, so the dense search is never above them;
    // here it finds a point between mesh stations a little lower (documented gap).
    expect(low.meshCheck.deltaCm!).toBeLessThanOrEqual(1e-4);
    // Without clipping (the stage C search), the notch interior would win: the same
    // stations, whole profiles, go clearly lower than the board's real lowest point.
    let unclipped = Infinity;
    for (let x = low.domain.xFromCm; x <= 8; x += 0.1) {
      const sec = loftSection(b, x);
      if (!sec) continue;
      for (let f = 0; f <= 1; f += 1 / 400) {
        unclipped = Math.min(unclipped, loftPoint(sec, f).y + sec.rocker);
      }
    }
    expect(unclipped).toBeLessThan(low.heightCm - 0.05);
  });

  test('the search range is the mesh station range, at both ends', () => {
    for (const t of BOARD_TEMPLATES) {
      const b = loadBoardTemplate(t);
      const r = meshStationRange(b);
      const low = computeBoardMetrics(b).bottomSurfaceLowestPoint;
      expect(low.domain.xFromCm, t.name).toBe(r.x0);
      expect(low.domain.xToCm, t.name).toBe(r.x1);
      expect(low.domain.tailCutout, t.name).toBe(r.cutout);
    }
  });
});
