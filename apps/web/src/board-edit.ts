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
  getThickness,
  getVolume,
  type BezierBoard,
} from '@openshaper/kernel';
import type { BoardState } from '@openshaper/store';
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

export type OperationReport =
  | ({ op: 'replace_curve' } & ReplaceCurveReport)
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

function runSectionOperation(
  work: StoreApi<BoardState>,
  o: Exclude<BoardEditOperation, { op: 'replace_curve' }>,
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
      } else reports.push(runSectionOperation(work, o));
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
