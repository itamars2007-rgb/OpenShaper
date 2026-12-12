// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Claude bridge's save/load core against a real store and the app's own
 * File > Save / File > Open code, with a fake host in place of App.
 * Includes an automated round trip of the V13b advanced fields.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { readBoardJson } from '@openshaper/io';
import { createBoardStore } from '@openshaper/store';
import retroFishJson from './retro-fish.board.json?raw';
import { boardDocumentJson, type BoardMeta, type OpenedBoard } from './file-io';
import {
  documentState,
  loadDocument,
  markSaved,
  registerClaudeFileHost,
  resetClaudeFilesForTest,
  serializeForSave,
} from './claude-files';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed JSON responses, read loosely in assertions
type Json = Record<string, any>;

/** The V13b "full test" document: Retro Fish plus every advanced field. */
function advancedDoc(): Json {
  const d = JSON.parse(retroFishJson) as Json;
  d.interpolationType = 'sLinear';
  d.outline[2].o = true;
  d.deck[2].o = true;
  d.crossSections[3].knots[1].o = true;
  d.outline[2].l = { p: [-1, 0], n: [1, 0] };
  d.bottom[1].l = { p: [-1, 0], n: [1, 0] };
  const k = d.deck[1];
  const dx = k.n[0] - k.e[0];
  const dy = k.n[1] - k.e[1];
  const len = Math.hypot(dx, dy);
  d.deck[1].l = { n: [dx / len, dy / len] };
  d.referencePoints = [
    { id: 'r1', plane: 'outline', x: 86, y: 26.51, label: 'WP test' },
    { id: 'r2', plane: 'rocker', curve: 'bottom', x: 80, y: 0, label: 'Apex test' },
    {
      id: 'r3',
      plane: 'section',
      station: d.crossSections[3].position,
      x: 26.470696816297295,
      y: 1.5734745414525,
      label: 'Rail apex test',
      psNote: 'unknown field - expected to be dropped',
    },
  ];
  d.metadata = {
    designer: 'Personal Shaper',
    model: 'V13b Full Test',
    surfer: 'Test',
    comments: 'V-13 round trip test file. Not a real board.',
    finType: 'twin',
    foamType: '',
    glassSchedule: '',
    psTestTag: 'custom key - expected to be dropped by the app',
  };
  return d;
}

/** Deep comparison with a numeric tolerance (load may normalize by float noise). */
function expectClose(actual: unknown, expected: unknown, path = '$'): void {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    expect(Math.abs((actual as number) - expected), path).toBeLessThanOrEqual(1e-9);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect((actual as unknown[]).length, path).toBe(expected.length);
    expected.forEach((v, i) => expectClose((actual as unknown[])[i], v, `${path}[${i}]`));
    return;
  }
  if (expected && typeof expected === 'object') {
    expect(actual && typeof actual === 'object', path).toBe(true);
    const a = actual as Json;
    const e = expected as Json;
    expect(Object.keys(a).sort(), path).toEqual(Object.keys(e).sort());
    for (const key of Object.keys(e)) expectClose(a[key], e[key], `${path}.${key}`);
    return;
  }
  expect(actual, path).toEqual(expected);
}

/** Fake App: a real store, metadata in a variable, the File > Open commit. */
function makeHost(ready = true) {
  const store = createBoardStore();
  let meta: BoardMeta = {};
  let commits = 0;
  const unregister = registerClaudeFileHost({
    isReady: () => ready,
    getBoard: () => store.getState().board,
    getRefPoints: () => store.getState().refPoints,
    getMeta: () => meta,
    commitOpened: (opened: OpenedBoard) => {
      commits += 1;
      store.getState().load(opened.board, opened.refPoints);
      meta = opened.meta;
    },
  });
  return { store, unregister, commits: () => commits, setMeta: (m: BoardMeta) => (meta = m) };
}

const loadText = (text: string, extra: Partial<Parameters<typeof loadDocument>[0]> = {}) =>
  loadDocument({ text, name: 'test.board', ...extra });

beforeEach(() => resetClaudeFilesForTest());
afterEach(() => resetClaudeFilesForTest());

describe('round trip (V13b advanced fields)', () => {
  test('load → save keeps geometry, locks, other, reference points, metadata and interpolation', async () => {
    const host = makeHost();
    const input = advancedDoc();
    const r = await loadText(JSON.stringify(input, null, 2));
    expect(r.status).toBe('loaded');
    expect(host.commits()).toBe(1);

    const saved = JSON.parse(serializeForSave().json) as Json;
    // What the app is documented to drop: unknown metadata keys and unknown point fields.
    const expected = advancedDoc();
    delete expected.metadata.psTestTag;
    delete expected.referencePoints[2].psNote;
    // The writer always writes the `o` flag (the template omits it on one section).
    for (const curve of ['outline', 'bottom', 'deck'])
      for (const k of expected[curve]) k.o ??= false;
    for (const cs of expected.crossSections) for (const k of cs.knots) k.o ??= false;
    expectClose(saved, expected);
    expect(saved.interpolationType).toBe('sLinear');
    expect(saved.deck[1].l).toEqual(expected.deck[1].l);
  });

  test('a second save → load → save cycle is byte-identical', async () => {
    makeHost();
    await loadText(JSON.stringify(advancedDoc()));
    const first = serializeForSave().json;
    await loadText(first, { discardUnsaved: false });
    const second = serializeForSave().json;
    expect(second).toBe(first);
  });

  test('serialize produces exactly the File > Save document', async () => {
    const host = makeHost();
    await loadText(JSON.stringify(advancedDoc()));
    const { json } = serializeForSave();
    const s = host.store.getState();
    expect(json).toBe(boardDocumentJson(s.board!, { ...JSON.parse(json).metadata }, s.refPoints));
  });
});

