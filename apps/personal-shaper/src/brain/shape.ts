/**
 * The rider's shape controls (Projects/16, S4-2; review in
 * Validation/S4-2/engine-ops-review.md). Every change starts again from the
 * fitted board and applies all the values in a fixed order, so changes never
 * pile up:
 *
 *   1. length and width   scaleBoard(..., 'keep')
 *   2. outline            replace_curve: wide point, then N12, then T12
 *   3. rocker             replace_bottom_keep_foil
 *   4. rails              applyRailPreset, by zone
 *   5. fins               setFinSetup
 *   6. volume             setTargetVolume (thickness follows)
 *
 * Engine code is used as-is. Numbers stop at the family's hard limits (D-19,
 * user 2026-12-28: "Stop at hard limit"); outside the usual band the rules
 * warn. A result with a failing critical geometry check is refused.
 */
import {
  RAIL_PRESETS,
  type BezierBoard,
  type FinSetup,
  type Knot,
  type RailPresetId,
  type Vec2,
} from '@openshaper/kernel';
import type { createBoardStore } from '@openshaper/store';
import { applyBoardEdit } from '@ps-web/board-edit';
import { validateBoard } from '@ps-web/board-validate';
import { measure, type TemplateFacts } from './apply';
import { checkFamilyRules, type BoardFacts, type RulesReport } from './rules-check';
import { ROCKER_TOLERANCE_CM, TweakRefused, rockerBottom, rockerOf } from './tweak';
import type { FamilyRules, RangeRule } from './types';

type Store = ReturnType<typeof createBoardStore>;

export type NumberId =
  | 'lengthCm'
  | 'widthCm'
  | 'volumeL'
  | 'widePointOffsetCm'
  | 'n12Ratio'
  | 't12Ratio'
  | 'noseRockerCm'
  | 'tailRockerCm';

export type RailZone = 'nose' | 'center' | 'tail';
/** 'template' keeps the template's own rail in that zone. */
export type RailChoice = 'template' | RailPresetId;

export interface Shape {
  lengthCm: number;
  widthCm: number;
  volumeL: number;
  /** Wide point ahead of the middle (cm). */
  widePointOffsetCm: number;
  /** Width 12" from the nose / tail, over the maximum width. */
  n12Ratio: number;
  t12Ratio: number;
  noseRockerCm: number;
  tailRockerCm: number;
  rails: Record<RailZone, RailChoice>;
  finSetup: FinSetup;
}

export interface NumberRange {
  id: NumberId;
  ruleId: string;
  /** The slider's ends: the family's hard limits. */
  hard: [number, number];
  /** Inside this band the rules give no warning. */
  soft: [number, number];
  evidence: string;
  /** Slider step, in the value's own unit. */
  step: number;
}

/** The order the sliders are shown in, with their rule and step. */
const NUMBERS: { id: NumberId; rule: string; step: number }[] = [
  { id: 'lengthCm', rule: 'G-L', step: 0.5 },
  { id: 'widthCm', rule: 'G-W', step: 0.1 },
  { id: 'widePointOffsetCm', rule: 'G-WP', step: 0.1 },
  { id: 'n12Ratio', rule: 'G-N12', step: 0.002 },
  { id: 't12Ratio', rule: 'G-T12', step: 0.002 },
  { id: 'noseRockerCm', rule: 'G-RN', step: 0.1 },
  { id: 'tailRockerCm', rule: 'G-RT', step: 0.1 },
  { id: 'volumeL', rule: 'G-V', step: 0.1 },
];

/** Slider ranges straight from the family's rules file. */
export function shapeRanges(rules: FamilyRules): NumberRange[] {
  return NUMBERS.map(({ id, rule, step }) => {
    const r = rules.rules.find((x) => x.id === rule) as RangeRule | undefined;
    if (!r) throw new Error(`rules file has no ${rule}`);
    return { id, ruleId: r.id, hard: r.hard, soft: r.soft ?? r.hard, evidence: r.evidence, step };
  });
}

/** Fin setups the family allows (G-FINS), preferred ones first. */
export function finChoices(rules: FamilyRules): { setup: FinSetup; preferred: boolean }[] {
  const c = rules.choices?.find((x) => x.item === 'finSetup');
  const allowed = (c?.allowed ?? []) as FinSetup[];
  const preferred = new Set(c?.preferred ?? []);
  return [...allowed]
    .sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a)))
    .map((setup) => ({ setup, preferred: preferred.has(setup) }));
}

