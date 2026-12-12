// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * replace_curve, stage D: replace one curve of the open board without losing what the
 * caller did not mean to change.
 *
 * Two layers, kept apart so a server can reuse the first:
 *   - {@link planCurveReplacement} is pure: current spline + request → the new knots, or
 *     a {@link CurveEditError}. It decides which new knot is which old knot.
 *   - {@link applyCurveReplacement} runs a plan against a board store: one undo step,
 *     post-checks, and an exact rollback (board and history) when anything fails.
 *
 * Matching new knots to old ones never rests on the index alone:
 *   - Explicit: every knot names its `source` (an index in the current curve, or 'new').
 *     Sources must be unique and in order. Omitted fields are inherited from the source.
 *   - Legacy (no `source` anywhere, the original call shape): a knot is the old knot
 *     whose end point it repeats exactly (within {@link POSITION_TOLERANCE_CM}). A knot
 *     that matches nothing is new, unless an old knot that also went unmatched carries
 *     a lock or the `other` flag: then the call is ambiguous (was that knot moved, or
 *     removed?) and is refused until the caller says, by `source` or by giving `other`
 *     and `lock` explicitly.
 */
import {
  getLength,
  getThicknessAtPos,
  getVolume,
  knot,
  knotLock,
  splineFromKnots,
  vec2,
  type BezierBoard,
  type Knot,
  type KnotLock,
  type Spline,
  type Vec2,
} from '@openshaper/kernel';
import {
  createBoardStore,
  getTargetSpline,
  type BoardState,
  type SplineTarget,
} from '@openshaper/store';
import type { StoreApi } from 'zustand/vanilla';

/** Two end points closer than this are the same knot (cm). */
export const POSITION_TOLERANCE_CM = 1e-6;
/** A handle may deviate this much (radians) from its lock direction. */
export const LOCK_ANGLE_TOLERANCE_RAD = 1e-6;
const HANDLE_ZERO_CM = 1e-9;
const COORD_LIMIT_CM = 1000;
const MAX_KNOTS = 100;
export const REPLACE_LABEL = 'Claude: Replace curve';
export const REPLACE_SECTION_LABEL = 'Claude: Replace cross-section';

export class CurveEditError extends Error {
  constructor(
    readonly code: string,
    text: string,
    readonly details?: unknown,
  ) {
    super(`${code}: ${text}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`);
    this.name = 'CurveEditError';
  }
}

// --- input -------------------------------------------------------------------

export interface PointInput {
  x: number;
  y: number;
}
export interface LockInput {
  prev?: PointInput;
  next?: PointInput;
}
export interface KnotInput {
  /** Index of the knot in the current curve this one replaces, or 'new'. */
  source?: number | 'new';
  end?: PointInput;
  tangentToPrev?: PointInput;
  tangentToNext?: PointInput;
  continuous?: boolean;
  other?: boolean;
  /** Handle directions to keep; null removes a lock; omitted keeps the source's. */
  lock?: LockInput | null;
}
export interface ReplaceCurveRequest {
  target: SplineTarget;
  spline: { knots: KnotInput[] };
  /** The `revision` get_curve returned; the edit is refused if the curve changed since. */
  expectedRevision?: string;
  /** Validate and report without changing the board or its history. */
  dryRun?: boolean;
  /**
   * Accept a result that fails the board checks (e.g. deck below bottom), reporting the
   * problems as warnings. For multi-curve rebuilds whose intermediate steps cannot all be
   * valid; check the board when the sequence is done. Non-finite geometry is always refused.
   */
  allowInvalidResult?: boolean;
}

export interface KnotMatch {
  readonly newIndex: number;
  readonly source: number | null;
  readonly how: 'explicit' | 'position' | 'new' | 'explicit-attributes';
}

export interface CurvePlan {
  readonly knots: Knot[];
  readonly mode: 'explicit' | 'legacy';
  readonly matches: KnotMatch[];
  /** Indices (in the current curve) of knots that are not in the new one. */
  readonly removed: number[];
  readonly warnings: string[];
}

