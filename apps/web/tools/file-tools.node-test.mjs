// SPDX-License-Identifier: GPL-3.0-or-later
// Run: node --test apps/web/tools/file-tools.node-test.mjs
// Named *.node-test.mjs (not *.test.mjs) so Vitest does not collect it: it uses node:test.
// save_board / load_board handlers against a temporary library and a fake bridge.
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { BoardFileError, createBoardFiles, sha256 } from './board-files.mjs';
import { FILE_TOOL_NAMES, handleFileTool, PROTECTED_FILES } from './file-tools.mjs';

const ROOTS = ['Board-Library', 'Validation', 'Projects', 'Exports'];
const doc = (model) =>
  JSON.stringify(
    {
      format: 'openshaper',
      version: 2,
      interpolationType: 'controlPoint',
      outline: [],
      bottom: [],
      deck: [],
      crossSections: [],
      metadata: { model },
    },
    null,
    2,
  );

const rejects = async (promise, code) => {
  await assert.rejects(promise, (e) => {
    assert.ok(
      e instanceof BoardFileError,
      `expected BoardFileError, got ${e && e.name}: ${e && e.message}`,
    );
    assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
    return true;
  });
};

/** A fake bridge that records calls and answers from a script. */
function fakeBridge(handlers) {
  const calls = [];
  const sendCommand = async (action, args) => {
    calls.push({ action, args });
    const h = handlers[action];
    if (!h) throw new Error(`Unknown command ${action}`);
    return h(args);
  };
  return { sendCommand, calls, actions: () => calls.map((c) => c.action) };
}

let tmp;
let files;
const protectedText = doc('Retro Fish - Twin Keel');

before(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ps-file-tools-'));
  for (const r of ROOTS) await fsp.mkdir(path.join(tmp, r), { recursive: true });
  await fsp.mkdir(path.join(tmp, 'Board-Library', '03-Retro-Fish'), { recursive: true });
  await fsp.writeFile(
    path.join(tmp, 'Board-Library', '03-Retro-Fish', 'retro-fish-twin-keel_v1.0.built.board'),
    protectedText,
  );
  await fsp.writeFile(path.join(tmp, 'Validation', 'retro-fish-twin-keel.board'), protectedText);
  files = createBoardFiles({
    baseDir: tmp,
    rootNames: ROOTS,
    protectedFiles: PROTECTED_FILES.map((p) => ({
      ...p,
      sha256: sha256(Buffer.from(protectedText)),
    })),
    maxBytes: 64 * 1024,
  });
});

after(async () => {
  if (tmp) await fsp.rm(tmp, { recursive: true, force: true });
});

test('stage B tool names', () => {
  assert.deepEqual([...FILE_TOOL_NAMES], ['list_saved_boards', 'save_board', 'load_board']);
});