export const RAIL_IDS: readonly RailPresetId[] = RAIL_PRESETS.map((p) => p.id);

/** The shape of a fitted board, as the controls start. */
export function shapeOf(facts: BoardFacts): Shape {
  return {
    lengthCm: facts.lengthCm,
    widthCm: facts.maxWidthCm,
    volumeL: facts.volumeL,
    widePointOffsetCm: facts.widePointXCm - facts.lengthCm / 2,
    n12Ratio: facts.n12WidthCm / facts.maxWidthCm,
    t12Ratio: facts.t12WidthCm / facts.maxWidthCm,
    noseRockerCm: facts.noseRockerCm,
    tailRockerCm: facts.tailRockerCm,
    rails: { nose: 'template', center: 'template', tail: 'template' },
    finSetup: (facts.finSetup as FinSetup | undefined) ?? 'thruster',
  };
}

/** Reached within these, per value (cm, or ratio). */
const TOLERANCE: Record<NumberId, number> = {
  lengthCm: 0.05,
  widthCm: 0.05,
  volumeL: 0.02,
  widePointOffsetCm: 0.1,
  n12Ratio: 0.003,
  t12Ratio: 0.003,
  noseRockerCm: ROCKER_TOLERANCE_CM,
  tailRockerCm: ROCKER_TOLERANCE_CM,
};

const IN12_CM = 12 * 2.54;
const OUTLINE_ROUNDS = 4;

export class ShapeRejected extends Error {}

export interface ShapeResult {
  facts: BoardFacts;
  rules: RulesReport;
  geometry: { status: 'PASS' | 'WARNING' | 'FAIL'; fail: number; warning: number };
}

const smooth = (t: number) => t * t * (3 - 2 * t);

function knotInputs(knots: readonly Knot[]) {
  return knots.map((k, i) => ({
    source: i,
    end: k.end,
    tangentToPrev: k.tangentToPrev,
    tangentToNext: k.tangentToNext,
  }));
}

function edit(store: Store, op: 'outline' | 'bottom', knots: readonly Knot[]) {
  try {
    const r = applyBoardEdit(store, {
      operations: [
        op === 'outline'
          ? {
              op: 'replace_curve',
              target: { kind: 'outline' },
              spline: { knots: knotInputs(knots) },
            }
          : { op: 'replace_bottom_keep_foil', spline: { knots: knotInputs(knots) } },
      ],
    });
    if (!r.changed) throw new ShapeRejected(`the engine did not apply the new ${op}`);
  } catch (e) {
    if (e instanceof ShapeRejected) throw e;
    throw new ShapeRejected(`the engine refused the new ${op}: ${String(e)}`);
  }
}

const facts = (store: Store, extra: TemplateFacts) => measure(store.getState().board!, extra);

/** Moves every outline point along the board; the tips stay put. */
function moveWidePoint(board: BezierBoard, dCm: number, lengthCm: number): Knot[] {
  const x0 = board.outline.knots[0]!.end.x;
  const p = (v: Vec2): Vec2 => ({
    x: v.x + dCm * Math.sin((Math.PI * (v.x - x0)) / lengthCm),
    y: v.y,
  });
  return board.outline.knots.map((k) => ({
    ...k,
    end: p(k.end),
    tangentToPrev: p(k.tangentToPrev),
    tangentToNext: p(k.tangentToNext),
  }));
}

/**
 * Widens or narrows the outline on one side of the wide point only. Each
 * knot's end and both handles get the same factor, so smooth knots stay smooth.
 */
function scaleSide(board: BezierBoard, f: BoardFacts, side: 'nose' | 'tail', ratio: number) {
  const x0 = board.outline.knots[0]!.end.x;
  const wp = x0 + f.widePointXCm;
  const tip = side === 'nose' ? x0 + f.lengthCm : x0;
  const s = (x: number) => {
    const t = (x - wp) / (tip - wp);
    return t <= 0 ? 0 : smooth(Math.min(1, t));
  };
  const at12 = side === 'nose' ? tip - IN12_CM : tip + IN12_CM;
  const now = (side === 'nose' ? f.n12WidthCm : f.t12WidthCm) / f.maxWidthCm;
  const k = (ratio / now - 1) / Math.max(s(at12), 0.05);
  return board.outline.knots.map((kn) => {
    const fk = 1 + k * s(kn.end.x);
    const q = (v: Vec2): Vec2 => ({ x: v.x, y: kn.end.y * fk + (v.y - kn.end.y) * fk });
    return {
      ...kn,
      end: q(kn.end),
      tangentToPrev: q(kn.tangentToPrev),
      tangentToNext: q(kn.tangentToNext),
    };
  });
}

