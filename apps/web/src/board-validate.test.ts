// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBrd, readBoardJson } from '@openshaper/io';
import {
  board,
  crossSection,
  getLength,
  getMaxWidth,
  getThickness,
  getVolume,
  splineFromKnots,
  vec2,
  withHandles,
  type BezierBoard,
  type Knot,
  type Spline,
} from '@openshaper/kernel';
import { describe, expect, it } from 'vitest';
import { validateBoard, type ValidationReport } from './board-validate';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const golden = (n: string): BezierBoard =>
  parseBrd(read(`../../../docs/specs/golden/${n}.brd`)).board;
const retroFish = (): BezierBoard => readBoardJson(read('./retro-fish.board.json')).board;

const check = (r: ValidationReport, code: string) => {
  const c = r.checks.find((x) => x.code === code);
  if (!c) throw new Error(`no check ${code}`);
  return c;
};
const mapKnots = (s: Spline, f: (k: Knot, i: number) => Knot): Spline =>
  splineFromKnots(s.knots.map(f));
const shiftY = (s: Spline, dy: number): Spline =>
  mapKnots(s, (k) => ({
    ...k,
    end: vec2(k.end.x, k.end.y + dy),
    tangentToPrev: vec2(k.tangentToPrev.x, k.tangentToPrev.y + dy),
    tangentToNext: vec2(k.tangentToNext.x, k.tangentToNext.y + dy),
  }));
const withBoard = (b: BezierBoard, patch: Partial<BezierBoard>): BezierBoard =>
  board(
    patch.outline ?? b.outline,
    patch.bottom ?? b.bottom,
    patch.deck ?? b.deck,
    patch.crossSections ?? b.crossSections,
    b.interpolationType,
    patch.fins ?? b.fins,
  );