describe('save_board', () => {
  let n = 0;
  let target;
  beforeEach(() => {
    n += 1;
    target = `Projects/save-${n}.board`;
  });

  test('writes the exact document the app serialized, then marks it saved', async () => {
    const json = doc('Saved');
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't1', json, model: 'Saved' }),
      mark_saved: ({ token }) => ({ markedSaved: token === 't1' }),
    });
    const r = await handleFileTool('save_board', { path: target }, files, bridge);
    assert.deepEqual(bridge.actions(), ['serialize_board', 'mark_saved']);
    assert.equal(r.markedSaved, true);
    assert.equal(r.sha256, sha256(Buffer.from(json)));
    assert.equal(await fsp.readFile(path.join(tmp, ...target.split('/')), 'utf8'), json);
  });

  test('an existing file is refused, not marked saved, and left untouched', async () => {
    await fsp.writeFile(path.join(tmp, ...target.split('/')), doc('Old'));
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: doc('New') }),
      mark_saved: () => ({ markedSaved: true }),
    });
    await assert.rejects(handleFileTool('save_board', { path: target }, files, bridge), (e) => {
      assert.equal(e.code, 'EXISTS');
      assert.equal(e.details.sha256, sha256(Buffer.from(doc('Old'))));
      return true;
    });
    assert.ok(!bridge.actions().includes('mark_saved'));
    assert.equal(await fsp.readFile(path.join(tmp, ...target.split('/')), 'utf8'), doc('Old'));
  });

  test('overwrite with the matching hash replaces the file', async () => {
    await fsp.writeFile(path.join(tmp, ...target.split('/')), doc('Old'));
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: doc('New') }),
      mark_saved: () => ({ markedSaved: true }),
    });
    const r = await handleFileTool(
      'save_board',
      { path: target, overwrite: true, expectedSha256: sha256(Buffer.from(doc('Old'))) },
      files,
      bridge,
    );
    assert.equal(r.overwritten, true);
    assert.equal(r.model, 'New');
  });

  test('overwrite with a stale hash is refused', async () => {
    await fsp.writeFile(path.join(tmp, ...target.split('/')), doc('Old'));
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: doc('New') }),
      mark_saved: () => ({ markedSaved: true }),
    });
    await rejects(
      handleFileTool(
        'save_board',
        { path: target, overwrite: true, expectedSha256: 'f'.repeat(64) },
        files,
        bridge,
      ),
      'HASH_MISMATCH',
    );
    assert.ok(!bridge.actions().includes('mark_saved'));
  });

  test('protected Retro Fish files are never written', async () => {
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: doc('evil') }),
      mark_saved: () => ({ markedSaved: true }),
    });
    const h = sha256(Buffer.from(protectedText));
    for (const p of [
      'Validation/retro-fish-twin-keel.board',
      'Board-Library/03-Retro-Fish/retro-fish-twin-keel_v1.0.built.board',
    ]) {
      await rejects(
        handleFileTool(
          'save_board',
          { path: p, overwrite: true, expectedSha256: h },
          files,
          bridge,
        ),
        'PROTECTED',
      );
    }
    assert.ok(!bridge.actions().includes('mark_saved'));
    assert.equal(
      await fsp.readFile(path.join(tmp, 'Validation', 'retro-fish-twin-keel.board'), 'utf8'),
      protectedText,
    );
  });

  test('a bad destination is refused before the app is asked anything', async () => {
    const bridge = fakeBridge({});
    await rejects(
      handleFileTool('save_board', { path: 'Knowledge/x.board' }, files, bridge),
      'ROOT_NOT_ALLOWED',
    );
    await rejects(
      handleFileTool('save_board', { path: 'Projects/../x.board' }, files, bridge),
      'INVALID_PATH',
    );
    await rejects(
      handleFileTool('save_board', { path: 'Projects/x.json' }, files, bridge),
      'INVALID_EXTENSION',
    );
    await rejects(
      handleFileTool('save_board', { path: 'Projects/missing-dir/x.board' }, files, bridge),
      'NOT_FOUND',
    );
    assert.deepEqual(bridge.calls, []);
  });

  test('argument checks', async () => {
    const bridge = fakeBridge({});
    await rejects(
      handleFileTool('save_board', { path: target, overwrite: 'yes' }, files, bridge),
      'INVALID_ARGUMENT',
    );
    await rejects(
      handleFileTool('save_board', { path: target, expectedSha256: 'a'.repeat(64) }, files, bridge),
      'INVALID_ARGUMENT',
    );
    await rejects(
      handleFileTool('save_board', { path: target, extra: 1 }, files, bridge),
      'INVALID_ARGUMENT',
    );
    await rejects(handleFileTool('save_board', { path: 42 }, files, bridge), 'INVALID_PATH');
    assert.deepEqual(bridge.calls, []);
  });

  test('an invalid document from the app is not written', async () => {
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: '{"format":"nope"}' }),
      mark_saved: () => ({ markedSaved: true }),
    });
    await rejects(handleFileTool('save_board', { path: target }, files, bridge), 'INVALID_CONTENT');
    await assert.rejects(fsp.stat(path.join(tmp, ...target.split('/'))), { code: 'ENOENT' });
  });

  test('no board open: the bridge refusal comes back by code and nothing is written', async () => {
    const bridge = fakeBridge({
      serialize_board: () => {
        throw new Error('NO_BOARD: No board is open');
      },
    });
    await rejects(handleFileTool('save_board', { path: target }, files, bridge), 'NO_BOARD');
    await assert.rejects(fsp.stat(path.join(tmp, ...target.split('/'))), { code: 'ENOENT' });
  });

  test('if marking fails the file is still saved, and the result says it is not marked', async () => {
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: doc('M') }),
      mark_saved: () => {
        throw new Error('OpenShaper did not respond');
      },
    });
    const r = await handleFileTool('save_board', { path: target }, files, bridge);
    assert.equal(r.markedSaved, false);
    assert.match(r.markedSavedReason, /did not respond in time/);
  });

  test('the app may decline to mark (board changed after serializing)', async () => {
    const bridge = fakeBridge({
      serialize_board: () => ({ token: 't', json: doc('M2') }),
      mark_saved: () => ({
        markedSaved: false,
        reason: 'the board changed after it was serialized',
      }),
    });
    const r = await handleFileTool('save_board', { path: target }, files, bridge);
    assert.equal(r.markedSaved, false);
    assert.match(r.markedSavedReason, /changed/);
  });
});

