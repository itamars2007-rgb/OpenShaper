// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * MCP adapter for the board file store: tool definitions and handlers for the
 * file-based tools. Kept apart from openshaper-mcp.mjs so it can be tested without
 * an MCP transport, and apart from board-files.mjs so the file store stays free of
 * MCP concerns.
 *
 * Stage A: list_saved_boards (Node only; works with the app closed).
 * Stage B: save_board / load_board. The app serializes and opens documents with
 * its own File > Save / File > Open code (through the browser bridge); this side
 * only moves verified bytes between that code and the allowed folders.
 */
import path from 'node:path';
import { BoardFileError, createBoardFiles, DEFAULT_ROOT_NAMES } from './board-files.mjs';

/** The two original Retro Fish files: never written, whatever the arguments. */
export const PROTECTED_FILES = Object.freeze([
  {
    relPath: 'Board-Library/03-Retro-Fish/retro-fish-twin-keel_v1.0.built.board',
    sha256: '1c1e183097ace015c15db29cc27e9f606e3a1207c2f5269e409bf4bf99165f2a',
  },
  {
    relPath: 'Validation/retro-fish-twin-keel.board',
    sha256: '1c1e183097ace015c15db29cc27e9f606e3a1207c2f5269e409bf4bf99165f2a',
  },
]);

export const DEFAULT_BASE_DIR = 'C:\\Users\\itama\\Personal-Shaper';

/** Build the store from the environment (PS_BASE_DIR overrides the default folder). */
export function boardFilesFromEnv(env = process.env) {
  const baseDir = env.PS_BASE_DIR || DEFAULT_BASE_DIR;
  if (!path.isAbsolute(baseDir)) throw new Error('PS_BASE_DIR must be an absolute path');
  return createBoardFiles({
    baseDir,
    rootNames: DEFAULT_ROOT_NAMES,
    protectedFiles: PROTECTED_FILES,
  });
}

export const FILE_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'list_saved_boards',
    description:
      'List native OpenShaper .board files in the Personal Shaper library folders ' +
      '(Board-Library, Validation, Projects, Exports). Read-only. Returns relative path, ' +
      'size in bytes, modification time, SHA-256, model name, whether the file is a valid ' +
      'OpenShaper document and whether it is protected. Links and junctions are listed as ' +
      'skipped and never followed.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        folder: { type: 'string', enum: [...DEFAULT_ROOT_NAMES] },
        recursive: { type: 'boolean' },
      },
    },
  },
  {
    name: 'save_board',
    description:
      'Save the open board as a native OpenShaper .board file (the same document File > Save ' +
      'writes: geometry, metadata, reference points, handle locks, interpolation type). ' +
      'path is relative, starts with Board-Library, Validation, Projects or Exports, and ends in ' +
      '.board. Never overwrites by default. To replace an existing file you MUST first get the ' +
      "user's explicit approval in chat, then pass overwrite=true and expectedSha256 = the " +
      "current file's SHA-256 (from list_saved_boards or the EXISTS error). Protected files are " +
      'never written. The board is marked saved only after the file is written and verified.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        overwrite: { type: 'boolean' },
        expectedSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        createDirs: { type: 'boolean' },
      },
      required: ['path'],
    },
  },
  {
    name: 'load_board',
    description:
      'Open a native .board file from the Personal Shaper library in the editor, through the ' +
      "app's own File > Open path. Replaces the open board and clears its undo history. Refuses " +
      'if the open board has unsaved changes (or was never saved with save_board): save it first, ' +
      'or pass discardUnsaved=true only after the user explicitly approves losing them. Refuses ' +
      'files the importer would load with dropped content unless acceptWarnings=true. On any ' +
      'failure the open board is left unchanged.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        discardUnsaved: { type: 'boolean' },
        acceptWarnings: { type: 'boolean' },
      },
      required: ['path'],
    },
  },
]);

export const FILE_TOOL_NAMES = Object.freeze(FILE_TOOL_DEFINITIONS.map((t) => t.name));

const assertKnownArgs = (args, allowed) => {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new BoardFileError('INVALID_ARGUMENT', 'Arguments must be an object');
  }
  for (const k of Object.keys(args)) {
    if (!allowed.includes(k))
      throw new BoardFileError('INVALID_ARGUMENT', `Unknown argument "${k}"`);
  }
};

const BRIDGE_ERROR = /^([A-Z][A-Z_]+): ([\s\S]*)$/;

