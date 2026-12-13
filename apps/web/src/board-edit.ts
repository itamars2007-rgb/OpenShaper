// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `edit_board_curves` (stage E-c, REQ-04): several curve and cross-section edits as ONE
 * operation.
 *
 * Every operation runs, in order, on an isolated copy of the document (the same copy a
 * dry run uses), through the very code the single-step tools use — so knot matching,
 * locks, junction rules and the cross-section adjust pass behave exactly as they do one
 * at a time. Intermediate states may be invalid (rebuilding a rocker means the bottom
 * crosses the old deck for a moment). Only the final board is validated, with
 * `validateBoard`; then, if the live document is still the one the edit started from,
 * it is installed as one undo step. Any failure leaves the live document, history and
 * selection untouched.
 *
 * Validation gate (approved 2026-12-12, Projects/04 §8): the edit is refused only for a
 * critical (E) check that fails now and did not fail before it. A failure the board
 * already had is reported but does not block, so an imported board can be repaired in
 * steps. NOT_RUN never blocks; it is listed as a qualification.
 */
import {
  getLength,
  getMaxWidth,
  getRockerAtPos,
  getThickness,
  getThicknessAtPos,
  getVolume,
  splineFromKnots,
  splitCurve,
  xValue,
  type BezierBoard,
  type Knot,
} from '@openshaper/kernel';
import { fitDeckToMap, type BoardState } from '@openshaper/store';
import type { StoreApi } from 'zustand/vanilla';
import { validateBoard, type ValidateTargets, type ValidationCheck } from './board-validate';
import {
  CurveEditError,
  applyCurveReplacement,
  curveRevision,
  isolatedStore,
  type ReplaceCurveReport,
  type ReplaceCurveRequest,
} from './curve-edit';

export const MAX_OPERATIONS = 50;
export const editLabel = (n: number): string =>
  `Claude: Edit curves (${n} operation${n === 1 ? '' : 's'})`;

export type BoardEditOperation =
  | {
      op: 'replace_curve';
      target: ReplaceCurveRequest['target'];
      spline: ReplaceCurveRequest['spline'];
    }
  | {
      /** WP9 9d (REQ-03): a new bottom, with the deck moved so every thickness is kept. */
      op: 'replace_bottom_keep_foil';
      spline: ReplaceCurveRequest['spline'];
    }
  | { op: 'add_cross_section'; position: number }
  | { op: 'move_cross_section'; index: number; position: number }
  | { op: 'delete_cross_section'; index: number };

export interface BoardEditRequest {
  operations: BoardEditOperation[];
  /** Keyed `outline`, `bottom`, `deck` or `crossSection:<i>`; checked against the document before the first operation. */
  expectedRevisions?: Record<string, string>;
  dryRun?: boolean;
  targets?: ValidateTargets;
}

export interface SectionOperationReport {
  readonly op: 'add_cross_section' | 'move_cross_section' | 'delete_cross_section';
  readonly changed: boolean;
  readonly index: number;
  readonly requestedPosition?: number;
  readonly appliedPosition?: number;
  readonly sectionCount: number;
  readonly warnings: string[];
}

export interface KeepFoilReport {
  readonly op: 'replace_bottom_keep_foil';
  readonly changed: boolean;
  readonly bottom: ReplaceCurveReport;
  readonly deck: ReplaceCurveReport;
  /** Thickness after minus before: the largest change along the board and at the stations. */
  readonly foil: {
    readonly maxChangeCm: number;
    readonly atCm: number;
    /** Deck knots added because the fit alone missed FOIL_TOLERANCE_CM (x of each, cm). */
    readonly addedDeckKnotsAtCm: number[];
    readonly stations: { id: string; xCm: number; beforeCm: number; afterCm: number }[];
  };
}

export type OperationReport =
  | ({ op: 'replace_curve' } & ReplaceCurveReport)
  | KeepFoilReport
  | SectionOperationReport;

interface Dimensions {
  lengthCm: number;
  maxWidthCm: number;
  thicknessCm: number;
  volumeL: number;
}

export interface BoardEditReport {
  readonly changed: boolean;
  readonly dryRun: boolean;
  readonly operations: OperationReport[];
  readonly curves: { name: string; revisionBefore: string; revisionAfter: string }[];
  readonly dimensions: { before: Dimensions; after: Dimensions };
  readonly validation: {
    geometryStatus: string;
    /** E checks failing after the edit that already failed before it (reported, not blocking). */
    preExistingFailures: string[];
    notOk: { code: string; type: string; status: string }[];
    qualifications: readonly string[];
  };
  readonly undo: { readonly label: string | null; readonly available: boolean };
}

