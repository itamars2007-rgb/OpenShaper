/** Test helper: reads Personal-Shaper data files from disk (Node only). */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildFamily, offeredEntries, type Family } from '../library';
import type { FamilyIndex } from './types';

export const DOCS_DIR = resolve(
  import.meta.dirname,
  process.env.PS_DOCS_DIR ?? '../../../../../Personal-Shaper',
);

export const docsAvailable = existsSync(resolve(DOCS_DIR, 'Board-Library/05-Groveler'));

export const readDoc = (rel: string) => readFileSync(resolve(DOCS_DIR, rel), 'utf8');
export const readJson = <T>(rel: string) => JSON.parse(readDoc(rel)) as T;

/** The validated families, read the way the app reads them (index, then files). */
export function familiesFromDocs(): Family[] {
  const index = readJson<FamilyIndex>('Board-Library/families.json');
  return offeredEntries(index)
    .map((e) =>
      buildFamily(e, {
        board: readDoc(e.board),
        spec: readDoc(e.spec),
        fit: readDoc(e.fit),
        rules: readDoc(e.rules),
        explain:
          index.explanations && e.explain
            ? { general: readDoc(index.explanations), family: readDoc(e.explain) }
            : undefined,
      }),
    )
    .filter((f): f is Family => f !== null);
}

export const grovelerFromDocs = (): Family => {
  const g = familiesFromDocs().find((f) => f.id === 'groveler');
  if (!g) throw new Error('Groveler is not in the library index');
  return g;
};