/**
 * Call the browser bridge, turning its failures into BoardFileErrors. Bridge errors
 * arrive as "CODE: message"; a timeout means the app did not answer in time.
 */
async function callBridge(sendCommand, action, args) {
  if (typeof sendCommand !== 'function')
    throw new BoardFileError('NOT_READY', 'The OpenShaper bridge is not available');
  try {
    return await sendCommand(action, args);
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    const m = BRIDGE_ERROR.exec(msg);
    if (m) throw new BoardFileError(m[1], m[2]);
    if (/did not respond|aborted|timeout|fetch failed|ECONNREFUSED/i.test(msg)) {
      throw new BoardFileError(
        'NO_RESPONSE',
        'OpenShaper did not respond in time. Commands are never started after their deadline; ' +
          'call get_board to confirm the open board before retrying.',
      );
    }
    throw new BoardFileError('BRIDGE_ERROR', msg);
  }
}

const optionalBoolean = (args, key) => {
  if (args[key] !== undefined && typeof args[key] !== 'boolean') {
    throw new BoardFileError('INVALID_ARGUMENT', `${key} must be a boolean`);
  }
  return args[key] ?? false;
};

const baseName = (relPath) => relPath.split('/').pop();

/** Run a file tool. Returns a plain result object; throws BoardFileError on refusal. */
export async function handleFileTool(name, args, files, { sendCommand } = {}) {
  switch (name) {
    case 'list_saved_boards': {
      assertKnownArgs(args, ['folder', 'recursive']);
      const result = await files.list({ folder: args.folder, recursive: args.recursive ?? true });
      return { units: { bytes: 'bytes', mtimeMs: 'ms since Unix epoch' }, ...result };
    }
    case 'save_board': {
      assertKnownArgs(args, ['path', 'overwrite', 'expectedSha256', 'createDirs']);
      const overwrite = optionalBoolean(args, 'overwrite');
      const createDirs = optionalBoolean(args, 'createDirs');
      if (args.expectedSha256 !== undefined && !overwrite) {
        throw new BoardFileError(
          'INVALID_ARGUMENT',
          'expectedSha256 is only used with overwrite=true',
        );
      }
      // Validate the destination before asking the app for anything.
      await files.resolve(args.path, { allowMissingDirs: createDirs });
      const doc = await callBridge(sendCommand, 'serialize_board', {});
      if (!doc || typeof doc.json !== 'string' || typeof doc.token !== 'string') {
        throw new BoardFileError('BRIDGE_ERROR', 'The app returned no document');
      }
      const written = await files.write(args.path, doc.json, {
        overwrite,
        expectedSha256: args.expectedSha256,
        createDirs,
      });
      // Only now, with the file written and verified, may the board count as saved.
      let mark;
      try {
        mark = await callBridge(sendCommand, 'mark_saved', { token: doc.token });
      } catch (e) {
        mark = {
          markedSaved: false,
          reason: e instanceof BoardFileError ? e.message : 'mark_saved failed',
        };
      }
      return {
        ...written,
        markedSaved: Boolean(mark && mark.markedSaved),
        ...(mark && mark.reason ? { markedSavedReason: mark.reason } : {}),
        units: { bytes: 'bytes' },
      };
    }
    case 'load_board': {
      assertKnownArgs(args, ['path', 'discardUnsaved', 'acceptWarnings']);
      const discardUnsaved = optionalBoolean(args, 'discardUnsaved');
      const acceptWarnings = optionalBoolean(args, 'acceptWarnings');
      const file = await files.read(args.path);
      const loaded = await callBridge(sendCommand, 'load_board_document', {
        text: file.text,
        name: baseName(file.path),
        discardUnsaved,
        acceptWarnings,
      });
      return {
        path: file.path,
        sha256: file.sha256,
        bytes: file.bytes,
        model: file.model,
        ...loaded,
        units: {
          bytes: 'bytes',
          lengthCm: 'cm',
          widthCm: 'cm',
          thicknessCm: 'cm',
          volumeLiters: 'L',
        },
      };
    }
    default:
      throw new BoardFileError('UNKNOWN_TOOL', `Unknown file tool "${name}"`);
  }
}

/** Error text for the MCP client: the code and message only, no stack or absolute paths. */
export function formatFileToolError(error) {
  if (error instanceof BoardFileError) {
    return JSON.stringify({
      error: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
  }
  return JSON.stringify({ error: 'INTERNAL', message: 'File operation failed' });
}
