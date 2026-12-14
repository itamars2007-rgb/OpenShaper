/**
 * Serves board templates and family rules from the Personal-Shaper documents
 * folder, which is kept outside this repository on purpose: the verified
 * templates and their rules are not published with the open-source code.
 *
 * Only files listed in ALLOWED_FILES are ever served. Everything else (rider
 * profiles, notes, other folders) is refused, whatever the request path says.
 */
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** URL prefix the app fetches library files from. */
export const LIBRARY_PREFIX = '/library/';

/** The only files the prototype may read, relative to the documents folder. */
export const ALLOWED_FILES: readonly string[] = [
  'Board-Library/05-Groveler/groveler-ref_v1.0.built.board',
  'Board-Library/05-Groveler/groveler-ref_v1.0.spec.json',
  'Board-Library/05-Groveler/groveler.rules.json',
  'Board-Library/05-Groveler/groveler.fit.json',
];

/**
 * Maps a request URL to an allowed file under `root`, or returns null.
 * Pure (no file access), so it can be tested on its own.
 */
export function resolveLibraryFile(root: string, url: string): string | null {
  if (!url.startsWith(LIBRARY_PREFIX)) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(url.slice(LIBRARY_PREFIX.length).split('?')[0] ?? '');
  } catch {
    return null;
  }
  if (rel.includes('\\') || rel.includes('..') || isAbsolute(rel)) return null;
  if (!ALLOWED_FILES.includes(rel)) return null;
  const full = normalize(join(root, rel));
  const base = normalize(root.endsWith(sep) ? root : root + sep);
  return full.startsWith(base) ? full : null;
}

/** Connect-style middleware for the Vite dev server. */
export function libraryMiddleware(root: string) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url ?? '';
    if (!url.startsWith(LIBRARY_PREFIX)) return next();
    const file = resolveLibraryFile(root, url);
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