function zoneOf(position: number, lengthCm: number): RailZone {
  const u = position / lengthCm;
  return u < 1 / 3 ? 'tail' : u > 2 / 3 ? 'nose' : 'center';
}

/** Applies the whole shape to the fitted board; throws ShapeRejected on a critical failure. */
export function applyShape(
  store: Store,
  fitted: BezierBoard,
  shape: Shape,
  ranges: NumberRange[],
  rules: FamilyRules,
  extra: TemplateFacts,
): ShapeResult {
  for (const r of ranges) {
    const v = shape[r.id];
    if (!(v >= r.hard[0] - 1e-9 && v <= r.hard[1] + 1e-9))
      throw new TweakRefused(`${r.id} ${v} is outside ${r.ruleId} ${r.hard.join('-')}`);
  }
  const s = store.getState();
  s.load(fitted);
  const start = facts(store, extra);
  const off = (id: NumberId, now: number) => Math.abs(shape[id] - now) >= TOLERANCE[id];

  // 1. Length and width.
  if (off('lengthCm', start.lengthCm) || off('widthCm', start.maxWidthCm)) {
    const fW = shape.widthCm / start.maxWidthCm;
    s.scaleBoard(shape.lengthCm / start.lengthCm, fW, fW, 'keep');
  }

  // 2. Outline: wide point, then each side. They move one another a little,
  // so all three are corrected together, a few rounds at most.
  for (let i = 0; i < OUTLINE_ROUNDS; i++) {
    let f = facts(store, extra);
    const wp = f.widePointXCm - f.lengthCm / 2;
    const n12 = f.n12WidthCm / f.maxWidthCm;
    const t12 = f.t12WidthCm / f.maxWidthCm;
    if (!off('widePointOffsetCm', wp) && !off('n12Ratio', n12) && !off('t12Ratio', t12)) break;
    if (off('widePointOffsetCm', wp)) {
      edit(
        store,
        'outline',
        moveWidePoint(store.getState().board!, shape.widePointOffsetCm - wp, f.lengthCm),
      );
      f = facts(store, extra);
    }
    for (const side of ['nose', 'tail'] as const) {
      const id = side === 'nose' ? 'n12Ratio' : 't12Ratio';
      const now = (side === 'nose' ? f.n12WidthCm : f.t12WidthCm) / f.maxWidthCm;
      if (!off(id, now)) continue;
      edit(store, 'outline', scaleSide(store.getState().board!, f, side, shape[id]));
      f = facts(store, extra);
    }
  }

  // 3. Rocker.
  const r = rockerOf(store.getState().board!);
  if (off('noseRockerCm', r.noseCm) || off('tailRockerCm', r.tailCm)) {
    const b = store.getState().board!;
    edit(store, 'bottom', rockerBottom(b, shape));
  }

  // 4. Rails, by zone.
  const b4 = store.getState().board!;
  const len = facts(store, extra).lengthCm;
  b4.crossSections.forEach((cs, i) => {
    const choice = shape.rails[zoneOf(cs.position, len)];
    if (choice !== 'template') s.applyRailPreset(i, choice);
  });

  // 5. Fins.
  if (store.getState().board!.fins.setup !== shape.finSetup) s.setFinSetup(shape.finSetup);

  // 6. Volume: the thickness follows.
  s.setTargetVolume(shape.volumeL);

  const board = store.getState().board!;
  const out = measure(board, extra);
  const report = validateBoard(board, [], {
    targets: {
      lengthCm: shape.lengthCm,
      maxWidthCm: shape.widthCm,
      volumeL: shape.volumeL,
      volumeToleranceL: 0.01,
    },
  });
  if (report.geometryStatus === 'FAIL')
    throw new ShapeRejected(`critical geometry check failed (${report.summary.fail})`);
  return {
    facts: out,
    rules: checkFamilyRules(rules, out),
    geometry: {
      status: report.geometryStatus,
      fail: report.summary.fail,
      warning: report.summary.warning,
    },
  };
}