describe('load_board', () => {
  test('sends the verified file text and name to the app', async () => {
    await fsp.writeFile(path.join(tmp, 'Exports', 'in.board'), doc('In'));
    const bridge = fakeBridge({
      load_board_document: (a) => ({
        status: 'loaded',
        discardedUnsaved: false,
        warnings: [],
        board: { lengthCm: 1 },
        echo: a,
      }),
    });
    const r = await handleFileTool('load_board', { path: 'Exports/in.board' }, files, bridge);
    assert.equal(r.status, 'loaded');
    assert.equal(r.sha256, sha256(Buffer.from(doc('In'))));
    const sent = bridge.calls[0].args;
    assert.equal(sent.text, doc('In'));
    assert.equal(sent.name, 'in.board');
    assert.equal(sent.discardUnsaved, false);
    assert.equal(sent.acceptWarnings, false);
  });

  test('protected files can be loaded (read-only)', async () => {
    const bridge = fakeBridge({ load_board_document: () => ({ status: 'loaded', warnings: [] }) });
    const r = await handleFileTool(
      'load_board',
      { path: 'Validation/retro-fish-twin-keel.board' },
      files,
      bridge,
    );
    assert.equal(r.status, 'loaded');
    assert.equal(
      await fsp.readFile(path.join(tmp, 'Validation', 'retro-fish-twin-keel.board'), 'utf8'),
      protectedText,
    );
  });

  test('unsaved work: the app refusal comes back as UNSAVED_CHANGES', async () => {
    await fsp.writeFile(path.join(tmp, 'Exports', 'u.board'), doc('U'));
    const bridge = fakeBridge({
      load_board_document: () => {
        throw new Error('UNSAVED_CHANGES: The open board has changes that were not saved.');
      },
    });
    await rejects(
      handleFileTool('load_board', { path: 'Exports/u.board' }, files, bridge),
      'UNSAVED_CHANGES',
    );
  });

  test('discardUnsaved and acceptWarnings are passed through only as booleans', async () => {
    await fsp.writeFile(path.join(tmp, 'Exports', 'f.board'), doc('F'));
    const bridge = fakeBridge({
      load_board_document: (a) => ({ status: 'loaded', warnings: [], seen: a }),
    });
    const r = await handleFileTool(
      'load_board',
      { path: 'Exports/f.board', discardUnsaved: true, acceptWarnings: true },
      files,
      bridge,
    );
    assert.equal(r.seen.discardUnsaved, true);
    assert.equal(r.seen.acceptWarnings, true);
    await rejects(
      handleFileTool(
        'load_board',
        { path: 'Exports/f.board', discardUnsaved: 'true' },
        files,
        bridge,
      ),
      'INVALID_ARGUMENT',
    );
  });

  test('a timeout is reported as NO_RESPONSE', async () => {
    await fsp.writeFile(path.join(tmp, 'Exports', 't.board'), doc('T'));
    const bridge = fakeBridge({
      load_board_document: () => {
        throw new Error('The operation was aborted due to timeout');
      },
    });
    await rejects(
      handleFileTool('load_board', { path: 'Exports/t.board' }, files, bridge),
      'NO_RESPONSE',
    );
  });

  test('an expired command is reported as EXPIRED', async () => {
    await fsp.writeFile(path.join(tmp, 'Exports', 'e.board'), doc('E'));
    const bridge = fakeBridge({
      load_board_document: () => {
        throw new Error('EXPIRED: command arrived after its deadline; nothing ran');
      },
    });
    await rejects(
      handleFileTool('load_board', { path: 'Exports/e.board' }, files, bridge),
      'EXPIRED',
    );
  });

  test('bad, missing, oversized or outside files never reach the app', async () => {
    await fsp.writeFile(path.join(tmp, 'Exports', 'bad.board'), '{bad');
    await fsp.writeFile(path.join(tmp, 'Exports', 'big.board'), 'x'.repeat(70 * 1024));
    const bridge = fakeBridge({});
    await rejects(
      handleFileTool('load_board', { path: 'Exports/bad.board' }, files, bridge),
      'INVALID_CONTENT',
    );
    await rejects(
      handleFileTool('load_board', { path: 'Exports/big.board' }, files, bridge),
      'TOO_LARGE',
    );
    await rejects(
      handleFileTool('load_board', { path: 'Exports/none.board' }, files, bridge),
      'NOT_FOUND',
    );
    await rejects(
      handleFileTool('load_board', { path: '../Exports/in.board' }, files, bridge),
      'INVALID_PATH',
    );
    await rejects(
      handleFileTool('load_board', { path: 'Knowledge/x.board' }, files, bridge),
      'ROOT_NOT_ALLOWED',
    );
    await rejects(
      handleFileTool('load_board', { path: 'Exports/in.board', other: 1 }, files, bridge),
      'INVALID_ARGUMENT',
    );
    assert.deepEqual(bridge.calls, []);
  });

  test('without a bridge the tool refuses cleanly', async () => {
    await rejects(
      handleFileTool('load_board', { path: 'Exports/in.board' }, files, {}),
      'NOT_READY',
    );
  });
});