/** Test hook: runs after validation, right before the live document is checked and committed. */
export interface BoardEditInternals {
  beforeCommit?: () => void;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const dimensions = (b: BezierBoard): Dimensions => ({
  lengthCm: getLength(b),
  maxWidthCm: getMaxWidth(b),
  thicknessCm: getThickness(b),
  volumeL: getVolume(b) / 1000,
});

const curvesOf = (b: BezierBoard): { name: string; revision: string }[] => [
  { name: 'outline', revision: curveRevision(b.outline) },
  { name: 'bottom', revision: curveRevision(b.bottom) },
  { name: 'deck', revision: curveRevision(b.deck) },
  ...b.crossSections.map((c, i) => ({
    name: `crossSection:${i}`,
    revision: curveRevision(c.spline),
  })),
];

function validateRequest(req: unknown): asserts req is BoardEditRequest {
  if (!isObj(req)) throw new CurveEditError('INVALID_REQUEST', 'request must be an object');
  const ops = req.operations;
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_OPERATIONS)
    throw new CurveEditError(
      'INVALID_REQUEST',
      `operations must be an array of 1..${MAX_OPERATIONS}`,
    );
  ops.forEach((o, i) => {
    if (!isObj(o)) throw new CurveEditError('INVALID_REQUEST', `operation ${i} must be an object`);
    switch (o.op) {
      case 'replace_curve':
        if (!isObj(o.target) || o.spline === undefined)
          throw new CurveEditError(
            'INVALID_REQUEST',
            `operation ${i}: replace_curve needs target and spline`,
          );
        break;
      case 'replace_bottom_keep_foil':
        if (!isObj(o.spline))
          throw new CurveEditError(
            'INVALID_REQUEST',
            `operation ${i}: replace_bottom_keep_foil needs spline (the new bottom)`,
          );
        break;
      case 'add_cross_section':
        if (typeof o.position !== 'number' || !Number.isFinite(o.position))
          throw new CurveEditError(
            'INVALID_REQUEST',
            `operation ${i}: position must be a finite number`,
          );
        break;
      case 'move_cross_section':
        if (
          !Number.isInteger(o.index) ||
          typeof o.position !== 'number' ||
          !Number.isFinite(o.position)
        )
          throw new CurveEditError(
            'INVALID_REQUEST',
            `operation ${i}: move_cross_section needs an integer index and a finite position`,
          );
        break;
      case 'delete_cross_section':
        if (!Number.isInteger(o.index))
          throw new CurveEditError('INVALID_REQUEST', `operation ${i}: index must be an integer`);
        break;
      default:
        throw new CurveEditError(
          'INVALID_REQUEST',
          `operation ${i}: unknown op ${JSON.stringify(o.op)}`,
        );
    }
  });
  if (req.dryRun !== undefined && typeof req.dryRun !== 'boolean')
    throw new CurveEditError('INVALID_REQUEST', 'dryRun must be a boolean');
  if (req.expectedRevisions !== undefined) {
    if (!isObj(req.expectedRevisions))
      throw new CurveEditError('INVALID_REQUEST', 'expectedRevisions must be an object');
    for (const [k, v] of Object.entries(req.expectedRevisions))
      if (typeof v !== 'string' || !/^(outline|bottom|deck|crossSection:\d+)$/.test(k))
        throw new CurveEditError(
          'INVALID_REQUEST',
          `expectedRevisions: bad entry ${JSON.stringify(k)}`,
        );
  }
  if (req.targets !== undefined && !isObj(req.targets))
    throw new CurveEditError('INVALID_REQUEST', 'targets must be an object');
}

const IN = 2.54;
/** Thickness is compared this far in from the ends: the end walls are not foil. */
const FOIL_EDGE_CM = 0.5;
/** REQ-03: every thickness within this of the original (Projects/00 §8). */
export const FOIL_TOLERANCE_CM = 0.01;
/** At most this many deck knots are added to reach it (approved 2026-12-14, Projects/13 §4). */
export const MAX_ADDED_DECK_KNOTS = 3;

/** Largest |thickness change| between two boards of the same length, off the end walls. */
function foilChange(before: BezierBoard, after: BezierBoard): { max: number; at: number } {
  const length = getLength(before);
  let max = 0;
  let at = 0;
  for (let x = FOIL_EDGE_CM; x <= length - FOIL_EDGE_CM + 1e-9; x += 0.1) {
    const d = Math.abs(getThicknessAtPos(after, x) - getThicknessAtPos(before, x));
    if (d > max) {
      max = d;
      at = x;
    }
  }
  return { max, at };
}

