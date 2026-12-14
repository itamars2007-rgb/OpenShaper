/** Test helper: reads Personal-Shaper data files from disk (Node only). */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const DOCS_DIR = resolve(
  import.meta.dirname,
  process.env.PS_DOCS_DIR ?? '../../../../../Personal-Shaper',
);

export const docsAvailable = existsSync(resolve(DOCS_DIR, 'Board-Library/05-Groveler'));

export const readDoc = (rel: string) => readFileSync(resolve(DOCS_DIR, rel), 'utf8');
export const readJson = <T>(rel: string) => JSON.parse(readDoc(rel)) as T;
