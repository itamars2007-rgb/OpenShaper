// SPDX-License-Identifier: GPL-3.0-or-later
// WP9 stage 9b / REQ-05: curvature, rail rocker and foil, read only (Projects/13 §2).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBoardJson } from '@openshaper/io';
import { knot, splineFromKnots, vec2 } from '@openshaper/kernel';
import type { BezierBoard, Knot } from '@openshaper/kernel';
import { describe, expect, test } from 'vitest';
import { rockerProfile } from './rocker-profile';
import type { StationRocker } from './rocker-profile';
import { sectionProfile } from './section-profile';

const here = dirname(fileURLToPath(import.meta.url));
const retroFish = (): BezierBoard =>
  readBoardJson(readFileSync(join(here, 'retro-fish.board.json'), 'utf8')).board;

/** Knots of a circular arc, centre (cx, R) so the curve bends up, from angle a0 to a1. */
const arc = (cx: number, R: number, a0: number, a1: number): Knot[] => {
  const h = (4 / 3) * Math.tan((a1 - a0) / 4) * R;
  const at = (a: number) => ({
    p: vec2(cx + R * Math.sin(a), R - R * Math.cos(a)),
    d: vec2(Math.cos(a), Math.sin(a)),
  });
  const s = at(a0);
  const e = at(a1);
  return [
    knot(s.p, s.p, vec2(s.p.x + h * s.d.x, s.p.y + h * s.d.y)),
    knot(e.p, vec2(e.p.x - h * e.d.x, e.p.y - h * e.d.y), e.p),
  ];
};

const rail = (s: StationRocker) => {
  if (!('tuckMm' in s.rail)) throw new Error(`no rail at ${s.id}: ${s.rail.reason}`);
  return s.rail;
};

describe('rockerProfile on Retro Fish (Validation/07 §2 baseline)', () => {
  const p = rockerProfile(retroFish());

  test('stringer rocker and foil at the stations match the baseline table (±0.0005 cm)', () => {
    const table: Record<string, [number, number]> = {
      T6: [2.1428, 2.7934],
      T12: [1.1859, 4.1939],
      T24: [0.1606, 5.7888],
      C: [0.0037, 6.03],
      N24: [0.3756, 5.749],
      N12: [2.4804, 4.3287],
      N6: [4.8679, 2.9281],
    };
    expect(p.stations.map((s) => s.id)).toEqual(Object.keys(table));
    for (const s of p.stations) {
      const [rocker, thickness] = table[s.id]!;
      expect(Math.abs(s.stringerRockerCm - rocker)).toBeLessThanOrEqual(0.0005);
      expect(Math.abs(s.thicknessCm - thickness)).toBeLessThanOrEqual(0.0005);
    }
  });

  test('at each stored section the rail reading agrees with V-07c (tuck ±0.1 mm)', () => {
    const b = retroFish();
    const interior = b.crossSections.slice(1, -1);
    expect(p.sections).toHaveLength(interior.length);
    interior.forEach((c, i) => {
      const stored = sectionProfile(c.spline.knots);
      if (!stored.ok) throw new Error(stored.reason);
      const read = rail(p.sections[i]!);
      expect(Math.abs(read.tuckAt - stored.tuckAt)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(read.tuckMm - stored.tuckMm)).toBeLessThanOrEqual(0.1);
      expect(read.tuckRockerCm).toBeCloseTo(p.sections[i]!.stringerRockerCm + read.tuckMm / 10, 4);
    });
  });

  test('a concave reads as a rail lower than the stringer', () => {
    // Retro Fish has a single concave through the middle (Standard §13.2).
    const mid = p.stations.find((s) => s.id === 'C')!;
    expect(rail(mid).tuckMm).toBeLessThan(-1);
    expect(rail(mid).tuckRockerCm).toBeLessThan(mid.stringerRockerCm);
  });

  test('curvature: bottom is a rocker (all bends up), deck end walls read as null', () => {
    const k = p.curvature.bottom.kPerM.filter((v): v is number => v !== null);
    expect(k.length).toBe(p.curvature.bottom.xCm.length);
    expect(Math.min(...k)).toBeGreaterThan(-1e-6);
    expect(p.curvature.bottom.minRadius!.m).toBeGreaterThan(0);
    expect(p.g2Jumps.filter((j) => j.curve === 'bottom').map((j) => j.knot)).toEqual([1]);
  });

  test('the step can be coarsened, within 0.5–20 cm', () => {
    const coarse = rockerProfile(retroFish(), { stepCm: 10 });
    expect(coarse.stepCm).toBe(10);
    expect(coarse.curvature.bottom.xCm.length).toBe(Math.round(165.1 / 10) + 1);
    expect(rockerProfile(retroFish(), { stepCm: 0.01 }).stepCm).toBe(0.5);
  });
});

describe('rockerProfile curvature against circles', () => {
  const L = 165.1;

  test('one arc of radius 5 m reads 0.2 /m everywhere (±1%), no G2 jump', () => {
    const R = 500;
    const half = Math.asin(L / 2 / R);
    const b = { ...retroFish(), bottom: splineFromKnots(arc(L / 2, R, -half, half)) };
    const p = rockerProfile(b);
    for (const k of p.curvature.bottom.kPerM) expect(Math.abs(k! - 0.2) / 0.2).toBeLessThan(0.01);
    expect(Math.abs(p.curvature.bottom.minRadius!.m - 5) / 5).toBeLessThan(0.01);
    expect(p.g2Jumps.filter((j) => j.curve === 'bottom')).toEqual([]);
  });

  test('two arcs joined smoothly (6 m then 4 m) show the G2 jump at the joint', () => {
    const [a0, a1] = arc(80, 600, -Math.asin(80 / 600), 0);
    const [b0, b1] = arc(80, 400, 0, Math.asin((L - 80) / 400));
    const joint = knot(a1!.end, a1!.tangentToPrev, b0!.tangentToNext);
    const b = { ...retroFish(), bottom: splineFromKnots([a0!, joint, b1!]) };
    const [jump] = rockerProfile(b).g2Jumps.filter((j) => j.curve === 'bottom');
    expect(jump!.knot).toBe(1);
    expect(jump!.xCm).toBeCloseTo(80, 6);
    expect(Math.abs(jump!.kBeforePerM - 1 / 6) / (1 / 6)).toBeLessThan(0.01);
    expect(Math.abs(jump!.kAfterPerM - 1 / 4) / (1 / 4)).toBeLessThan(0.01);
    expect(jump!.jumpPerM).toBeCloseTo(1 / 4 - 1 / 6, 2);
  });
});
