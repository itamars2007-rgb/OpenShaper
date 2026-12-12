// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Save and load for the Claude bridge (dev only), on top of the app's own file
 * mechanisms:
 *   - a document is serialized with {@link boardDocumentJson} — the exact bytes
 *     File > Save downloads;
 *   - a document is opened with {@link openBoardFile} and committed through the
 *     same host callback File > Open uses.
 *
 * Writing to disk is not done here (the browser cannot): the MCP server writes the
 * serialized text, verifies it, and only then calls {@link markSaved}. That is the
 * only thing that establishes the "saved" baseline used to protect unsaved work.
 *
 * The UI is reached through a small host interface that App registers, so this
 * module holds no React state and can be tested with a fake host.
 */
import type { BezierBoard, RefPoints } from '@openshaper/kernel';
import {
  boardDocumentJson,
  decideImport,
  openBoardFile,
  type BoardMeta,
  type OpenedBoard,
} from './file-io';

/** What App lends the bridge. */
export interface ClaudeFileHost {
  /** False until the editor has restored its session (no board to protect yet). */
  isReady(): boolean;
  getBoard(): BezierBoard | null;
  getRefPoints(): RefPoints;
  getMeta(): BoardMeta;
  /** Commit an opened board exactly as File > Open does (store, metadata, recent list). */
  commitOpened(opened: OpenedBoard, fileName: string): void;
}

/** An error the MCP side reports by code. Its message is `CODE: text`. */
export class ClaudeFileError extends Error {
  constructor(
    readonly code: string,
    text: string,
  ) {
    super(`${code}: ${text}`);
    this.name = 'ClaudeFileError';
  }
}

let host: ClaudeFileHost | null = null;
/** Document text at the last verified save or successful load; null = unknown. */
let savedBaseline: string | null = null;
/** Serializations handed out by serializeForSave, keyed by token, awaiting markSaved. */
const pendingSaves = new Map<string, string>();
const MAX_PENDING = 8;

export function registerClaudeFileHost(h: ClaudeFileHost): () => void {
  host = h;
  return () => {
    if (host === h) host = null;
  };
}

/** Test hook: forget all state. */
export function resetClaudeFilesForTest(): void {
  host = null;
  savedBaseline = null;
  pendingSaves.clear();
}

const requireHost = (): ClaudeFileHost => {
  if (!host) throw new ClaudeFileError('NOT_READY', 'The editor is not ready');
  if (!host.isReady())
    throw new ClaudeFileError('NOT_READY', 'The editor is still restoring its session');
  return host;
};

/** The current document as File > Save would write it, or null with no board. */
function currentDocument(h: ClaudeFileHost): string | null {
  const board = h.getBoard();
  return board ? boardDocumentJson(board, h.getMeta(), h.getRefPoints()) : null;
}

/**
 * Whether the open board differs from the last verified save or load. With no known
 * baseline (opened another way, or a fresh session) any board counts as unsaved:
 * the safe answer when work could be lost.
 */
export function documentState(): { hasBoard: boolean; unsaved: boolean; baselineKnown: boolean } {
  const h = requireHost();
  const cur = currentDocument(h);
  if (cur === null)
    return { hasBoard: false, unsaved: false, baselineKnown: savedBaseline !== null };
  return {
    hasBoard: true,
    unsaved: savedBaseline === null || cur !== savedBaseline,
    baselineKnown: savedBaseline !== null,
  };
}

const newToken = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Serialize the open board for the MCP server to write. Changes nothing. */
export function serializeForSave(): { token: string; json: string; model: string | null } {
  const h = requireHost();
  const json = currentDocument(h);
  if (json === null) throw new ClaudeFileError('NO_BOARD', 'No board is open');
  const token = newToken();
  pendingSaves.set(token, json);
  while (pendingSaves.size > MAX_PENDING) pendingSaves.delete(pendingSaves.keys().next().value!);
  const model = h.getMeta().model?.trim() || null;
  return { token, json, model };
}

/**
 * Record that the serialization behind `token` is now on disk and verified. The
 * board counts as saved only if it has not changed since it was serialized.
 */