describe('saved state and unsaved-work protection', () => {
  test('no board: nothing to protect', () => {
    makeHost();
    expect(documentState()).toEqual({ hasBoard: false, unsaved: false, baselineKnown: false });
  });

  test('a board that was never saved through save_board counts as unsaved', () => {
    const host = makeHost();
    host.store.getState().load(readBoardJson(retroFishJson).board);
    expect(documentState()).toMatchObject({ hasBoard: true, unsaved: true, baselineKnown: false });
  });

  test('marked saved only for the exact serialized state', async () => {
    const host = makeHost();
    await loadText(retroFishJson);
    expect(documentState().unsaved).toBe(false);

    host.store.getState().setInterpolationType('sLinear');
    expect(documentState().unsaved).toBe(true);

    const { token } = serializeForSave();
    expect(markSaved(token)).toEqual({ markedSaved: true });
    expect(documentState().unsaved).toBe(false);
    // A token works once.
    expect(markSaved(token).markedSaved).toBe(false);
  });

  test('a change after serializing is not marked saved', async () => {
    const host = makeHost();
    await loadText(retroFishJson);
    const { token } = serializeForSave();
    host.setMeta({ model: 'changed meanwhile' });
    const r = markSaved(token);
    expect(r.markedSaved).toBe(false);
    expect(documentState().unsaved).toBe(true);
  });

  test('load refuses to replace unsaved work and leaves the board untouched', async () => {
    const host = makeHost();
    await loadText(retroFishJson);
    host.store.getState().setInterpolationType('sLinear');
    const before = host.store.getState().board;
    await expect(loadText(JSON.stringify(advancedDoc()))).rejects.toMatchObject({
      code: 'UNSAVED_CHANGES',
    });
    expect(host.store.getState().board).toBe(before);
    expect(host.commits()).toBe(1);

    const r = await loadText(JSON.stringify(advancedDoc()), { discardUnsaved: true });
    expect(r.discardedUnsaved).toBe(true);
    expect(host.commits()).toBe(2);
  });
});

describe('failures leave the open board unchanged', () => {
  const assertUnchanged = async (run: () => Promise<unknown>, code: string) => {
    const host = makeHost();
    await loadText(retroFishJson);
    const before = host.store.getState().board;
    await expect(run()).rejects.toMatchObject({ code });
    expect(host.store.getState().board).toBe(before);
    expect(host.commits()).toBe(1);
  };

  test('invalid JSON', () => assertUnchanged(() => loadText('{not json'), 'INVALID_CONTENT'));
  test('not an OpenShaper document', () =>
    assertUnchanged(
      () => loadText(JSON.stringify({ format: 'other', version: 2 })),
      'INVALID_CONTENT',
    ));
  test('expired before starting', () =>
    assertUnchanged(
      () => loadText(retroFishJson, { expiresAt: 1000, now: () => 2000 }),
      'EXPIRED',
    ));
  test('expired while the file was being parsed', () => {
    let calls = 0;
    // First clock read is in time, the read just before committing is late.
    const now = () => (calls++ === 0 ? 1000 : 3000);
    return assertUnchanged(() => loadText(retroFishJson, { expiresAt: 2000, now }), 'EXPIRED');
  });
  test('bad arguments', async () => {
    await assertUnchanged(
      () => loadDocument({ text: retroFishJson, name: 'x.json' }),
      'INVALID_ARGUMENT',
    );
    resetClaudeFilesForTest();
    await assertUnchanged(
      () =>
        loadDocument({
          text: retroFishJson,
          name: 'x.board',
          discardUnsaved: 'yes' as unknown as boolean,
        }),
      'INVALID_ARGUMENT',
    );
  });
});

describe('editor not ready', () => {
  test('every operation refuses with NOT_READY', async () => {
    makeHost(false);
    expect(() => serializeForSave()).toThrow(/NOT_READY/);
    expect(() => documentState()).toThrow(/NOT_READY/);
    await expect(loadText(retroFishJson)).rejects.toMatchObject({ code: 'NOT_READY' });
  });
  test('no host registered', () => {
    expect(() => serializeForSave()).toThrow(/NOT_READY/);
  });
});