// --- helpers -----------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const point = (v: unknown, what: string): Vec2 => {
  if (
    !isObj(v) ||
    typeof v.x !== 'number' ||
    typeof v.y !== 'number' ||
    !Number.isFinite(v.x) ||
    !Number.isFinite(v.y)
  )
    throw new CurveEditError('INVALID_POINT', `${what} must be {x, y} with finite numbers`);
  if (Math.abs(v.x) > COORD_LIMIT_CM || Math.abs(v.y) > COORD_LIMIT_CM)
    throw new CurveEditError('INVALID_POINT', `${what} is beyond ±${COORD_LIMIT_CM} cm`);
  return vec2(v.x, v.y);
};

const direction = (v: unknown, what: string): Vec2 => {
  const p = point(v, what);
  const len = Math.hypot(p.x, p.y);
  if (len < 1e-9) throw new CurveEditError('INVALID_LOCK', `${what} must be a non-zero direction`);
  // A direction that is already unit (as get_curve returns it) is kept bit for bit:
  // normalising it again would change its last digits and turn a no-op into an edit.
  if (Math.abs(len - 1) <= 1e-12) return p;
  return vec2(p.x / len, p.y / len);
};

const parseLock = (v: unknown, what: string): KnotLock | undefined => {
  if (v === null) return undefined;
  if (!isObj(v)) throw new CurveEditError('INVALID_LOCK', `${what} must be {prev?, next?} or null`);
  for (const k of Object.keys(v))
    if (k !== 'prev' && k !== 'next')
      throw new CurveEditError('INVALID_LOCK', `${what} has unknown field "${k}"`);
  const lock = knotLock(
    v.prev === undefined ? undefined : direction(v.prev, `${what}.prev`),
    v.next === undefined ? undefined : direction(v.next, `${what}.next`),
  );
  if (!lock)
    throw new CurveEditError(
      'INVALID_LOCK',
      `${what} names no direction; use null to remove a lock`,
    );
  return lock;
};

const same = (a: Vec2, b: Vec2) => a.x === b.x && a.y === b.y;
const near = (a: Vec2, b: Vec2, tol = POSITION_TOLERANCE_CM) =>
  Math.hypot(a.x - b.x, a.y - b.y) <= tol;
const lockEqual = (a?: KnotLock, b?: KnotLock) =>
  (!a && !b) ||
  (!!a &&
    !!b &&
    !!a.prev === !!b.prev &&
    !!a.next === !!b.next &&
    (!a.prev || same(a.prev, b.prev!)) &&
    (!a.next || same(a.next, b.next!)));

export const knotsEqual = (a: readonly Knot[], b: readonly Knot[]) =>
  a.length === b.length &&
  a.every((k, i) => {
    const o = b[i]!;
    return (
      same(k.end, o.end) &&
      same(k.tangentToPrev, o.tangentToPrev) &&
      same(k.tangentToNext, o.tangentToNext) &&
      k.continuous === o.continuous &&
      !!k.other === !!o.other &&
      lockEqual(k.lock, o.lock)
    );
  });

const hasAttributes = (k: Knot) => !!k.other || !!k.lock;