export function markSaved(token: unknown): { markedSaved: boolean; reason?: string } {
  const h = requireHost();
  if (typeof token !== 'string')
    throw new ClaudeFileError('INVALID_ARGUMENT', 'token must be a string');
  const json = pendingSaves.get(token);
  pendingSaves.delete(token);
  if (json === undefined) return { markedSaved: false, reason: 'unknown or expired save token' };
  if (currentDocument(h) !== json) {
    return {
      markedSaved: false,
      reason: 'the board changed after it was serialized; it is not marked saved',
    };
  }
  savedBaseline = json;
  return { markedSaved: true };
}

export interface LoadDocumentArgs {
  text: string;
  /** File name, for the importer choice and the recent list. Must end in .board. */
  name: string;
  /** Replace a board with unsaved changes (only after the user approved it). */
  discardUnsaved?: boolean;
  /** Load even when the importer reports dropped content. */
  acceptWarnings?: boolean;
  /** Epoch ms after which the load must not be committed (the caller has given up). */
  expiresAt?: number;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Open a .board document and commit it as File > Open does. Every check runs
 * before the commit, so any failure leaves the open board untouched.
 */
export async function loadDocument(args: LoadDocumentArgs): Promise<{
  status: 'loaded';
  discardedUnsaved: boolean;
  warnings: { severity: string; message: string }[];
}> {
  const now = args.now ?? Date.now;
  const h = requireHost();
  if (typeof args.text !== 'string' || args.text.length === 0) {
    throw new ClaudeFileError('INVALID_ARGUMENT', 'text must be a non-empty string');
  }
  if (typeof args.name !== 'string' || !args.name.toLowerCase().endsWith('.board')) {
    throw new ClaudeFileError('INVALID_ARGUMENT', 'name must be a .board file name');
  }
  for (const k of ['discardUnsaved', 'acceptWarnings'] as const) {
    if (args[k] !== undefined && typeof args[k] !== 'boolean') {
      throw new ClaudeFileError('INVALID_ARGUMENT', `${k} must be a boolean`);
    }
  }
  const expired = () => typeof args.expiresAt === 'number' && now() > args.expiresAt;
  if (expired())
    throw new ClaudeFileError('EXPIRED', 'The load request expired before it ran; nothing changed');

  const state = documentState();
  if (state.hasBoard && state.unsaved && !args.discardUnsaved) {
    throw new ClaudeFileError(
      'UNSAVED_CHANGES',
      state.baselineKnown
        ? 'The open board has changes that were not saved. Save it first, or pass discardUnsaved after the user approves.'
        : 'The open board was not saved through save_board, so it may hold unsaved work. Save it first, or pass discardUnsaved after the user approves.',
    );
  }

  // Parse with the app's own importer. A throw here leaves everything as it was.
  let opened: OpenedBoard;
  try {
    opened = await openBoardFile(new File([args.text], args.name, { type: 'application/json' }));
  } catch (e) {
    throw new ClaudeFileError(
      'INVALID_CONTENT',
      `Could not open the board: ${(e as Error).message}`,
    );
  }
  const decision = decideImport(opened.warnings);
  const warnings = [...decision.dropped, ...decision.info].map((w) => ({
    severity: w.severity,
    message: w.message,
  }));
  if (decision.action === 'confirm' && !args.acceptWarnings) {
    throw new ClaudeFileError(
      'IMPORT_WARNINGS',
      `The importer would drop content (${decision.dropped.length} warning(s)): ` +
        decision.dropped.map((w) => w.message).join(' | '),
    );
  }
  // Parsing is async: re-check the deadline and the unsaved state just before committing.
  if (expired())
    throw new ClaudeFileError(
      'EXPIRED',
      'The load request expired before it could be committed; nothing changed',
    );
  const again = documentState();
  if (again.hasBoard && again.unsaved && !args.discardUnsaved) {
    throw new ClaudeFileError(
      'UNSAVED_CHANGES',
      'The open board changed while the file was being read; nothing changed',
    );
  }

  h.commitOpened(opened, args.name);

  // The baseline is the document as the editor now holds it (load may normalize).
  const board = h.getBoard();
  savedBaseline = board ? boardDocumentJson(board, opened.meta, h.getRefPoints()) : null;
  pendingSaves.clear();
  return { status: 'loaded', discardedUnsaved: Boolean(state.hasBoard && state.unsaved), warnings };
}