describe('validateBoard on the templates', () => {
  for (const name of ['shortboard', 'funboard', 'longboard']) {
    it(`${name}: PASS, qualified only by the missing targets, never "ready for CNC"`, () => {
      const r = validateBoard(golden(name));
      const failing = r.checks.filter((c) => c.status === 'FAIL' || c.status === 'WARNING');
      expect(failing).toEqual([]);
      expect(r.geometryStatus).toBe('PASS');
      expect(r.qualifications.map((q) => q.split(' ')[0])).toEqual(['V-01a', 'V-01b']);
      expect(r.manufacturing.status).toBe('NOT_RUN');
      expect(check(r, 'V-08').notApplicable).toBe(true);
      expect(check(r, 'V-09').notApplicable).toBe(true);
    });
  }

  it('Retro Fish: only the planned concave warning, the body and both keel fins are closed outward solids', () => {
    const r = validateBoard(retroFish());
    // §13.2: the tail goes from a light vee to a single concave at 2.04 mm / 10 cm, over the
    // 2 mm design threshold. A warning by design, never a failure.
    expect(
      r.checks.filter((c) => c.status === 'FAIL' || c.status === 'WARNING').map((c) => c.code),
    ).toEqual(['V-07b']);
    expect(r.geometryStatus).toBe('WARNING');
    expect(check(r, 'M-01').status).toBe('PASS');
    expect(check(r, 'M-01f').status).toBe('PASS');
    expect(check(r, 'M-01f').value).toEqual({ shells: 2, openEdges: 0 });
    expect(check(r, 'M-03').status).toBe('PASS');
    expect(check(r, 'V-08').status).toBe('PASS');
    expect(check(r, 'V-09').status).toBe('PASS');
  });

  it('Retro Fish concaves match the standard (§13.2): V-07b and the V-07c profile', () => {
    const r = validateBoard(retroFish());
    const b = check(r, 'V-07b');
    const rates = (b.details as { rates: { from: number; to: number; mmPer10Cm: number }[] }).rates;
    expect(rates).toHaveLength(4);
    expect(rates[0]!.from).toBeCloseTo(0.84, 2);
    expect(rates[0]!.to).toBeCloseTo(26.77, 2);
    expect(Math.abs(rates[0]!.mmPer10Cm - 2.04)).toBeLessThanOrEqual(0.05);
    for (const x of rates.slice(1)) expect(x.mmPer10Cm).toBeLessThanOrEqual(0.7);
    const c = check(r, 'V-07c');
    expect(c.status).toBe('INFO');
    expect((c.details as { type: string }[]).map((s) => s.type)).toEqual([
      'Vee',
      'Single',
      'Single',
      'Single',
      'Flat',
    ]);
  });

  it('V-07c against target sections: PASS when they match, WARNING when they do not', () => {
    const ok = validateBoard(retroFish(), [], {
      targets: {
        sections: [
          { x: 27, type: 'Single', depthMm: 3.8 },
          { x: 81.4, type: 'Single', depthMm: 4 },
          { x: 162.8, type: 'Flat' },
        ],
      },
    });
    expect(check(ok, 'V-07c').status).toBe('PASS');
    expect(check(ok, 'V-07c').type).toBe('W');

    const bad = validateBoard(retroFish(), [], {
      targets: {
        sections: [
          { x: 27, type: 'Double' },
          { x: 81.4, type: 'Single', depthMm: 6 },
          { x: 100, type: 'Single' },
        ],
      },
    });
    const v = check(bad, 'V-07c');
    expect(v.status).toBe('WARNING');
    const m = (v.details as { mismatches: string[] }).mismatches;
    expect(m).toHaveLength(3);
    expect(m[0]).toMatch(/Single, target Double/);
    expect(m[1]).toMatch(/depth 4 mm, target 6/);
    expect(m[2]).toMatch(/no section within/);
    // Never a failure.
    expect(bad.geometryStatus).not.toBe('FAIL');
  });

  it('Retro Fish matches the values recorded in the standard (§13): c = 0.549, one C1 knot of 18', () => {
    const r = validateBoard(retroFish());
    // The standard records c to three decimals; 0.5485 sits on that rounding boundary.
    expect(Math.abs((check(r, 'V-11').value as number) - 0.549)).toBeLessThanOrEqual(0.0005 + 1e-9);
    expect(check(r, 'V-03b').value).toEqual({ c1: 1, of: 18 });
  });

  it('Retro Fish validates without a runaway cost', () => {
    // The target is ~2 s (about 1 s measured alone); under a full parallel test run the
    // wall clock roughly doubles, so this only guards against a gross regression.
    validateBoard(retroFish()); // warm-up: module and JIT
    expect(validateBoard(retroFish()).timeMs).toBeLessThan(6000);
  });

  it('every check carries a code, a type, a status and a method', () => {
    for (const c of validateBoard(golden('shortboard')).checks) {
      expect(c.code).toMatch(/^[SVM]-\d\d[a-z]?$/);
      expect(['E', 'W', 'I']).toContain(c.type);
      expect(['PASS', 'WARNING', 'FAIL', 'NOT_RUN', 'INFO']).toContain(c.status);
      expect(c.method.length).toBeGreaterThan(0);
    }
  });
});

