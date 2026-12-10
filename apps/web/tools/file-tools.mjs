// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * MCP adapter for the board file store: tool definitions and handlers for the
 * file-based tools. Kept apart from openshaper-mcp.mjs so it can be tested without
 * an MCP transport, and apart from board-files.mjs so the file store stays free of
 * MCP concerns.
 *
 * Stage A: list_saved_boards (Node only; works with the app closed).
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
  return createBoardFiles({ baseDir, rootNames: DEFAULT_ROOT_NAMES, protectedFiles: PROTECTED_FILES });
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
]);

export const FILE_TOOL_NAMES = Object.freeze(FILE_TOOL_DEFINITIONS.map((t) => t.name));

const assertKnownArgs = (args, allowed) => {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new BoardFileError('INVALID_ARGUMENT', 'Arguments must be an object');
  }
  for (const k of Object.keys(args)) {
    if (!allowed.includes(k)) throw new BoardFileError('INVALID_ARGUMENT', `Unknown argument "${k}"`);
  }
};

/** Run a file tool. Returns a plain result object; throws BoardFileError on refusal. */
export async function handleFileTool(name, args, files) {
  switch (name) {
    case 'list_saved_boards': {
      assertKnownArgs(args, ['folder', 'recursive']);
      const result = await files.list({ folder: args.folder, recursive: args.recursive ?? true });
      return { units: { bytes: 'bytes', mtimeMs: 'ms since Unix epoch' }, ...result };
    }
    default:
      throw new BoardFileError('UNKNOWN_TOOL', `Unknown file tool "${name}"`);
  }
}

/** Error text for the MCP client: the code and message only, no stack or absolute paths. */
export function formatFileToolError(error) {
  if (error instanceof BoardFileError) {
    return JSON.stringify({ error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) });
  }
  return JSON.stringify({ error: 'INTERNAL', message: 'File operation failed' });
}