/** The deck with one knot inserted at x by de Casteljau: the same curve, one more knot. */
function splitDeckAt(b: BezierBoard, x: number): { board: BezierBoard; index: number } | null {
  const ks = b.deck.knots;
  for (let i = 0; i + 1 < ks.length; i++) {
    const x0 = ks[i]!.end.x;
    const x1 = ks[i + 1]!.end.x;
    if (Math.abs(x1 - x0) < 1e-6 || x <= Math.min(x0, x1) + 0.5 || x >= Math.max(x0, x1) - 0.5)
      continue;
    const c = b.deck.coeffs[i]!;
    let lo = 0;
    let hi = 1;
    const rising = x1 > x0;
    for (let j = 0; j < 60; j++) {
      const mid = (lo + hi) / 2;
      if (xValue(c, mid) < x === rising) lo = mid;
      else hi = mid;
    }
    const sp = splitCurve(b.deck.curves[i]!, (lo + hi) / 2);
    const knots: Knot[] = [
      ...ks.slice(0, i),
      { ...ks[i]!, tangentToNext: sp.startTangentToNext },
      { ...sp.mid, continuous: true, other: false },
      { ...ks[i + 1]!, tangentToPrev: sp.endTangentToPrev },
      ...ks.slice(i + 2),
    ];
    return { board: { ...b, deck: splineFromKnots(knots) }, index: i + 1 };
  }
  return null;
}

/**
 * Replace the bottom, then fit the deck to "new rocker + old thickness" (deck-foil-fit.ts:
 * knot ends exact, smooth knots stay smooth, handles within ±25 %). Two ordinary curve
 * replacements on the working copy, so knot matching, locks and junction rules are the
 * single-step tools' own.
 */
function runKeepFoil(
  work: StoreApi<BoardState>,
  o: Extract<BoardEditOperation, { op: 'replace_bottom_keep_foil' }>,
): KeepFoilReport {
  const old = work.getState().board!;
  const bottom = applyCurveReplacement(work, {
    target: { kind: 'bottom' },
    spline: o.spline,
    allowInvalidResult: true,
  });
  const mid = work.getState().board!;
  const length = getLength(old);
  // Defensive: the outline sets the length and the junction rules pin the bottom's end to
  // it, so a bottom replacement should never change it. If it ever did, the thicknesses
  // below would be compared at the wrong places.
  if (Math.abs(getLength(mid) - length) > 1e-6)
    throw new CurveEditError(
      'INVALID_REQUEST',
      'replace_bottom_keep_foil keeps the length: the new bottom must end where the old one did',
    );
  const clampX = (x: number) => Math.max(0, Math.min(length, x));
  const map = (x: number, y: number) =>
    getRockerAtPos(mid, clampX(x)) + (y - getRockerAtPos(old, clampX(x)));

  // Fit; if the foil is still off by more than the tolerance, split the original deck where
  // the error is worst (the shape is unchanged) and fit again.
  let src = old;
  let sources: (number | 'new')[] = old.deck.knots.map((_, i) => i);
  const added: number[] = [];
  let knots = fitDeckToMap(src, map);
  let change = foilChange(old, { ...mid, deck: splineFromKnots(knots) });
  let kept = { knots, sources, added: [] as number[], change };
  // Where to split. The thickness to keep is "new rocker − old rocker" added to the deck,
  // and that difference changes character at the bottom's knots (old and new), so the
  // bottom knot nearest the worst error is one candidate; the error's own x is the other.
  // Each is fitted and the better one taken. One knot can move the worst error elsewhere
  // without lowering it, so the search goes on to the limit and keeps the best state seen.
  const bottomXs = [...old.bottom.knots, ...mid.bottom.knots]
    .map((k) => k.end.x)
    .filter((x) => x > FOIL_EDGE_CM && x < length - FOIL_EDGE_CM);
  while (change.max > FOIL_TOLERANCE_CM && added.length < MAX_ADDED_DECK_KNOTS) {
    const free = bottomXs.filter((x) => src.deck.knots.every((k) => Math.abs(k.end.x - x) > 0.5));
    const near = free.sort((p, q) => Math.abs(p - change.at) - Math.abs(q - change.at))[0];
    const candidates = near === undefined ? [change.at] : [near, change.at];
    let best: {
      at: number;
      split: { board: BezierBoard; index: number };
      knots: Knot[];
      change: { max: number; at: number };
    } | null = null;
    for (const at of candidates) {
      const split = splitDeckAt(src, at);
      if (!split) continue;
      const k = fitDeckToMap(split.board, map);
      const c = foilChange(old, { ...mid, deck: splineFromKnots(k) });
      if (!best || c.max < best.change.max) best = { at, split, knots: k, change: c };
    }
    if (!best) break;
    src = best.split.board;
    sources = [...sources.slice(0, best.split.index), 'new', ...sources.slice(best.split.index)];
    added.push(best.at);
    knots = best.knots;
    change = best.change;
    if (change.max < kept.change.max) kept = { knots, sources, added: [...added], change };
  }
  ({ knots, sources, change } = kept);
  added.splice(0, added.length, ...kept.added);

  const deck = applyCurveReplacement(work, {
    target: { kind: 'deck' },
    spline: {
      knots: knots.map((k, i) => ({
        source: sources[i]!,
        end: k.end,
        tangentToPrev: k.tangentToPrev,
        tangentToNext: k.tangentToNext,
        continuous: k.continuous,
      })),
    },
    allowInvalidResult: true,
  });
  const result = work.getState().board!;
  const final = foilChange(old, result);
  const maxChange = final.max;
  const atCm = final.at;
  const stations = (
    [
      ['T6', 6 * IN],
      ['T12', 12 * IN],
      ['T24', 24 * IN],
      ['C', length / 2],
      ['N24', length - 24 * IN],
      ['N12', length - 12 * IN],
      ['N6', length - 6 * IN],
    ] as const
  )
    .filter(([, x]) => x > 0 && x < length)
    .map(([id, x]) => ({
      id,
      xCm: x,
      beforeCm: getThicknessAtPos(old, x),
      afterCm: getThicknessAtPos(result, x),
    }));
  return {
    op: 'replace_bottom_keep_foil',
    changed: result !== old,
    bottom: { ...bottom, undo: { label: null, available: false } },
    deck: { ...deck, undo: { label: null, available: false } },
    foil: { maxChangeCm: maxChange, atCm, addedDeckKnotsAtCm: added, stations },
  };
}

