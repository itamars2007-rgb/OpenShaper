// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Board file store — the file-management layer for native OpenShaper `.board`
 * documents.
 *
 * Deliberately independent of MCP, the browser bridge and the UI: it only knows
 * about a set of allowed root folders and `.board` files inside them. The MCP
 * server is one adapter over it; a future web server can be another (one store
 * per user, rooted at that user's storage).
 *
 * Security model (enforced here, never delegated to the caller):
 *   - Paths are relative, `/`-separated, and start with an allowed root name
 *     ("Board-Library/03-Retro-Fish/x.board"). Absolute paths, drive letters, UNC
 *     paths, `..`, empty segments, reserved Windows names, alternate data streams
 *     and characters Windows forbids are rejected before touching the disk.
 *   - Every existing component from the root down is checked with lstat: a
 *     symbolic link or a Windows junction anywhere in the path is rejected, and the
 *     real path must still be inside the real root (checked again right before a
 *     write is committed).
 *   - Only `.board` files, at most `maxBytes`, whose content parses as an
 *     OpenShaper document.
 *   - Writes never overwrite by default: a new file is created exclusively (hard
 *     link of a fully written temp file, which fails if the name exists). Replacing
 *     a file needs `overwrite: true` plus the SHA-256 of the exact version being
 *     replaced. Protected files are never written.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import path from 'node:path';

export const BOARD_EXTENSION = '.board';
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_ROOT_NAMES = Object.freeze([
  'Board-Library',
  'Validation',
  'Projects',
  'Exports',
]);
const MAX_DEPTH = 8;
const MAX_LIST_ENTRIES = 2000;
const MAX_REL_PATH_LENGTH = 400;
const MAX_SEGMENT_LENGTH = 120;
const SUPPORTED_FORMATS = new Set(['openshaper', 'board-studio']);
const MAX_SUPPORTED_VERSION = 2;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
// Characters Windows forbids in a name, plus ASCII control characters.
// eslint-disable-next-line no-control-regex -- control characters are exactly what file names must not contain
const FORBIDDEN_CHARS = /[<>:"|?*\\\u0000-\u001f]/;

/** An error the adapters can report verbatim: no stack, no absolute paths. */
export class BoardFileError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BoardFileError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new BoardFileError(code, message, details);
};

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const isWindows = process.platform === 'win32';
const norm = (p) => (isWindows ? p.toLowerCase() : p);
const isInside = (child, parent) => {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

/**
 * Validate a relative board path and split it into root name and the segments
 * below it. Pure string work: nothing here touches the disk.
 */
export function parseRelPath(relPath, rootNames) {
  if (typeof relPath !== 'string') fail('INVALID_PATH', 'Path must be a string');
  if (relPath.length === 0) fail('INVALID_PATH', 'Path is empty');
  if (relPath.length > MAX_REL_PATH_LENGTH) fail('INVALID_PATH', 'Path is too long');
  if (relPath.includes('\\')) fail('INVALID_PATH', 'Use "/" as the path separator');
  if (relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath) || path.isAbsolute(relPath)) {
    fail('INVALID_PATH', 'Absolute paths are not allowed');
  }
  const segments = relPath.split('/');
  for (const s of segments) {
    if (s === '') fail('INVALID_PATH', 'Empty path segment');
    if (s === '.' || s === '..')
      fail('INVALID_PATH', 'Relative segments ("." / "..") are not allowed');
    if (s.length > MAX_SEGMENT_LENGTH) fail('INVALID_PATH', 'Path segment is too long');
    if (FORBIDDEN_CHARS.test(s)) fail('INVALID_PATH', `Forbidden character in "${s}"`);
    if (/[. ]$/.test(s)) fail('INVALID_PATH', `A name may not end with a dot or space: "${s}"`);
    if (WINDOWS_RESERVED.test(s)) fail('INVALID_PATH', `Reserved name: "${s}"`);
  }
  const [rootName, ...rest] = segments;
  const root = rootNames.find((r) => r.toLowerCase() === rootName.toLowerCase());
  if (!root)
    fail(
      'ROOT_NOT_ALLOWED',
      `Folder "${rootName}" is not an allowed root (${rootNames.join(', ')})`,
    );
  return { rootName: root, rest };
}

/** Throw unless `p` exists and is neither a symbolic link nor a junction. */
async function assertNotLink(p, label) {
  let st;
  try {
    st = await fsp.lstat(p);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  // Node reports both symbolic links and Windows junctions as symbolic links.
  if (st.isSymbolicLink())
    fail('LINK_NOT_ALLOWED', `Links and junctions are not allowed (${label})`);
  return st;
}

/**
 * Create a store over `baseDir` (e.g. C:\Users\itama\Personal-Shaper) with the
 * given allowed root folder names directly below it.
 */
export function createBoardFiles({
  baseDir,
  rootNames = DEFAULT_ROOT_NAMES,
  protectedFiles = [],
  maxBytes = DEFAULT_MAX_BYTES,
} = {}) {
  if (typeof baseDir !== 'string' || !path.isAbsolute(baseDir)) {
    throw new Error('board-files: baseDir must be an absolute path');
  }
  const roots = [...rootNames];
  const protectedList = protectedFiles.map((p) => ({
    relPath: p.relPath,
    key: p.relPath.toLowerCase(),
    sha256: p.sha256,
  }));

  /** Real path of an allowed root; it must exist, be a directory and not a link. */
  async function realRoot(rootName) {
    const base = await fsp.realpath(baseDir);
    const dir = path.join(base, rootName);
    const st = await assertNotLink(dir, rootName);
    if (!st) fail('ROOT_MISSING', `Folder "${rootName}" does not exist`);
    if (!st.isDirectory()) fail('ROOT_MISSING', `"${rootName}" is not a folder`);
    const real = await fsp.realpath(dir);
    if (!isInside(real, base))
      fail('LINK_NOT_ALLOWED', `Folder "${rootName}" resolves outside the base folder`);
    return real;
  }

  /**
   * Resolve a relative path to an absolute one inside its root, checking every
   * existing component on the way. Missing components are allowed only when
   * `allowMissingDirs` (a write that may create folders).
   */
  async function resolve(relPath, { requireBoardExt = true, allowMissingDirs = false } = {}) {
    const { rootName, rest } = parseRelPath(relPath, roots);
    if (requireBoardExt) {
      if (rest.length === 0) fail('INVALID_PATH', 'Path must name a file inside the folder');
      const name = rest[rest.length - 1];
      if (!name.endsWith(BOARD_EXTENSION) || name.length <= BOARD_EXTENSION.length) {
        fail('INVALID_EXTENSION', `Only "${BOARD_EXTENSION}" files are allowed`);
      }
    }
    const rootReal = await realRoot(rootName);
    let cur = rootReal;
    for (let i = 0; i < rest.length; i++) {
      cur = path.join(cur, rest[i]);
      const st = await assertNotLink(cur, rest.slice(0, i + 1).join('/'));
      if (!st) {
        const isLast = i === rest.length - 1;
        if (!isLast && !allowMissingDirs) fail('NOT_FOUND', 'Folder does not exist');
        continue;
      }
      if (i < rest.length - 1 && !st.isDirectory())
        fail('INVALID_PATH', 'A path component is not a folder');
    }
    if (!isInside(cur, rootReal)) fail('OUTSIDE_ROOT', 'Path resolves outside the allowed folder');
    const canonical = [rootName, ...rest].join('/');
    return { abs: cur, rootReal, rootName, canonical };
  }

  const protectedEntry = (canonical) =>
    protectedList.find((p) => p.key === canonical.toLowerCase());

  /**
   * True when `abs` is the same file as a protected one, whatever spelling reached
   * it (case, Windows 8.3 short names): compared by real path.
   */
  async function isProtectedFile(abs) {
    let real;
    try {
      real = await fsp.realpath(abs);
    } catch {
      return false;
    }
    for (const p of protectedList) {
      try {
        const { abs: pAbs } = await resolve(p.relPath);
        if (norm(await fsp.realpath(pAbs)) === norm(real)) return true;
      } catch {
        // A protected file that does not exist cannot be hit.
      }
    }
    return false;
  }

  /** Parse and sanity-check an OpenShaper document. Deep validation is the app's readBoardJson. */
  function validateBoardText(text) {
    if (typeof text !== 'string') fail('INVALID_CONTENT', 'Board content must be text');
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > maxBytes) fail('TOO_LARGE', `Board is ${bytes} bytes; the limit is ${maxBytes}`);
    let doc;
    try {
      doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch {
      fail('INVALID_CONTENT', 'Board content is not valid JSON');
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc))
      fail('INVALID_CONTENT', 'Board content must be a JSON object');
    if (!SUPPORTED_FORMATS.has(doc.format))
      fail('INVALID_CONTENT', 'Not an OpenShaper board document (format)');
    if (!Number.isInteger(doc.version) || doc.version < 1 || doc.version > MAX_SUPPORTED_VERSION) {
      fail('INVALID_CONTENT', `Unsupported document version ${doc.version}`);
    }
    for (const k of ['outline', 'bottom', 'deck', 'crossSections']) {
      if (!Array.isArray(doc[k])) fail('INVALID_CONTENT', `Board document is missing "${k}"`);
    }
    const model =
      doc.metadata && typeof doc.metadata.model === 'string' ? doc.metadata.model : null;
    return { doc, bytes, model };
  }

  async function readBuffer(abs) {
    const st = await fsp.stat(abs);
    if (!st.isFile()) fail('NOT_A_FILE', 'Path is not a file');
    if (st.size > maxBytes) fail('TOO_LARGE', `File is ${st.size} bytes; the limit is ${maxBytes}`);
    const fh = await fsp.open(abs, fsConstants.O_RDONLY);
    try {
      const buf = Buffer.alloc(st.size);
      const { bytesRead } = await fh.read(buf, 0, st.size, 0);
      if (bytesRead !== st.size) fail('READ_FAILED', 'File changed while reading');
      // A file that grew between stat and read is refused rather than truncated.
      const more = await fh.read(Buffer.alloc(1), 0, 1, st.size);
      if (more.bytesRead !== 0) fail('READ_FAILED', 'File changed while reading');
      return { buf, mtimeMs: st.mtimeMs };
    } finally {
      await fh.close();
    }
  }

  /** List `.board` files under the allowed roots (or one root). Links are reported, never followed. */
  async function list({ folder, recursive = true } = {}) {
    let names = roots;
    if (folder !== undefined) {
      const parsed = parseRelPath(folder, roots);
      if (parsed.rest.length > 0)
        fail('INVALID_PATH', 'folder must be one of the allowed root names');
      names = [parsed.rootName];
    }
    if (typeof recursive !== 'boolean') fail('INVALID_ARGUMENT', 'recursive must be a boolean');
    const files = [];
    const skipped = [];
    let truncated = false;
    for (const rootName of names) {
      let rootReal;
      try {
        rootReal = await realRoot(rootName);
      } catch (e) {
        if (e instanceof BoardFileError && e.code === 'ROOT_MISSING') continue;
        throw e;
      }
      const walk = async (dirAbs, relParts, depth) => {
        if (truncated) return;
        const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
          if (files.length + skipped.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            return;
          }
          const rel = [rootName, ...relParts, ent.name].join('/');
          const abs = path.join(dirAbs, ent.name);
          const st = await fsp.lstat(abs);
          if (st.isSymbolicLink()) {
            skipped.push({ path: rel, reason: 'link or junction (not followed)' });
            continue;
          }
          if (st.isDirectory()) {
            if (recursive && depth < MAX_DEPTH) await walk(abs, [...relParts, ent.name], depth + 1);
            continue;
          }
          if (!st.isFile() || !ent.name.endsWith(BOARD_EXTENSION)) continue;
          files.push(await describe(abs, rel, st));
        }
      };
      await walk(rootReal, [], 0);
    }
    return { files, skipped, truncated };
  }

  async function describe(abs, rel, st) {
    const entry = {
      path: rel,
      bytes: st.size,
      mtimeMs: st.mtimeMs,
      sha256: null,
      model: null,
      valid: false,
      protected: Boolean(protectedEntry(rel)),
    };
    if (st.size > maxBytes) {
      entry.error = `larger than ${maxBytes} bytes`;
      return entry;
    }
    try {
      const { buf } = await readBuffer(abs);
      entry.sha256 = sha256(buf);
      const { model } = validateBoardText(buf.toString('utf8'));
      entry.model = model;
      entry.valid = true;
    } catch (e) {
      entry.error = e instanceof BoardFileError ? e.message : 'unreadable';
    }
    if (!entry.protected) entry.protected = await isProtectedFile(abs);
    const prot = protectedEntry(rel);
    if (prot && entry.sha256 && prot.sha256 && entry.sha256 !== prot.sha256)
      entry.protectedHashMismatch = true;
    return entry;
  }

  /** Read and validate a board file. */
  async function read(relPath) {
    const { abs, canonical } = await resolve(relPath);
    const st = await assertNotLink(abs, canonical);
    if (!st) fail('NOT_FOUND', `File not found: ${canonical}`);
    const { buf, mtimeMs } = await readBuffer(abs);
    const text = buf.toString('utf8');
    const { bytes, model } = validateBoardText(text);
    const isProt = Boolean(protectedEntry(canonical)) || (await isProtectedFile(abs));
    return { path: canonical, text, bytes, sha256: sha256(buf), mtimeMs, model, protected: isProt };
  }

  /**
   * Write a board document. New files are created exclusively; replacing one needs
   * `overwrite: true` and the SHA-256 of the version being replaced.
   */
  async function write(
    relPath,
    text,
    { overwrite = false, expectedSha256 = undefined, createDirs = false } = {},
  ) {
    if (typeof overwrite !== 'boolean') fail('INVALID_ARGUMENT', 'overwrite must be a boolean');
    validateBoardText(text);
    const pre = await resolve(relPath, { allowMissingDirs: createDirs });
    if (protectedEntry(pre.canonical))
      fail('PROTECTED', `"${pre.canonical}" is protected and cannot be written`);

    const existing = await assertNotLink(pre.abs, pre.canonical);
    if (existing && !existing.isFile()) fail('NOT_A_FILE', 'Path exists and is not a file');
    if (existing && (await isProtectedFile(pre.abs)))
      fail('PROTECTED', `"${pre.canonical}" is protected and cannot be written`);
    if (existing && !overwrite) {
      const cur = sha256((await readBuffer(pre.abs)).buf);
      fail('EXISTS', `File already exists: ${pre.canonical}`, { sha256: cur });
    }
    if (!existing && overwrite)
      fail('NOT_FOUND', 'overwrite was requested but the file does not exist');
    if (overwrite) {
      if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
        fail(
          'HASH_REQUIRED',
          'overwrite needs expectedSha256 (64 lowercase hex characters) of the current file',
        );
      }
    }

    const dir = path.dirname(pre.abs);
    if (createDirs) {
      await fsp.mkdir(dir, { recursive: true });
    }
    // Re-resolve after any folder creation: nothing on the path may have become a link.
    const target = await resolve(relPath);
    const dirReal = await fsp.realpath(path.dirname(target.abs));
    if (!isInside(dirReal, target.rootReal))
      fail('OUTSIDE_ROOT', 'Target folder resolves outside the allowed folder');

    const data = Buffer.from(text, 'utf8');
    const tmp = path.join(
      dirReal,
      `.${path.basename(target.abs)}.${randomBytes(6).toString('hex')}.tmp`,
    );
    const fh = await fsp.open(tmp, 'wx');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    const finalAbs = path.join(dirReal, path.basename(target.abs));
    try {
      if (overwrite) {
        // Check the hash as late as possible, then replace atomically.
        const curSt = await assertNotLink(finalAbs, target.canonical);
        if (!curSt) fail('NOT_FOUND', 'File disappeared before it could be replaced');
        if (await isProtectedFile(finalAbs))
          fail('PROTECTED', `"${target.canonical}" is protected and cannot be written`);
        const cur = sha256((await readBuffer(finalAbs)).buf);
        if (cur !== expectedSha256)
          fail('HASH_MISMATCH', 'The file changed: its SHA-256 does not match expectedSha256', {
            sha256: cur,
          });
        await fsp.rename(tmp, finalAbs);
      } else {
        try {
          await fsp.link(tmp, finalAbs); // fails with EEXIST if the name exists: no-clobber
        } catch (e) {
          if (e.code === 'EEXIST') fail('EXISTS', `File already exists: ${target.canonical}`);
          if (['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP'].includes(e.code)) {
            await fsp.copyFile(tmp, finalAbs, fsConstants.COPYFILE_EXCL);
          } else {
            throw e;
          }
        }
        await fsp.unlink(tmp);
      }
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      if (e.code === 'EEXIST') fail('EXISTS', `File already exists: ${target.canonical}`);
      throw e;
    }
    // Verify what landed on disk.
    const back = await read(target.canonical);
    const want = sha256(data);
    if (back.sha256 !== want) fail('VERIFY_FAILED', 'Written file does not match the data sent');
    return {
      path: back.path,
      bytes: back.bytes,
      sha256: back.sha256,
      model: back.model,
      overwritten: overwrite,
    };
  }

  return {
    list,
    read,
    write,
    resolve,
    validateBoardText,
    roots: Object.freeze([...roots]),
    maxBytes,
  };
}
