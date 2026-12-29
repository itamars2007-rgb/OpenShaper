/**
 * Loads the board families from the library: the index
 * (Board-Library/families.json), then each validated family's template, spec,
 * fit rule and family rules, through the dev server's /library route.
 */
import { readBoardJson } from '@openshaper/io';
import type { BezierBoard } from '@openshaper/kernel';
import { measure } from './brain/apply';
import { buildExplanations, type Explanations } from './brain/explain';
import { templateNotes } from './brain/range-mark';
import { checkFamilyRules } from './brain/rules-check';
import type { FamilyEntry, FamilyIndex, FamilyRules, FitRule } from './brain/types';

export const INDEX_URL = '/library/Board-Library/families.json';

export interface Family {
  id: string;
  name: string;
  template: BezierBoard;
  fitRule: FitRule;
  rules: FamilyRules;
  /** From the template's spec: the board file does not carry the tail type. */
  tail: string;
  prefer?: FamilyEntry['prefer'];
  /** Range rules the verified template itself warns on. */
  templateNotes: string[];
  /** "The shaper says"; null when the texts are missing or not approved. */
  explanations: Explanations | null;
}

/** The files of one family, as text. */
export interface FamilyTexts {
  board: string;
  spec: string;
  fit: string;
  rules: string;
  /** The general and the family explanations, when the index has both. */
  explain?: { general: string; family: string };
}

/** Index entries that may be offered: validated and with all four files. */
export function offeredEntries(index: FamilyIndex): (FamilyEntry & Required<FamilyFiles>)[] {
  return index.families.filter(
    (f): f is FamilyEntry & Required<FamilyFiles> =>
      f.status === 'validated' && !!(f.board && f.spec && f.fit && f.rules),
  );
}
type FamilyFiles = Pick<FamilyEntry, 'board' | 'spec' | 'fit' | 'rules'>;

/**
 * One family from its files, or null when its spec does not say "validated":
 * the spec is the source of truth, the index only points at it.
 */
export function buildFamily(entry: FamilyEntry, t: FamilyTexts): Family | null {
  const spec = JSON.parse(t.spec) as { meta?: { status?: string }; tail?: { type?: string } };
  if (spec.meta?.status !== 'validated') return null;
  const template = readBoardJson(t.board).board;
  const rules = JSON.parse(t.rules) as FamilyRules;
  const tail = spec.tail?.type ?? 'Squash';
  return {
    id: entry.id,
    name: entry.name,
    template,
    fitRule: JSON.parse(t.fit) as FitRule,
    rules,
    tail,
    prefer: entry.prefer,
    templateNotes: templateNotes(checkFamilyRules(rules, measure(template, { tail }))),
    explanations: t.explain ? buildExplanations(t.explain.general, t.explain.family) : null,
  };
}

async function get(url: string): Promise<string> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const lib = (rel: string) => '/library/' + rel;

/** The explanations are an extra: without them the sliders still work. */
async function getOptional(rel: string | undefined): Promise<string | null> {
  if (!rel) return null;
  try {
    return await get(lib(rel));
  } catch {
    return null;
  }
}

/** Every family that can be offered, in index order. Fails if there is none. */
export async function fetchFamilies(): Promise<Family[]> {
  const index = JSON.parse(await get(INDEX_URL)) as FamilyIndex;
  const general = await getOptional(index.explanations);
  const families = await Promise.all(
    offeredEntries(index).map(async (e) => {
      const [board, spec, fit, rules] = await Promise.all(
        [e.board, e.spec, e.fit, e.rules].map((p) => get(lib(p))),
      );
      const family = general && (await getOptional(e.explain));
      return buildFamily(e, {
        board: board!,
        spec: spec!,
        fit: fit!,
        rules: rules!,
        explain: general && family ? { general, family } : undefined,
      });
    }),
  );
  const offered = families.filter((f): f is Family => f !== null);
  if (offered.length === 0) throw new Error('no validated family in the library');
  return offered;
}
