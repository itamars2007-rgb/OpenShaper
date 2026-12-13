// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Stage E integration (Personal Shaper Projects/02 §5.1, Projects/05 §3): every family
 * and a board with locks / "other" flags / reference points go through the MCP tools'
 * own functions in sequence. After EVERY step: no critical geometry check newly fails,
 * locks and flags survive, undo restores the exact previous document (same object) and
 * redo the step. At the end, undo all the way returns the board as loaded.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBrd, readBoardJson, writeBoardJson } from '@openshaper/io';
import {
  getLength,
  getVolume,
  type BezierBoard,
  type RefPoints,
  type Spline,
} from '@openshaper/kernel';
import { createBoardStore, type BoardState } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { applyBoardEdit } from './board-edit';
import { computeBoardMetrics } from './board-metrics';
import { validateBoard } from './board-validate';
import { CurveEditError, applyCurveReplacement } from './curve-edit';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const BOARDS: { name: string; load: () => { board: BezierBoard; refPoints: RefPoints } }[] = [
  {
    name: 'shortboard',
    load: () => ({
      board: parseBrd(read('../../../docs/specs/golden/shortboard.brd')).board,
      refPoints: [],
    }),
  },
  {
    name: 'funboard',
    load: () => ({
      board: parseBrd(read('../../../docs/specs/golden/funboard.brd')).board,
      refPoints: [],
    }),
  },
  {
    name: 'longboard',
    load: () => ({
      board: parseBrd(read('../../../docs/specs/golden/longboard.brd')).board,
      refPoints: [],
    }),
  },
  {
    name: 'retro-fish',
    load: () => {
      const r = readBoardJson(read('./retro-fish.board.json'));
      return { board: r.board, refPoints: r.referencePoints ?? [] };
    },
  },
  {
    name: 'locks-flags',
    load: () => {
      const r = readBoardJson(read('./__fixtures__/locks-flags.board.json'));
      return { board: r.board, refPoints: r.referencePoints ?? [] };
    },
  },
];

/** Translate every point of a spline: keeps handle directions, so locks are respected. */
const shifted = (s: Spline, dy: number) => ({
  knots: s.knots.map((k, i) => ({
    source: i,
    end: { x: k.end.x, y: k.end.y + dy },
    tangentToPrev: { x: k.tangentToPrev.x, y: k.tangentToPrev.y + dy },
    tangentToNext: { x: k.tangentToNext.x, y: k.tangentToNext.y + dy },
  })),
});

const attributes = (b: BezierBoard): string[] =>
  [
    ['outline', b.outline],
    ['bottom', b.bottom],
    ['deck', b.deck],
  ].flatMap(([name, s]) =>
    (s as Spline).knots.flatMap((k, i) =>
      [k.lock ? `${name}[${i}].lock` : null, k.other ? `${name}[${i}].other` : null].filter(
        (x): x is string => x !== null,
      ),
    ),
  );

const failingE = (b: BezierBoard, refs: RefPoints): string[] =>
  validateBoard(b, refs)
    .checks.filter((c) => c.type === 'E' && c.status === 'FAIL')
    .map((c) => c.code);

/**
 * Run one step and check the stage E invariants around it. Returns whether it changed
 * the document (a step that changes nothing must not leave an undo entry).
 */
function step(
  store: StoreApi<BoardState>,
  baselineFails: string[],
  label: string,
  run: () => void,
  knownLost: string[] = [],
): boolean {
  const before = store.getState();
  const attrsBefore = attributes(before.board!).filter((a) => !knownLost.includes(a));
  run();
  const after = store.getState();
  const changed = after.board !== before.board || after.refPoints !== before.refPoints;
  if (!changed) {
    expect(after.past, `${label}: no-op left an undo step`).toBe(before.past);
    return false;
  }
  expect(after.past.length, `${label}: one undo step`).toBe(Math.min(before.past.length + 1, 200));
  expect(attributes(after.board!), `${label}: locks/flags`).toEqual(attrsBefore);
  const newly = failingE(after.board!, after.refPoints).filter((c) => !baselineFails.includes(c));
  expect(newly, `${label}: newly failing critical checks`).toEqual([]);
  const doc = after.board;
  store.getState().undo();
  expect(store.getState().board, `${label}: undo`).toBe(before.board);
  expect(store.getState().refPoints, `${label}: undo refs`).toBe(before.refPoints);
  store.getState().redo();
  expect(store.getState().board, `${label}: redo`).toBe(doc);
  return true;
}

