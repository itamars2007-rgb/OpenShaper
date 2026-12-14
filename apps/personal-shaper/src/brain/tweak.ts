/**
 * Shape tweaks on a fitted board: nose and tail rocker, inside the family's hard
 * limits. The new bottom is installed with the engine's own WP9 operation
 * (`replace_bottom_keep_foil`: the deck follows, every thickness is kept), then the
 * volume is set back to the fit's target. Engine code is used as-is (Projects/15 §3).
 */
import { splineFromKnots, type BezierBoard, type Knot, type Vec2 } from '@openshaper/kernel';
import type { createBoardStore } from '@openshaper/store';
import { applyBoardEdit } from '@ps-web/board-edit';
import { computeBoardMetrics } from '@ps-web/board-metrics';
import { validateBoard } from '@ps-web/board-validate';
import { measure, type TemplateFacts } from './apply';
import { checkFamilyRules, type BoardFacts, type RulesReport } from './rules-check';
import type { FamilyRules, RangeRule } from './types';

type Store = ReturnType<typeof createBoardStore>;

export type TweakId = 'noseRockerCm' | 'tailRockerCm';
export type Tweaks = Record<TweakId, number>;

export interface TweakRange {
  id: TweakId;
  ruleId: string;
  /** The slider's ends: the family's hard limits. */
  hard: [number, number];
  /** Inside this band the rules give no warning. */
  soft: [number, number];
  evidence: string;
}

const TWEAK_RULES: Record<TweakId, string> = { noseRockerCm: 'G-RN', tailRockerCm: 'G-RT' };

/** Slider ranges straight from the family's rules file. */
export function tweakRanges(rules: FamilyRules): TweakRange[] {
  return (Object.keys(TWEAK_RULES) as TweakId[]).map((id) => {
    const r = rules.rules.find((x) => x.id === TWEAK_RULES[id]) as RangeRule | undefined;
    if (!r) throw new Error(`rules file has no ${TWEAK_RULES[id]}`);
    return { id, ruleId: r.id, hard: r.hard, soft: r.soft ?? r.hard, evidence: r.evidence };
  });
}

/** Rocker heights are reached within this (cm). */
export const ROCKER_TOLERANCE_CM = 0.02;
const MAX_ROUNDS = 6;

interface Rocker {
  noseCm: number;
  tailCm: number;
  lowX: number;
  lowY: number;
}

function rockerOf(board: BezierBoard): Rocker {
  const r = computeBoardMetrics(board).stringerRocker;
  return {
    noseCm: r.aboveLowest.noseTipCm,
    tailCm: r.aboveLowest.tailTipCm,
    lowX: r.lowestPoint.xFromTailCm,
    lowY: r.lowestPoint.heightCm,
  };
}

/**
 * Every bottom point's height above the lowest point is multiplied: by fNose on
 * the nose side of the lowest point, by fTail on the tail side. Lengths and the
 * x of every point are kept, so the outline and the stations do not move.
 */
function scaleBottom(knots: readonly Knot[], r: Rocker, fNose: number, fTail: number): Knot[] {
  const p = (v: Vec2): Vec2 => ({
    x: v.x,
    y: r.lowY + (v.y - r.lowY) * (v.x >= r.lowX ? fNose : fTail),
  });
  return knots.map((k) => ({
    ...k,
    end: p(k.end),
    tangentToPrev: p(k.tangentToPrev),
    tangentToNext: p(k.tangentToNext),
  }));
}

/** The bottom knots that give the requested rocker (a few rounds of correction). */
export function rockerBottom(board: BezierBoard, target: Tweaks): Knot[] {
  let knots = [...board.bottom.knots];
  for (let i = 0; i < MAX_ROUNDS; i++) {
    const r = rockerOf({ ...board, bottom: splineFromKnots(knots) });
    const dn = target.noseRockerCm - r.noseCm;
    const dt = target.tailRockerCm - r.tailCm;
    if (Math.abs(dn) < ROCKER_TOLERANCE_CM / 2 && Math.abs(dt) < ROCKER_TOLERANCE_CM / 2) break;
    knots = scaleBottom(knots, r, target.noseRockerCm / r.noseCm, target.tailRockerCm / r.tailCm);
  }
  return knots;
}

export interface TweakResult {
  facts: BoardFacts;
  rules: RulesReport;
  geometry: { status: 'PASS' | 'WARNING' | 'FAIL'; fail: number; warning: number };
}

export class TweakRefused extends Error {}

/**
 * Starts again from the fitted board each time (tweaks never pile up), applies
 * the rocker, puts the volume back, and checks the result like a fit.
 */
export function applyTweaks(
  store: Store,
  fitted: BezierBoard,
  tweaks: Tweaks,
  ranges: TweakRange[],
  rules: FamilyRules,
  extra: TemplateFacts,
  targets: { lengthCm: number; widthCm: number; volumeL: number },
): TweakResult {
  for (const r of ranges) {
    const v = tweaks[r.id];
    if (!(v >= r.hard[0] && v <= r.hard[1]))
      throw new TweakRefused(`${r.id} ${v} is outside ${r.ruleId} ${r.hard.join('-')}`);
  }
  const s = store.getState();
  s.load(fitted);
  const now = rockerOf(fitted);
  if (
    Math.abs(now.noseCm - tweaks.noseRockerCm) >= ROCKER_TOLERANCE_CM ||
    Math.abs(now.tailCm - tweaks.tailRockerCm) >= ROCKER_TOLERANCE_CM
  ) {
    const knots = rockerBottom(fitted, tweaks);
    const report = applyBoardEdit(store, {
      operations: [
        {
          op: 'replace_bottom_keep_foil',
          spline: {
            knots: knots.map((k, i) => ({
              source: i,
              end: k.end,
              tangentToPrev: k.tangentToPrev,
              tangentToNext: k.tangentToNext,
            })),
          },
        },
      ],
    });
    if (!report.changed) throw new TweakRefused('the engine did not apply the new rocker');
    store.getState().setTargetVolume(targets.volumeL);
  }
  const board = store.getState().board!;
  const facts = measure(board, extra);
  const report = validateBoard(board, [], {
    targets: {
      lengthCm: targets.lengthCm,
      maxWidthCm: targets.widthCm,
      volumeL: targets.volumeL,
      volumeToleranceL: 0.01,
    },
  });
  return {
    facts,
    rules: checkFamilyRules(rules, facts),
    geometry: {
      status: report.geometryStatus,
      fail: report.summary.fail,
      warning: report.summary.warning,
    },
  };
}
