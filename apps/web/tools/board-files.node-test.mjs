// SPDX-License-Identifier: GPL-3.0-or-later
// Run: node --test apps/web/tools/board-files.node-test.mjs
// Named *.node-test.mjs (not *.test.mjs) so Vitest does not collect it: it uses node:test.
// Uses only Node built-ins (node:test), so it runs without the workspace toolchain.
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { BoardFileError, createBoardFiles, parseRelPath, sha256 } from './board-files.mjs';
import {
  FILE_TOOL_NAMES,
  formatFileToolError,
  handleFileTool,
  PROTECTED_FILES,
} from './file-tools.mjs';

const ROOTS = ['Board-Library', 'Validation', 'Projects', 'Exports'];
const isWindows = process.platform === 'win32';

const boardText = (model = 'Test Board', extra = {}) =>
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
      ...extra,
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

let tmp;
let base;
let outside;
let files;
let protectedText;

before(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ps-board-files-'));
  base = path.join(tmp, 'Personal-Shaper');
  outside = path.join(tmp, 'outside');
  await fsp.mkdir(outside, { recursive: true });
  for (const r of ROOTS) await fsp.mkdir(path.join(base, r), { recursive: true });
  await fsp.mkdir(path.join(base, 'Knowledge'), { recursive: true });
  await fsp.mkdir(path.join(base, 'Board-Library', '03-Retro-Fish'), { recursive: true });
  protectedText = boardText('Retro Fish - Twin Keel');
  await fsp.writeFile(
    path.join(base, 'Board-Library', '03-Retro-Fish', 'retro-fish-twin-keel_v1.0.built.board'),
    protectedText,
  );
  await fsp.writeFile(path.join(base, 'Validation', 'retro-fish-twin-keel.board'), protectedText);
  await fsp.writeFile(path.join(base, 'Validation', 'note.md'), '# not a board');
  await fsp.writeFile(path.join(base, 'Projects', 'broken.board'), '{ not json');
  await fsp.writeFile(
    path.join(base, 'Knowledge', 'secret.board'),
    boardText('outside allowed roots'),
  );
  await fsp.writeFile(path.join(outside, 'evil.board'), boardText('evil'));
  files = createBoardFiles({
    baseDir: base,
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

describe('parseRelPath (pure validation)', () => {
  const bad = [
    ['', 'INVALID_PATH'],
    ['../Board-Library/x.board', 'INVALID_PATH'],
    ['Board-Library/../Knowledge/secret.board', 'INVALID_PATH'],
    ['Board-Library/./x.board', 'INVALID_PATH'],
    ['/Board-Library/x.board', 'INVALID_PATH'],
    ['C:/Users/x.board', 'INVALID_PATH'],
    ['C:x.board', 'INVALID_PATH'],
    ['Board-Library\\x.board', 'INVALID_PATH'],
    ['\\\\server\\share\\x.board', 'INVALID_PATH'],
    ['Board-Library//x.board', 'INVALID_PATH'],
    ['Board-Library/x.board:stream', 'INVALID_PATH'],
    ['Board-Library/con.board', 'INVALID_PATH'],
    ['Board-Library/NUL', 'INVALID_PATH'],
    ['Board-Library/x.board.', 'INVALID_PATH'],
    ['Board-Library/x.board ', 'INVALID_PATH'],
    ['Board-Library/a\u0000b.board', 'INVALID_PATH'],
    ['Board-Library/a?.board', 'INVALID_PATH'],
    ['Knowledge/secret.board', 'ROOT_NOT_ALLOWED'],
    ['Instructions/x.board', 'ROOT_NOT_ALLOWED'],
  ];
  for (const [p, code] of bad) {
    test(`rejects ${JSON.stringify(p)}`, () => {
      assert.throws(
        () => parseRelPath(p, ROOTS),
        (e) => e.code === code,
      );
    });
  }
  test('rejects non-strings', () => {
    for (const v of [undefined, null, 5, {}, ['Board-Library']]) {
      assert.throws(
        () => parseRelPath(v, ROOTS),
        (e) => e.code === 'INVALID_PATH',
      );
    }
  });
  test('rejects overlong paths', () => {
    assert.throws(
      () => parseRelPath(`Board-Library/${'a'.repeat(500)}.board`, ROOTS),
      (e) => e.code === 'INVALID_PATH',
    );
  });
  test('accepts a normal path and normalizes the root name case', () => {
    const r = parseRelPath('board-library/03-Retro-Fish/x.board', ROOTS);
    assert.equal(r.rootName, 'Board-Library');
    assert.deepEqual(r.rest, ['03-Retro-Fish', 'x.board']);
  });
});

describe('list', () => {
  test('lists only .board files inside allowed roots, with hash and validity', async () => {
    const { files: list, truncated } = await files.list();
    assert.equal(truncated, false);
    const paths = list.map((f) => f.path).sort();
    assert.deepEqual(paths, [
      'Board-Library/03-Retro-Fish/retro-fish-twin-keel_v1.0.built.board',
      'Projects/broken.board',
      'Validation/retro-fish-twin-keel.board',
    ]);
    const rf = list.find((f) => f.path.startsWith('Validation/retro'));
    assert.equal(rf.valid, true);
    assert.equal(rf.model, 'Retro Fish - Twin Keel');
    assert.equal(rf.sha256, sha256(Buffer.from(protectedText)));
    assert.equal(rf.protected, true);
    const broken = list.find((f) => f.path === 'Projects/broken.board');
    assert.equal(broken.valid, false);
    assert.match(broken.error, /JSON/);
  });
  test('never lists files outside the allowed roots', async () => {
    const { files: list } = await files.list();
    assert.ok(!list.some((f) => f.path.includes('secret') || f.path.includes('evil')));
  });
  test('folder filter and invalid folder', async () => {
    const { files: list } = await files.list({ folder: 'Projects' });
    assert.deepEqual(
      list.map((f) => f.path),
      ['Projects/broken.board'],
    );
    await rejects(files.list({ folder: 'Knowledge' }), 'ROOT_NOT_ALLOWED');
    await rejects(files.list({ folder: 'Projects/sub' }), 'INVALID_PATH');
    await rejects(files.list({ folder: '../outside' }), 'INVALID_PATH');
    await rejects(files.list({ recursive: 'yes' }), 'INVALID_ARGUMENT');
  });
  test('oversized files are listed with an error, not read', async () => {
    await fsp.writeFile(path.join(base, 'Exports', 'huge.board'), 'x'.repeat(70 * 1024));
    const { files: list } = await files.list({ folder: 'Exports' });
    const huge = list.find((f) => f.path === 'Exports/huge.board');
    assert.equal(huge.valid, false);
    assert.equal(huge.sha256, null);
    assert.match(huge.error, /larger than/);
    await fsp.unlink(path.join(base, 'Exports', 'huge.board'));
  });
});

describe('read', () => {
  test('reads and validates a board', async () => {
    const r = await files.read('Validation/retro-fish-twin-keel.board');
    assert.equal(r.text, protectedText);
    assert.equal(r.sha256, sha256(Buffer.from(protectedText)));
    assert.equal(r.protected, true);
  });
  test('refuses non-.board, missing, invalid and oversized files', async () => {
    await rejects(files.read('Validation/note.md'), 'INVALID_EXTENSION');
    await rejects(files.read('Validation/missing.board'), 'NOT_FOUND');
    await rejects(files.read('Projects/broken.board'), 'INVALID_CONTENT');
    await fsp.writeFile(path.join(base, 'Exports', 'big.board'), 'x'.repeat(70 * 1024));
    await rejects(files.read('Exports/big.board'), 'TOO_LARGE');
    await fsp.unlink(path.join(base, 'Exports', 'big.board'));
  });
  test('refuses documents that are not OpenShaper boards', async () => {
    const cases = [
      [
        'wrongformat.board',
        JSON.stringify({
          format: 'x',
          version: 2,
          outline: [],
          bottom: [],
          deck: [],
          crossSections: [],
        }),
      ],
      [
        'future.board',
        JSON.stringify({
          format: 'openshaper',
          version: 99,
          outline: [],
          bottom: [],
          deck: [],
          crossSections: [],
        }),
      ],
      ['missing.board', JSON.stringify({ format: 'openshaper', version: 2, outline: [] })],
      ['array.board', '[]'],
    ];
    for (const [name, text] of cases) {
      await fsp.writeFile(path.join(base, 'Exports', name), text);
      await rejects(files.read(`Exports/${name}`), 'INVALID_CONTENT');
      await fsp.unlink(path.join(base, 'Exports', name));
    }
  });
  test('accepts a UTF-8 BOM', async () => {
    await fsp.writeFile(path.join(base, 'Exports', 'bom.board'), '\ufeff' + boardText('bom'));
    const r = await files.read('Exports/bom.board');
    assert.equal(r.model, 'bom');
    await fsp.unlink(path.join(base, 'Exports', 'bom.board'));
  });
});

describe('write', () => {
  test('creates a new file exclusively and verifies it', async () => {
    const text = boardText('New');
    const r = await files.write('Projects/new.board', text);
    assert.equal(r.sha256, sha256(Buffer.from(text)));
    assert.equal(r.overwritten, false);
    assert.equal(await fsp.readFile(path.join(base, 'Projects', 'new.board'), 'utf8'), text);
    const left = (await fsp.readdir(path.join(base, 'Projects'))).filter((n) => n.endsWith('.tmp'));
    assert.deepEqual(left, [], 'no temp files left behind');
  });
  test('never overwrites without overwrite=true, and reports the current hash', async () => {
    const before = await fsp.readFile(path.join(base, 'Projects', 'new.board'));
    await assert.rejects(files.write('Projects/new.board', boardText('Other')), (e) => {
      assert.equal(e.code, 'EXISTS');
      assert.equal(e.details.sha256, sha256(before));
      return true;
    });
    assert.deepEqual(await fsp.readFile(path.join(base, 'Projects', 'new.board')), before);
  });
  test('overwrite needs a matching expectedSha256', async () => {
    const cur = sha256(await fsp.readFile(path.join(base, 'Projects', 'new.board')));
    await rejects(
      files.write('Projects/new.board', boardText('X'), { overwrite: true }),
      'HASH_REQUIRED',
    );
    await rejects(
      files.write('Projects/new.board', boardText('X'), { overwrite: true, expectedSha256: 'abc' }),
      'HASH_REQUIRED',
    );
    await rejects(
      files.write('Projects/new.board', boardText('X'), {
        overwrite: true,
        expectedSha256: '0'.repeat(64),
      }),
      'HASH_MISMATCH',
    );
    await rejects(
      files.write('Projects/new.board', boardText('X'), { overwrite: 'true', expectedSha256: cur }),
      'INVALID_ARGUMENT',
    );
    const r = await files.write('Projects/new.board', boardText('Replaced'), {
      overwrite: true,
      expectedSha256: cur,
    });
    assert.equal(r.overwritten, true);
    assert.equal(r.model, 'Replaced');
  });
  test('overwrite of a missing file is refused', async () => {
    await rejects(
      files.write('Projects/none.board', boardText(), {
        overwrite: true,
        expectedSha256: '0'.repeat(64),
      }),
      'NOT_FOUND',
    );
  });
  test('protected Retro Fish files are never written, by any spelling', async () => {
    const h = sha256(Buffer.from(protectedText));
    for (const p of [
      'Validation/retro-fish-twin-keel.board',
      'Board-Library/03-Retro-Fish/retro-fish-twin-keel_v1.0.built.board',
      'validation/RETRO-FISH-TWIN-KEEL.board',
    ]) {
      await rejects(
        files.write(p, boardText('evil'), { overwrite: true, expectedSha256: h }),
        'PROTECTED',
      );
      await rejects(files.write(p, boardText('evil')), 'PROTECTED');
    }
    assert.equal(
      await fsp.readFile(path.join(base, 'Validation', 'retro-fish-twin-keel.board'), 'utf8'),
      protectedText,
    );
  });
  test('refuses invalid or oversized content and leaves nothing behind', async () => {
    await rejects(files.write('Projects/bad.board', '{oops'), 'INVALID_CONTENT');
    await rejects(
      files.write('Projects/bad.board', JSON.stringify({ format: 'openshaper', version: 2 })),
      'INVALID_CONTENT',
    );
    await rejects(files.write('Projects/bad.board', 42), 'INVALID_CONTENT');
    await rejects(files.write('Projects/big.board', boardText('x'.repeat(70 * 1024))), 'TOO_LARGE');
    const names = await fsp.readdir(path.join(base, 'Projects'));
    assert.ok(!names.includes('bad.board') && !names.includes('big.board'));
  });
  test('refuses paths outside the roots and wrong extensions', async () => {
    await rejects(files.write('Knowledge/x.board', boardText()), 'ROOT_NOT_ALLOWED');
    await rejects(files.write('Projects/../Knowledge/x.board', boardText()), 'INVALID_PATH');
    await rejects(files.write('Projects/x.board.json', boardText()), 'INVALID_EXTENSION');
    await rejects(files.write('Projects/x.txt', boardText()), 'INVALID_EXTENSION');
    await rejects(files.write('Projects/.board', boardText()), 'INVALID_EXTENSION');
  });
  test('missing folders are refused unless createDirs, and created inside the root', async () => {
    await rejects(files.write('Projects/new-dir/a.board', boardText()), 'NOT_FOUND');
    const r = await files.write('Projects/new-dir/sub/a.board', boardText('nested'), {
      createDirs: true,
    });
    assert.equal(r.path, 'Projects/new-dir/sub/a.board');
  });
});

describe('links and junctions', () => {
  const tryLink = async (target, linkPath, type) => {
    try {
      await fsp.symlink(target, linkPath, type);
      return true;
    } catch (e) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(e.code)) return false;
      throw e;
    }
  };

  test('a linked folder inside a root is not followed, read or written', async (t) => {
    const link = path.join(base, 'Projects', 'escape');
    const type = isWindows ? 'junction' : 'dir';
    if (!(await tryLink(outside, link, type))) return t.skip('cannot create directory links here');
    const { skipped, files: list } = await files.list({ folder: 'Projects' });
    assert.ok(skipped.some((s) => s.path === 'Projects/escape'));
    assert.ok(!list.some((f) => f.path.includes('evil')));
    await rejects(files.read('Projects/escape/evil.board'), 'LINK_NOT_ALLOWED');
    await rejects(files.write('Projects/escape/new.board', boardText()), 'LINK_NOT_ALLOWED');
    await rejects(
      files.write('Projects/escape/deep/new.board', boardText(), { createDirs: true }),
      'LINK_NOT_ALLOWED',
    );
    assert.deepEqual((await fsp.readdir(outside)).sort(), ['evil.board']);
    await fsp.rm(link, { recursive: false, force: true }).catch(() => fsp.unlink(link));
  });

  test('a linked root folder is refused', async (t) => {
    const altBase = path.join(tmp, 'alt-base');
    await fsp.mkdir(altBase, { recursive: true });
    const type = isWindows ? 'junction' : 'dir';
    if (!(await tryLink(outside, path.join(altBase, 'Projects'), type)))
      return t.skip('cannot create directory links here');
    const alt = createBoardFiles({ baseDir: altBase, rootNames: ROOTS });
    await rejects(alt.read('Projects/evil.board'), 'LINK_NOT_ALLOWED');
    await rejects(alt.write('Projects/x.board', boardText()), 'LINK_NOT_ALLOWED');
  });

  test('a file link is refused for read and overwrite', async (t) => {
    const link = path.join(base, 'Exports', 'link.board');
    if (!(await tryLink(path.join(outside, 'evil.board'), link, 'file')))
      return t.skip('cannot create file links here (needs Developer Mode on Windows)');
    await rejects(files.read('Exports/link.board'), 'LINK_NOT_ALLOWED');
    const h = sha256(await fsp.readFile(path.join(outside, 'evil.board')));
    await rejects(
      files.write('Exports/link.board', boardText(), { overwrite: true, expectedSha256: h }),
      'LINK_NOT_ALLOWED',
    );
    assert.match(await fsp.readFile(path.join(outside, 'evil.board'), 'utf8'), /evil/);
    await fsp.unlink(link);
  });
});

describe('MCP adapter (file-tools)', () => {
  test('exposes the file tools', () => {
    assert.deepEqual([...FILE_TOOL_NAMES], ['list_saved_boards', 'save_board', 'load_board']);
  });
  test('list_saved_boards returns units and files', async () => {
    const r = await handleFileTool('list_saved_boards', { folder: 'Validation' }, files);
    assert.equal(r.units.bytes, 'bytes');
    assert.deepEqual(
      r.files.map((f) => f.path),
      ['Validation/retro-fish-twin-keel.board'],
    );
  });
  test('rejects unknown arguments and non-object arguments', async () => {
    await rejects(handleFileTool('list_saved_boards', { path: '../x' }, files), 'INVALID_ARGUMENT');
    await rejects(handleFileTool('list_saved_boards', null, files), 'INVALID_ARGUMENT');
    await rejects(handleFileTool('list_saved_boards', [], files), 'INVALID_ARGUMENT');
  });
  test('errors are reported without stacks or absolute paths', () => {
    const msg = formatFileToolError(
      new BoardFileError('EXISTS', 'File already exists: Projects/x.board', { sha256: 'a' }),
    );
    assert.deepEqual(JSON.parse(msg), {
      error: 'EXISTS',
      message: 'File already exists: Projects/x.board',
      details: { sha256: 'a' },
    });
    const internal = JSON.parse(formatFileToolError(new Error(`ENOENT ${tmp}`)));
    assert.deepEqual(internal, { error: 'INTERNAL', message: 'File operation failed' });
  });
  test('protected list matches the real Retro Fish hash', () => {
    for (const p of PROTECTED_FILES)
      assert.equal(p.sha256, '1c1e183097ace015c15db29cc27e9f606e3a1207c2f5269e409bf4bf99165f2a');
  });
});