describe('stage E integration: every tool in sequence, undo after every step', () => {
  for (const spec of BOARDS)
    it(
      spec.name,
      () => {
        const { board, refPoints } = spec.load();
        const store = createBoardStore();
        store.getState().load(board, refPoints);
        const loaded = store.getState().board!;
        const loadedRefs = store.getState().refPoints;
        if (spec.name === 'locks-flags') expect(loadedRefs).toHaveLength(3); // the fixture's reference points really are in play
        const baseline = failingE(loaded, loadedRefs);
        const L = getLength(loaded);
        let steps = 0;
        const count = (c: boolean) => (steps += c ? 1 : 0);

        // 1. edit_board_curves: deck and a new section together.
        count(
          step(store, baseline, 'edit_board_curves', () => {
            const b = store.getState().board!;
            const r = applyBoardEdit(store, {
              operations: [
                { op: 'replace_curve', target: { kind: 'deck' }, spline: shifted(b.deck, 0.2) },
                { op: 'add_cross_section', position: Math.round(L * 0.62) },
              ],
            });
            expect(r.changed).toBe(true);
          }),
        );
        const added = store
          .getState()
          .board!.crossSections.findIndex((c) => c.position === Math.round(L * 0.62));
        expect(added).toBeGreaterThan(0);

        // 2. replace_curve (single step tool).
        count(
          step(
            store,
            baseline,
            'replace_curve',
            () =>
              void applyCurveReplacement(store, {
                target: { kind: 'deck' },
                spline: shifted(store.getState().board!.deck, -0.1),
              }),
          ),
        );

        // 3. set_target_volume (+2%).
        // Finding 4.1 (Validation/11), fixed in WP8: the deck locks survive, turned to the
        // new handle directions. Nothing is lost any more.
        const lostByVolume: string[] = [];
        count(
          step(
            store,
            baseline,
            'set_target_volume',
            () => {
              const target =
                Math.round((getVolume(store.getState().board!) / 1000) * 1.02 * 100) / 100;
              store.getState().setTargetVolume(target);
              expect(
                Math.abs(getVolume(store.getState().board!) / 1000 - target),
              ).toBeLessThanOrEqual(0.01);
              if (spec.name === 'locks-flags') {
                expect(attributes(store.getState().board!)).toContain('deck[1].lock');
                const k = store.getState().board!.deck.knots[1]!;
                for (const [dir, h] of [
                  [k.lock?.prev, k.tangentToPrev],
                  [k.lock?.next, k.tangentToNext],
                ] as const) {
                  if (!dir) continue;
                  const len = Math.hypot(h.x - k.end.x, h.y - k.end.y);
                  if (len < 1e-9) continue;
                  expect(Math.abs((h.x - k.end.x) / len - dir.x)).toBeLessThan(1e-9);
                  expect(Math.abs((h.y - k.end.y) / len - dir.y)).toBeLessThan(1e-9);
                }
              }
            },
            lostByVolume,
          ),
        );

        // 4. fins: setup, system, one fin (always a value different from the current one).
        const fins = store.getState().board!.fins;
        count(
          step(store, baseline, 'set_fin_setup', () =>
            store.getState().setFinSetup(fins.setup === 'thruster' ? 'quad' : 'thruster'),
          ),
        );
        const system = store.getState().board!.fins.system === 'fcs-ii' ? 'futures' : 'fcs-ii';
        count(step(store, baseline, 'set_fin_system', () => store.getState().setFinSystem(system)));
        count(step(store, baseline, 'update_fin', () => store.getState().updateFin(0, { toe: 4 })));

        // 5. move and delete the section added in step 1.
        count(
          step(store, baseline, 'move_cross_section', () =>
            store
              .getState()
              .moveCrossSection(added, store.getState().board!.crossSections[added]!.position + 1),
          ),
        );
        count(
          step(store, baseline, 'delete_cross_section', () =>
            store.getState().deleteCrossSection(added),
          ),
        );

        // 6. JSON round trip of the current document, loaded into a fresh store.
        const cur = store.getState();
        const back = readBoardJson(writeBoardJson(cur.board!, undefined, cur.refPoints));
        expect(
          validateBoard(cur.board!, cur.refPoints).checks.find((c) => c.code === 'V-13')!.status,
        ).toBe('PASS');
        const fresh = createBoardStore();
        fresh.getState().load(back.board, back.referencePoints ?? []);
        expect(getVolume(fresh.getState().board!)).toBeCloseTo(getVolume(cur.board!), 6);
        expect(attributes(fresh.getState().board!)).toEqual(attributes(cur.board!));

        // 7. get_board_metrics agrees with the kernel.
        const m = computeBoardMetrics(cur.board!, cur.refPoints) as unknown as Record<
          string,
          unknown
        >;
        expect(JSON.stringify(m)).toContain(
          String(Math.round(getVolume(cur.board!) / 10) / 100).slice(0, 4),
        );

        // Undo all the way returns the board as loaded.
        expect(steps).toBe(8);
        while (store.getState().canUndo()) store.getState().undo();
        expect(store.getState().board).toBe(loaded);
        expect(store.getState().refPoints).toBe(loadedRefs);
      },
      120_000,
    );
});