function runSectionOperation(
  work: StoreApi<BoardState>,
  o: Exclude<BoardEditOperation, { op: 'replace_curve' } | { op: 'replace_bottom_keep_foil' }>,
): SectionOperationReport {
  const s = work.getState();
  const b = s.board!;
  const n = b.crossSections.length;
  const length = getLength(b);
  const warnings: string[] = [];
  if (o.op !== 'delete_cross_section' && !(o.position > 0 && o.position < length))
    throw new CurveEditError('INVALID_POSITION', `position must be inside (0, ${length}) cm`);
  if (o.op !== 'add_cross_section' && !(o.index > 0 && o.index < n - 1))
    throw new CurveEditError(
      'INVALID_INDEX',
      `index must be 1..${n - 2} (0 and ${n - 1} are the tail/nose ends)`,
    );

  let index: number;
  if (o.op === 'add_cross_section') {
    index = s.addCrossSection(o.position);
    if (index < 0)
      throw new CurveEditError('NOT_APPLIED', 'could not insert a cross-section there');
  } else if (o.op === 'move_cross_section') {
    index = o.index;
    s.moveCrossSection(o.index, o.position);
  } else {
    if (n <= 3) throw new CurveEditError('NOT_APPLIED', 'keep at least one real cross-section');
    index = o.index;
    s.deleteCrossSection(o.index);
  }
  const after = work.getState();
  if (after.rejectedEdit && after.board === b)
    throw new CurveEditError(
      'SECTION_OUT_OF_RANGE',
      'the edit would leave interior cross-sections outside the board',
      after.rejectedEdit.sections,
    );
  const ab = after.board!;
  const report: SectionOperationReport = {
    op: o.op,
    changed: ab !== b,
    index,
    sectionCount: ab.crossSections.length,
    warnings,
  };
  if (o.op === 'delete_cross_section') return report;
  const applied = ab.crossSections[index]?.position;
  if (
    o.op === 'move_cross_section' &&
    applied !== undefined &&
    Math.abs(applied - o.position) > 1e-9
  )
    warnings.push(
      `position clamped between the neighbouring sections: requested ${o.position}, applied ${applied}`,
    );
  return { ...report, requestedPosition: o.position, appliedPosition: applied };
}

const failingE = (checks: readonly ValidationCheck[]): Set<string> =>
  new Set(checks.filter((c) => c.type === 'E' && c.status === 'FAIL').map((c) => c.code));