/** A short, stable change marker for a curve (not a security hash). */
export function curveRevision(s: Spline): string {
  const text = JSON.stringify(
    s.knots.map((k) => [
      k.end.x,
      k.end.y,
      k.tangentToPrev.x,
      k.tangentToPrev.y,
      k.tangentToNext.x,
      k.tangentToNext.y,
      k.continuous ? 1 : 0,
      k.other ? 1 : 0,
      k.lock?.prev ? [k.lock.prev.x, k.lock.prev.y] : null,
      k.lock?.next ? [k.lock.next.x, k.lock.next.y] : null,
    ]),
  );
  // cyrb53
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/** Handles that disagree with their knot's lock (a zero-length handle always agrees). */
export function lockConflicts(k: Knot): ('prev' | 'next')[] {
  const out: ('prev' | 'next')[] = [];
  if (!k.lock) return out;
  for (const which of ['prev', 'next'] as const) {
    const d = k.lock[which];
    if (!d) continue;
    const h = which === 'prev' ? k.tangentToPrev : k.tangentToNext;
    const hx = h.x - k.end.x;
    const hy = h.y - k.end.y;
    const len = Math.hypot(hx, hy);
    if (len <= HANDLE_ZERO_CM) continue;
    const angle = Math.atan2(hx * d.y - hy * d.x, hx * d.x + hy * d.y);
    if (Math.abs(angle) > LOCK_ANGLE_TOLERANCE_RAD) out.push(which);
  }
  return out;
}

/** Continuous knot whose two non-zero handles are not opposite (a kink). */
function kinked(k: Knot): boolean {
  if (!k.continuous) return false;
  const a = vec2(k.tangentToPrev.x - k.end.x, k.tangentToPrev.y - k.end.y);
  const b = vec2(k.tangentToNext.x - k.end.x, k.tangentToNext.y - k.end.y);
  const la = Math.hypot(a.x, a.y);
  const lb = Math.hypot(b.x, b.y);
  if (la <= HANDLE_ZERO_CM || lb <= HANDLE_ZERO_CM) return false;
  const angle = Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
  return Math.abs(Math.abs(angle) - Math.PI) > 1e-3;
}

// --- structure rules ----------------------------------------------------------------

/**
 * Shape rules per curve kind. Returns the violations as text. Points may share an x
 * (the vertical tail and nose walls of a deck, bottom or outline); only going backwards
 * breaks a rule. A rule only refuses an
 * edit when the current curve already obeys it, so a board that never did is still editable.
 */
export function structureViolations(kind: SplineTarget['kind'], knots: readonly Knot[]): string[] {
  const v: string[] = [];
  const xs = knots.map((k) => k.end.x);
  if (kind === 'deck' || kind === 'bottom') {
    for (let i = 1; i < xs.length; i++)
      if (xs[i]! < xs[i - 1]!)
        v.push(`${kind}: knot ${i} end x (${xs[i]}) is behind knot ${i - 1} (${xs[i - 1]})`);
  } else if (kind === 'outline') {
    let tip = 0;
    for (let i = 1; i < xs.length; i++) if (xs[i]! < xs[tip]!) tip = i;
    for (let i = 1; i <= tip; i++)
      if (xs[i]! > xs[i - 1]!)
        v.push(`outline: tail-notch knot ${i} must not lie ahead of knot ${i - 1}`);
    for (let i = tip + 1; i < xs.length; i++)
      if (xs[i]! < xs[i - 1]!)
        v.push(`outline: knot ${i} end x (${xs[i]}) is behind knot ${i - 1} (${xs[i - 1]})`);
    for (let i = 0; i < knots.length; i++)
      if (knots[i]!.end.y < -POSITION_TOLERANCE_CM)
        v.push(`outline: knot ${i} has a negative half-width`);
  } else {
    for (let i = 0; i < knots.length; i++)
      if (knots[i]!.end.x < -POSITION_TOLERANCE_CM)
        v.push(`cross-section: knot ${i} lies across the stringer (x < 0)`);
  }
  return v;
}

// --- plan --------------------------------------------------------------------------

/** Decide the new knots. Pure; throws {@link CurveEditError}; never touches a board. */
export function planCurveReplacement(
  current: Spline,
  kind: SplineTarget['kind'],
  input: unknown,
): CurvePlan {
  if (!isObj(input) || !Array.isArray(input.knots))
    throw new CurveEditError('INVALID_SPLINE', 'spline must be { knots: [...] }');
  const raw = input.knots as unknown[];
  if (raw.length < 2 || raw.length > MAX_KNOTS)
    throw new CurveEditError(
      'INVALID_SPLINE',
      `a curve needs 2..${MAX_KNOTS} knots, got ${raw.length}`,
    );
  raw.forEach((k, i) => {
    if (!isObj(k)) throw new CurveEditError('INVALID_KNOT', `knot ${i} must be an object`);
    for (const f of Object.keys(k))
      if (
        ![
          'source',
          'end',
          'tangentToPrev',
          'tangentToNext',
          'continuous',
          'other',
          'lock',
        ].includes(f)
      )
        throw new CurveEditError('INVALID_KNOT', `knot ${i} has unknown field "${f}"`);
    for (const f of ['continuous', 'other'] as const)
      if (k[f] !== undefined && typeof k[f] !== 'boolean')
        throw new CurveEditError('INVALID_KNOT', `knot ${i}.${f} must be a boolean`);
  });
  const items = raw as Record<string, unknown>[];
  const old = current.knots;
  const withSource = items.filter((k) => k.source !== undefined).length;
  if (withSource > 0 && withSource < items.length)
    throw new CurveEditError(
      'MATCH_PARTIAL',
      'either every knot names its source (an index in the current curve, or "new") or none does',
    );
  const warnings: string[] = [];
  const matches: KnotMatch[] = [];
  const out: Knot[] = [];

  const full = (k: Record<string, unknown>, i: number) => ({
    end: point(k.end, `knot ${i}.end`),
    prev: point(k.tangentToPrev, `knot ${i}.tangentToPrev`),
    next: point(k.tangentToNext, `knot ${i}.tangentToNext`),
  });

  if (withSource > 0) {
    // --- explicit -------------------------------------------------------------
    let last = -1;
    const used = new Set<number>();
    items.forEach((k, i) => {
      const src = k.source;
      if (src === 'new') {
        const p = full(k, i);
        const lock = k.lock === undefined ? undefined : parseLock(k.lock, `knot ${i}.lock`);
        out.push(
          knot(
            p.end,
            p.prev,
            p.next,
            (k.continuous as boolean | undefined) ?? true,
            (k.other as boolean | undefined) ?? false,
            lock,
          ),
        );
        matches.push({ newIndex: i, source: null, how: 'new' });
        return;
      }
      if (typeof src !== 'number' || !Number.isInteger(src) || src < 0 || src >= old.length)
        throw new CurveEditError(
          'INVALID_SOURCE',
          `knot ${i}.source must be "new" or an index 0..${old.length - 1}`,
          { source: src },
        );
      if (used.has(src))
        throw new CurveEditError('DUPLICATE_SOURCE', `knot ${i} reuses source ${src}`);
      if (src < last)
        throw new CurveEditError(
          'ORDER',
          `sources must keep the curve's order: knot ${i} names ${src} after ${last}`,
        );
      used.add(src);
      last = src;
      const o = old[src]!;
      const end = k.end === undefined ? o.end : point(k.end, `knot ${i}.end`);
      const dx = end.x - o.end.x;
      const dy = end.y - o.end.y;
      // A moved point carries its handles with it unless new handles are given.
      const prev =
        k.tangentToPrev === undefined
          ? vec2(o.tangentToPrev.x + dx, o.tangentToPrev.y + dy)
          : point(k.tangentToPrev, `knot ${i}.tangentToPrev`);
      const next =
        k.tangentToNext === undefined
          ? vec2(o.tangentToNext.x + dx, o.tangentToNext.y + dy)
          : point(k.tangentToNext, `knot ${i}.tangentToNext`);
      const lock = k.lock === undefined ? o.lock : parseLock(k.lock, `knot ${i}.lock`);
      out.push(
        knot(
          end,
          prev,
          next,
          (k.continuous as boolean | undefined) ?? o.continuous,
          (k.other as boolean | undefined) ?? !!o.other,
          lock,
        ),
      );
      matches.push({ newIndex: i, source: src, how: 'explicit' });
    });
  } else {
    // --- legacy: match by exact end position, in order ---------------------------
    const parsed = items.map((k, i) => full(k, i));
    const matchOf: (number | null)[] = [];
    const ambiguousDup: number[] = [];
    let last = -1;
    parsed.forEach((p, i) => {
      const cands: number[] = [];
      for (let j = last + 1; j < old.length; j++) if (near(old[j]!.end, p.end)) cands.push(j);
      if (cands.length === 1) {
        matchOf.push(cands[0]!);
        last = cands[0]!;
      } else {
        if (cands.length > 1) ambiguousDup.push(i);
        matchOf.push(null);
      }
    });
    const matched = new Set(matchOf.filter((m): m is number => m !== null));
    const lostWithAttributes = old
      .map((k, j) => ({ k, j }))
      .filter(({ k, j }) => !matched.has(j) && hasAttributes(k));
    const unresolved = items
      .map((k, i) => ({ k, i }))
      .filter(({ i }) => matchOf[i] === null)
      .filter(({ k }) => !(k.other !== undefined && k.lock !== undefined));
    if (ambiguousDup.length > 0 || (lostWithAttributes.length > 0 && unresolved.length > 0)) {
      throw new CurveEditError(
        'MATCH_AMBIGUOUS',
        'cannot tell which new knot is which old one; give every knot a "source" (index in the current curve, or "new"), ' +
          'or give "other" and "lock" (null for none) on each unmatched knot',
        {
          unmatchedNewKnots: unresolved.map(({ i }) => i),
          duplicatePositionKnots: ambiguousDup,
          oldKnotsWithLockOrOther: lostWithAttributes.map(({ k, j }) => ({
            index: j,
            other: !!k.other,
            locked: !!k.lock,
          })),
        },
      );
    }
    parsed.forEach((p, i) => {
      const k = items[i]!;
      const src = matchOf[i]!;
      if (src !== null) {
        const o = old[src]!;
        const lock = k.lock === undefined ? o.lock : parseLock(k.lock, `knot ${i}.lock`);
        out.push(
          knot(
            p.end,
            p.prev,
            p.next,
            (k.continuous as boolean | undefined) ?? o.continuous,
            (k.other as boolean | undefined) ?? !!o.other,
            lock,
          ),
        );
        matches.push({ newIndex: i, source: src, how: 'position' });
      } else {
        const lock = k.lock === undefined ? undefined : parseLock(k.lock, `knot ${i}.lock`);
        out.push(
          knot(
            p.end,
            p.prev,
            p.next,
            (k.continuous as boolean | undefined) ?? true,
            (k.other as boolean | undefined) ?? false,
            lock,
          ),
        );
        matches.push({
          newIndex: i,
          source: null,
          how: k.other !== undefined && k.lock !== undefined ? 'explicit-attributes' : 'new',
        });
      }
    });
  }

  // --- checks on the result ----------------------------------------------------------
  const conflicts = out
    .map((k, i) => ({ i, sides: lockConflicts(k) }))
    .filter((c) => c.sides.length);
  if (conflicts.length)
    throw new CurveEditError(
      'LOCK_CONFLICT',
      'a locked handle would change direction; keep the handle on its lock, or pass a new "lock" (null removes it)',
      conflicts.map(({ i, sides }) => ({ knot: i, handles: sides, lock: out[i]!.lock })),
    );
  const before = structureViolations(kind, old);
  const after = structureViolations(kind, out);
  if (after.length) {
    if (before.length === 0)
      throw new CurveEditError('INVALID_SHAPE', 'the new curve breaks its shape rules', after);
    warnings.push(
      `the current curve already breaks shape rules; the edit is allowed: ${after.join('; ')}`,
    );
  }
  out.forEach((k, i) => {
    if (kinked(k)) warnings.push(`knot ${i} is continuous but its handles are not collinear`);
  });

  const kept = new Set(matches.map((m) => m.source).filter((s): s is number => s !== null));
  const removed = old.map((_, j) => j).filter((j) => !kept.has(j));
  for (const j of removed)
    if (hasAttributes(old[j]!))
      warnings.push(
        `removed knot ${j} carried ${[old[j]!.other ? 'other' : '', old[j]!.lock ? 'lock' : ''].filter(Boolean).join(' and ')}`,
      );

  return { knots: out, mode: withSource > 0 ? 'explicit' : 'legacy', matches, removed, warnings };
}

// --- apply -------------------------------------------------------------------------

const targetName = (t: SplineTarget) =>
  t.kind === 'crossSection' ? `crossSection ${t.index}` : t.kind;

function splinesOf(b: BezierBoard): { name: string; s: Spline }[] {
  return [
    { name: 'outline', s: b.outline },
    { name: 'bottom', s: b.bottom },
    { name: 'deck', s: b.deck },
    ...b.crossSections.map((c, i) => ({ name: `crossSection ${i}`, s: c.spline })),
  ];
}

/** Board checks after an edit: `fatal` is always refused; `shape` unless allowInvalidResult. */
export function checkBoard(b: BezierBoard): { fatal: string[]; shape: string[] } {
  const fatal: string[] = [];
  for (const { name, s } of splinesOf(b))
    for (const k of s.knots)
      if (
        ![k.end, k.tangentToPrev, k.tangentToNext].every(
          (p) => Number.isFinite(p.x) && Number.isFinite(p.y),
        )
      ) {
        fatal.push(`${name} has a non-finite point`);
        break;
      }
  return { fatal, shape: fatal.length ? [] : shapeProblems(b) };
}

function shapeProblems(b: BezierBoard): string[] {
  const problems: string[] = [];
  const length = getLength(b);
  if (!Number.isFinite(length) || length <= 0) problems.push('board length is not positive');
  const volume = getVolume(b);
  if (!Number.isFinite(volume) || volume <= 0) problems.push('volume is not positive');
  if (problems.length) return problems;
  for (let i = 1; i < 100; i++) {
    const t = getThicknessAtPos(b, (length * i) / 100);
    if (!Number.isFinite(t) || t < 0) {
      problems.push(`thickness at ${((length * i) / 100).toFixed(2)} cm is ${t}`);
      break;
    }
  }
  return problems;
}

export interface ReplaceCurveReport {
  readonly target: string;
  readonly changed: boolean;
  readonly dryRun: boolean;
  readonly mode: CurvePlan['mode'];
  readonly knotsBefore: number;
  readonly knotsAfter: number;
  readonly matches: KnotMatch[];
  readonly removed: number[];
  readonly preserved: { readonly locks: number; readonly otherFlags: number };
  /** Points the board's own junction rules moved after the edit (e.g. tips pinned). */
  readonly adjustedByJunctions: { knot: number; field: string; requested: Vec2; applied: Vec2 }[];
  /** Other curves the edit changed (cross-sections follow the outline/rocker/deck). */
  readonly alsoChanged: string[];
  /** Stations that moved: the end sections follow a change of length. */
  readonly sectionPositionsChanged: { index: number; before: number; after: number }[];
  readonly revisionBefore: string;
  readonly revisionAfter: string;
  readonly undo: { readonly label: string | null; readonly available: boolean };
  readonly warnings: string[];
}

/**
 * A private store holding the same document and settings as `state`, for a dry run.
 * Set directly (not through `load`), so the board is the very object the app holds and
 * no load-time normalisation runs.
 */
export function isolatedStore(state: BoardState): StoreApi<BoardState> {
  const work = createBoardStore();
  work.setState({
    board: state.board,
    refPoints: state.refPoints,
    adjustThickness: state.adjustThickness,
    past: [],
    future: [],
    editing: false,
  });
  return work;
}

/**
 * Apply a replacement to a board store. On any failure — validation, junction rules,
 * post-checks — the store is put back exactly (board, history, selection) and the error
 * is rethrown. A successful edit is one undo step; a dry run, or an edit that changes
 * nothing, leaves the history alone.
 */
export function applyCurveReplacement(
  store: StoreApi<BoardState>,
  req: ReplaceCurveRequest,
): ReplaceCurveReport {
  if (!isObj(req)) throw new CurveEditError('INVALID_REQUEST', 'request must be an object');
  const state = store.getState();
  const board = state.board;
  if (!board) throw new CurveEditError('NO_BOARD', 'no board loaded');
  if (state.editing)
    throw new CurveEditError(
      'BUSY',
      'an interactive edit is in progress in the app; finish it first',
    );
  const target = req.target as SplineTarget;
  if (
    !isObj(target) ||
    !['outline', 'deck', 'bottom', 'crossSection'].includes(target.kind as string)
  )
    throw new CurveEditError(
      'INVALID_TARGET',
      'target.kind must be outline, deck, bottom or crossSection',
    );
  if (target.kind === 'crossSection') {
    const n = board.crossSections.length;
    if (!Number.isInteger(target.index) || target.index <= 0 || target.index >= n - 1)
      throw new CurveEditError(
        'INVALID_TARGET',
        `crossSection index must be 1..${n - 2} (0 and ${n - 1} are the tail/nose ends)`,
      );
  }
  if (req.dryRun !== undefined && typeof req.dryRun !== 'boolean')
    throw new CurveEditError('INVALID_REQUEST', 'dryRun must be a boolean');
  const current = getTargetSpline(board, target);
  const revisionBefore = curveRevision(current);
  if (req.expectedRevision !== undefined && req.expectedRevision !== revisionBefore)
    throw new CurveEditError('STALE', 'the curve changed since it was read; read it again', {
      expectedRevision: req.expectedRevision,
      revision: revisionBefore,
    });

  const plan = planCurveReplacement(current, target.kind, req.spline);
  const preserved = {
    locks: plan.matches.filter(
      (m) => m.source !== null && current.knots[m.source]!.lock && plan.knots[m.newIndex]!.lock,
    ).length,
    otherFlags: plan.matches.filter(
      (m) => m.source !== null && current.knots[m.source]!.other && plan.knots[m.newIndex]!.other,
    ).length,
  };
  const base = {
    target: targetName(target),
    dryRun: !!req.dryRun,
    mode: plan.mode,
    knotsBefore: current.knots.length,
    knotsAfter: plan.knots.length,
    matches: plan.matches,
    removed: plan.removed,
    preserved,
    revisionBefore,
  };

  if (knotsEqual(plan.knots, current.knots)) {
    return {
      ...base,
      changed: false,
      adjustedByJunctions: [],
      alsoChanged: [],
      sectionPositionsChanged: [],
      revisionAfter: revisionBefore,
      undo: { label: null, available: state.past.length > 0 },
      warnings: plan.warnings,
    };
  }

  // A dry run works on an isolated copy of the document: the app's store is never
  // touched, so the UI does not render an intermediate state and no subscriber fires.
  const work = req.dryRun ? isolatedStore(state) : store;
  const snapshot = {
    board: state.board,
    past: state.past,
    future: state.future,
    refPoints: state.refPoints,
    selection: state.selection,
    selectedFin: state.selectedFin,
    selectedRef: state.selectedRef,
    editing: state.editing,
    rejectedEdit: state.rejectedEdit,
  };
  const restore = () => {
    if (work === store) store.setState(snapshot);
  };

  try {
    work.getState().replaceSpline(target, splineFromKnots(plan.knots));
    const after = work.getState().board!;
    if (after === board) {
      const rejected = work.getState().rejectedEdit;
      if (rejected?.reason === 'section-out-of-range')
        throw new CurveEditError(
          'SECTION_OUT_OF_RANGE',
          'the edit would leave interior cross-sections outside the board; move or delete them first',
          rejected.sections,
        );
      throw new CurveEditError('NOT_APPLIED', 'the app did not apply the edit');
    }
    const applied = getTargetSpline(after, target);
    if (applied.knots.length !== plan.knots.length)
      throw new CurveEditError(
        'JUNCTION_REJECTED',
        'the board junction rules changed the number of knots',
      );
    const adjustedByJunctions: ReplaceCurveReport['adjustedByJunctions'] = [];
    applied.knots.forEach((k, i) => {
      const r = plan.knots[i]!;
      for (const [field, a, b] of [
        ['end', r.end, k.end],
        ['tangentToPrev', r.tangentToPrev, k.tangentToPrev],
        ['tangentToNext', r.tangentToNext, k.tangentToNext],
      ] as const)
        if (!near(a, b, 1e-9))
          adjustedByJunctions.push({ knot: i, field, requested: a, applied: b });
    });
    const lost = applied.knots
      .map((k, i) => ({ i, k, r: plan.knots[i]! }))
      .filter(({ k, r }) => !!k.other !== !!r.other || !lockEqual(k.lock, r.lock));
    if (lost.length)
      throw new CurveEditError(
        'ATTRIBUTES_LOST',
        'the app dropped a lock or flag while applying',
        lost.map(({ i }) => i),
      );
    const checks = checkBoard(after);
    if (checks.fatal.length)
      throw new CurveEditError('POST_CHECK_FAILED', 'the edited board is not valid', checks.fatal);
    if (req.allowInvalidResult !== undefined && typeof req.allowInvalidResult !== 'boolean')
      throw new CurveEditError('INVALID_REQUEST', 'allowInvalidResult must be a boolean');
    const resultWarnings = [...plan.warnings];
    if (checks.shape.length) {
      if (!req.allowInvalidResult)
        throw new CurveEditError(
          'POST_CHECK_FAILED',
          'the edited board is not valid (pass allowInvalidResult for an intermediate step of a rebuild)',
          checks.shape,
        );
      resultWarnings.push(...checks.shape.map((p) => `RESULT_INVALID: ${p}`));
    }

    const beforeAll = splinesOf(board);
    const alsoChanged = splinesOf(after)
      .filter(
        ({ name, s }) =>
          name !== base.target &&
          !knotsEqual(s.knots, beforeAll.find((b) => b.name === name)?.s.knots ?? []),
      )
      .map(({ name }) => name);
    if (after.crossSections.length !== board.crossSections.length)
      alsoChanged.push('crossSection count');
    const sectionPositionsChanged =
      after.crossSections.length === board.crossSections.length
        ? after.crossSections
            .map((c, index) => ({
              index,
              before: board.crossSections[index]!.position,
              after: c.position,
            }))
            .filter((c) => c.before !== c.after)
        : [];

    const now = store.getState();
    const report: ReplaceCurveReport = {
      ...base,
      changed: true,
      adjustedByJunctions,
      alsoChanged,
      sectionPositionsChanged,
      revisionAfter: curveRevision(applied),
      undo: req.dryRun
        ? { label: null, available: snapshot.past.length > 0 }
        : { label: now.past[now.past.length - 1]?.label ?? null, available: now.canUndo() },
      warnings: resultWarnings,
    };
    return report;
  } catch (e) {
    restore();
    if (e instanceof CurveEditError) throw e;
    throw new CurveEditError('APPLY_FAILED', e instanceof Error ? e.message : String(e));
  }
}

/** get_curve's answer: the spline as before, plus its revision and knot count. */
export function describeCurve(board: BezierBoard, target: SplineTarget) {
  if (
    !isObj(target) ||
    !['outline', 'deck', 'bottom', 'crossSection'].includes(target.kind as string)
  )
    throw new CurveEditError(
      'INVALID_TARGET',
      'target.kind must be outline, deck, bottom or crossSection',
    );
  if (
    target.kind === 'crossSection' &&
    (!Number.isInteger(target.index) ||
      target.index < 0 ||
      target.index >= board.crossSections.length)
  )
    throw new CurveEditError(
      'INVALID_TARGET',
      `crossSection index must be 0..${board.crossSections.length - 1}`,
    );
  const s = getTargetSpline(board, target);
  return { ...s, revision: curveRevision(s), knotCount: s.knots.length };
}