describe('stage E integration: shortening the board', () => {
  const b = parseBrd(read('../../../docs/specs/golden/shortboard.brd')).board;
  const scaleX = (s: Spline, f: number) => ({
    knots: s.knots.map((k, i) => ({
      source: i,
      end: { x: k.end.x * f, y: k.end.y },
      tangentToPrev: { x: k.tangentToPrev.x * f, y: k.tangentToPrev.y },
      tangentToNext: { x: k.tangentToNext.x * f, y: k.tangentToNext.y },
    })),
  });
  const shorten = (f: number) => [
    {
      op: 'replace_curve' as const,
      target: { kind: 'outline' as const },
      spline: scaleX(b.outline, f),
    },
    {
      op: 'replace_curve' as const,
      target: { kind: 'bottom' as const },
      spline: scaleX(b.bottom, f),
    },
    { op: 'replace_curve' as const, target: { kind: 'deck' as const }, spline: scaleX(b.deck, f) },
  ];

  // The shortboard's last interior section is at 185.35 of 187.96 cm, so 1% is about
  // the most it can lose before that section has to be moved or deleted first. Each
  // operation is checked for out-of-range sections on its own (the store refuses to
  // create that state), so a bigger cut needs a move/delete operation BEFORE it.
  it('a 1% shorter board keeps its end sections at 0 and at the new length', () => {
    const store = createBoardStore();
    store.getState().load(b);
    const r = applyBoardEdit(store, { operations: shorten(0.99) });
    const after = store.getState().board!;
    const L = getLength(after);
    expect(r.changed).toBe(true);
    expect(L).toBeCloseTo(getLength(b) * 0.99, 6);
    expect(after.crossSections[0]!.position).toBe(0);
    expect(after.crossSections[after.crossSections.length - 1]!.position).toBeCloseTo(L, 9);
  });

  it('a bigger cut works when the section is deleted first, in the same call', () => {
    const store = createBoardStore();
    store.getState().load(b);
    const n = b.crossSections.length;
    const r = applyBoardEdit(store, {
      operations: [{ op: 'delete_cross_section', index: n - 2 }, ...shorten(0.95)],
    });
    expect(r.changed).toBe(true);
    expect(getLength(store.getState().board!)).toBeCloseTo(getLength(b) * 0.95, 6);
    expect(store.getState().past).toHaveLength(1);
  });

  it('shortening past an interior section is refused, nothing changed', () => {
    const store = createBoardStore();
    store.getState().load(b);
    const before = store.getState().board;
    const lastInterior = b.crossSections[b.crossSections.length - 2]!.position;
    const f = (lastInterior - 5) / getLength(b);
    let code = '';
    let inner = '';
    try {
      applyBoardEdit(store, { operations: shorten(f) });
    } catch (e) {
      code = (e as CurveEditError).code;
      inner = ((e as CurveEditError).details as { code?: string } | undefined)?.code ?? '';
    }
    expect(code).toBe('OPERATION_FAILED');
    expect(inner).toBe('SECTION_OUT_OF_RANGE');
    expect(store.getState().board).toBe(before);
    expect(store.getState().past).toHaveLength(0);
  });
});
