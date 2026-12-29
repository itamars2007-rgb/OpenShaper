/**
 * Serves board templates and family rules from the Personal-Shaper documents
 * folder, which is kept outside this repository on purpose: the verified
 * templates and their rules are not published with the open-source code.
 *
 * Only the family index and the files of its validated families are served
 * (allowedFromIndex). Everything else (rider
 * profiles, notes, other folders) is refused, whatever the request path says.
 */
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** URL prefix the app fetches library files from. */
export const LIBRARY_PREFIX = '/library/';

/** The family index: the one file always served, and the source of the rest. */
export const INDEX_FILE = 'Board-Library/families.json';

const FILE_KEYS = ['board', 'spec', 'rules', 'fit', 'explain'] as const;

/** A library path the server may ever serve: under Board-Library/, a plain relative path. */
function safeLibraryPath(p: unknown): p is string {
  return (
    typeof p === 'string' &&
    p.startsWith('Board-Library/') &&
    /^[\w./-]+$/.test(p) &&
    !p.includes('..') &&
    !p.includes('//') &&
    /\.(board|json)$/.test(p)
  );
}

/**
 * The files of the validated families in the index, plus the index itself and
 * the general explanations.
 * Planned families, unknown keys and any path outside Board-Library/ are left
 * out, so a mistake in the index can never expose other folders.
 */
export function allowedFromIndex(indexText: string): string[] {
  const allowed = [INDEX_FILE];
  let index: unknown;
  try {
    index = JSON.parse(indexText);
  } catch {
    return allowed;
  }
  const { families, explanations } = (index ?? {}) as Record<string, unknown>;
  if (safeLibraryPath(explanations)) allowed.push(explanations);
  if (!Array.isArray(families)) return allowed;
  for (const f of families as Record<string, unknown>[]) {
    if (!f || f.status !== 'validated') continue;
    for (const k of FILE_KEYS) if (safeLibraryPath(f[k])) allowed.push(f[k]);
  }
  return allowed;
}

/**
 * Maps a request URL to an allowed file under `root`, or returns null.
 * Pure (no file access), so it can be tested on its own.
 */
export function resolveLibraryFile(
  root: string,
  url: string,
  allowedFiles: readonly string[],
): string | null {
  if (!url.startsWith(LIBRARY_PREFIX)) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(url.slice(LIBRARY_PREFIX.length).split('?')[0] ?? '');
  } catch {
    return null;
  }
  if (rel.includes('\\') || rel.includes('..') || isAbsolute(rel)) return null;
  if (!allowedFiles.includes(rel)) return null;
  const full = normalize(join(root, rel));
  const base = normalize(root.endsWith(sep) ? root : root + sep);
  return full.startsWith(base) ? full : null;
}

/** Connect-style middleware for the Vite dev server. */
export function libraryMiddleware(root: string) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url ?? '';
    if (!url.startsWith(LIBRARY_PREFIX)) return next();
    // Read the index on every request, so a family validated later is served
    // without a restart. A missing index serves nothing but the (missing) index.
    let indexText = '';
    try {
      indexText = await readFile(join(root, INDEX_FILE), 'utf8');
    } catch {
      // fall through: only INDEX_FILE is allowed, and reading it fails below
    }
    const file = resolveLibraryFile(root, url, allowedFromIndex(indexText));
    if (!file || req.method !== 'GET') {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    try {
      const body = await readFile(file);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  };
}