export function applyBoardEdit(
  store: StoreApi<BoardState>,
  req: BoardEditRequest,
  internals: BoardEditInternals = {},
): BoardEditReport {
  validateRequest(req);
  const state = store.getState();
  const start = state.board;
  if (!start) throw new CurveEditError('NO_BOARD', 'no board loaded');
  if (state.editing)
    throw new CurveEditError(
      'BUSY',
      'an interactive edit is in progress in the app; finish it first',
    );
  const startRefs = state.refPoints;
  const startAdjust = state.adjustThickness;

  const curvesBefore = curvesOf(start);
  for (const [name, expected] of Object.entries(req.expectedRevisions ?? {})) {
    const cur = curvesBefore.find((c) => c.name === name);
    if (!cur) throw new CurveEditError('INVALID_REQUEST', `expectedRevisions: no curve ${name}`);
    if (cur.revision !== expected)
      throw new CurveEditError('STALE', `${name} changed since it was read; read it again`, {
        curve: name,
        expectedRevision: expected,
        revision: cur.revision,
      });
  }

  // Run every operation on an isolated copy; the live store is not touched until commit.
  const work = isolatedStore(state);
  const reports: OperationReport[] = [];
  req.operations.forEach((o, i) => {
    try {
      if (o.op === 'replace_curve') {
        const r = applyCurveReplacement(work, {
          target: o.target,
          spline: o.spline,
          allowInvalidResult: true,
        });
        reports.push({ op: 'replace_curve', ...r, undo: { label: null, available: false } });
      } else if (o.op === 'replace_bottom_keep_foil') reports.push(runKeepFoil(work, o));
      else reports.push(runSectionOperation(work, o));
    } catch (e) {
      const code = e instanceof CurveEditError ? e.code : 'APPLY_FAILED';
      throw new CurveEditError(
        'OPERATION_FAILED',
        `operation ${i} (${o.op}) failed: ${e instanceof Error ? e.message : String(e)}`,
        {
          index: i,
          code,
          details: e instanceof CurveEditError ? e.details : undefined,
          completed: reports,
        },
      );
    }
  });

  const result = work.getState().board!;
  const changed = result !== start;
  const curvesAfter = curvesOf(result);
  const curves = curvesAfter
    .map((c) => ({
      name: c.name,
      revisionBefore: curvesBefore.find((b) => b.name === c.name)?.revision ?? '',
      revisionAfter: c.revision,
    }))
    .filter(
      (c) =>
        c.revisionBefore !== c.revisionAfter ||
        result.crossSections.length !== start.crossSections.length,
    );

  // Final validation: refuse only critical checks this edit newly breaks.
  const after = validateBoard(result, work.getState().refPoints, { targets: req.targets });
  let preExisting: string[] = [];
  const failingAfter = failingE(after.checks);
  if (failingAfter.size) {
    const before = failingE(validateBoard(start, startRefs, { targets: req.targets }).checks);
    const newly = [...failingAfter].filter((c) => !before.has(c));
    preExisting = [...failingAfter].filter((c) => before.has(c));
    if (newly.length)
      throw new CurveEditError(
        'FINAL_STATE_INVALID',
        'the edited board fails critical geometry checks it passed before; nothing was changed',
        after.checks
          .filter((c) => newly.includes(c.code))
          .map((c) => ({
            code: c.code,
            title: c.title,
            value: c.value,
            tolerance: c.tolerance,
            details: c.details,
          })),
      );
  }

  const base = {
    changed,
    dryRun: !!req.dryRun,
    operations: reports,
    curves,
    dimensions: { before: dimensions(start), after: dimensions(result) },
    validation: {
      geometryStatus: after.geometryStatus,
      preExistingFailures: preExisting,
      notOk: after.checks
        .filter((c) => c.status === 'FAIL' || c.status === 'WARNING')
        .map((c) => ({ code: c.code, type: c.type, status: c.status })),
      qualifications: after.qualifications,
    },
  };

  if (req.dryRun || !changed)
    return { ...base, undo: { label: null, available: store.getState().past.length > 0 } };

  internals.beforeCommit?.();
  const live = store.getState();
  if (live.board !== start || live.refPoints !== startRefs || live.adjustThickness !== startAdjust)
    throw new CurveEditError(
      'DOCUMENT_CHANGED',
      'the board changed in the app while the edit was being prepared; read it again',
    );
  if (live.editing)
    throw new CurveEditError(
      'BUSY',
      'an interactive edit is in progress in the app; finish it first',
    );
  const label = editLabel(req.operations.length);
  if (!live.commitExternalEdit(result, work.getState().refPoints, label)) {
    const rejected = store.getState().rejectedEdit;
    throw new CurveEditError('NOT_APPLIED', 'the app refused the edit', rejected ?? undefined);
  }
  return { ...base, undo: { label, available: store.getState().canUndo() } };
}