describe('validateBoard catches broken boards', () => {
  const base = golden('shortboard');
  const L = getLength(base);

  it('V-01: targets are checked when given', () => {
    const ok = validateBoard(base, [], {
      targets: {
        lengthCm: L,
        maxWidthCm: getMaxWidth(base),
        centerThicknessCm: getThickness(base),
        volumeL: getVolume(base) / 1000,
      },
    });
    expect(check(ok, 'V-01a').status).toBe('PASS');
    expect(check(ok, 'V-01b').status).toBe('PASS');
    expect(ok.qualifications).toEqual([]);
    const off = validateBoard(base, [], {
      targets: { lengthCm: L + 1, volumeL: (getVolume(base) / 1000) * 1.05 },
    });
    expect(check(off, 'V-01a').status).toBe('FAIL');
    expect(check(off, 'V-01b').status).toBe('FAIL');
    expect(off.geometryStatus).toBe('FAIL');
  });

  it('S-01: a non-finite point fails and stops the rest', () => {
    const outline = mapKnots(base.outline, (k, i) =>
      i === 1 ? { ...k, end: vec2(Number.NaN, k.end.y) } : k,
    );
    const r = validateBoard(withBoard(base, { outline }));
    expect(check(r, 'S-01').status).toBe('FAIL');
    expect(r.checks).toHaveLength(1);
    expect(r.geometryStatus).toBe('FAIL');
  });

  it('S-02: a bottom curve that stops short of the nose fails', () => {
    const n = base.bottom.knots.length;
    const bottom = mapKnots(base.bottom, (k, i) =>
      i === n - 1 ? { ...k, end: vec2(k.end.x - 5, k.end.y) } : k,
    );
    expect(check(validateBoard(withBoard(base, { bottom })), 'S-02').status).toBe('FAIL');
  });

  it('S-03: unsorted cross-sections fail', () => {
    const cs = base.crossSections;
    const [a, b] = [cs[2]!, cs[3]!];
    const swapped = [
      ...cs.slice(0, 2),
      crossSection(b.position, a.spline),
      crossSection(a.position, b.spline),
      ...cs.slice(4),
    ];
    expect(check(validateBoard(withBoard(base, { crossSections: swapped })), 'S-03').status).toBe(
      'FAIL',
    );
  });

  it('S-04: two sections 2 mm apart warn', () => {
    const cs = [...base.crossSections];
    const extra = crossSection(cs[3]!.position + 0.2, cs[3]!.spline);
    const r = validateBoard(
      withBoard(base, { crossSections: [...cs.slice(0, 4), extra, ...cs.slice(4)] }),
    );
    expect(check(r, 'S-04').status).toBe('WARNING');
  });

  it('V-02: a board lifted off z=0 fails', () => {
    const r = validateBoard(
      withBoard(base, { bottom: shiftY(base.bottom, 1), deck: shiftY(base.deck, 1) }),
    );
    expect(check(r, 'V-02').status).toBe('FAIL');
  });

  it('V-03a: a kink at a continuous knot fails', () => {
    const i = 1;
    const k = base.outline.knots[i]!;
    const kinked = withHandles(k, k.tangentToPrev, vec2(k.tangentToNext.x, k.tangentToNext.y + 5));
    const outline = mapKnots(base.outline, (x, j) =>
      j === i ? { ...kinked, continuous: true } : x,
    );
    const r = validateBoard(withBoard(base, { outline }));
    expect(check(r, 'V-03a').status).toBe('FAIL');
  });

  it('V-04: a deck below the bottom fails', () => {
    const r = validateBoard(withBoard(base, { deck: shiftY(base.deck, -20) }));
    expect(check(r, 'V-04').status).toBe('FAIL');
  });

  it('V-06: sections that no longer match the outline fail', () => {
    const outline = mapKnots(base.outline, (k) => ({
      ...k,
      end: vec2(k.end.x, k.end.y * 0.8),
      tangentToPrev: vec2(k.tangentToPrev.x, k.tangentToPrev.y * 0.8),
      tangentToNext: vec2(k.tangentToNext.x, k.tangentToNext.y * 0.8),
    }));
    expect(check(validateBoard(withBoard(base, { outline })), 'V-06').status).toBe('FAIL');
  });

  it('V-09: a fin placed outside the rail fails', () => {
    const fish = retroFish();
    const fins = { ...fish.fins, fins: fish.fins.fins.map((f) => ({ ...f, insetFromRail: -5 })) };
    expect(check(validateBoard(withBoard(fish, { fins })), 'V-09').status).toBe('FAIL');
  });

  it('M-06: running out of time budget is NOT_RUN and qualifies the result', () => {
    const r = validateBoard(base, [], { selfIntersectionBudgetMs: 0 });
    expect(check(r, 'M-06').status).toBe('NOT_RUN');
    expect(r.qualifications.some((q) => q.startsWith('M-06'))).toBe(true);
  });

  it('never modifies the board it is given', () => {
    const b = retroFish();
    const before = JSON.stringify(b);
    validateBoard(b);
    expect(JSON.stringify(b)).toBe(before);
  });
});
