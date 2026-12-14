/** Loads the template, its fit rule and its family rules from the dev server's /library route. */
import { readBoardJson } from '@openshaper/io';
import type { BezierBoard } from '@openshaper/kernel';
import type { FamilyRules, FitRule } from './brain/types';

const BASE = '/library/Board-Library/05-Groveler/';
export const GROVELER_BOARD = BASE + 'groveler-ref_v1.0.built.board';

async function get(url: string): Promise<string> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

export async function fetchTemplate(url: string): Promise<BezierBoard> {
  return readBoardJson(await get(url)).board;
}

export interface Family {
  template: BezierBoard;
  fitRule: FitRule;
  rules: FamilyRules;
  /** From the template's spec: the board file does not carry the tail type. */
  tail: string;
}

export async function fetchGroveler(): Promise<Family> {
  const [template, fit, rules, spec] = await Promise.all([
    fetchTemplate(GROVELER_BOARD),
    get(BASE + 'groveler.fit.json'),
    get(BASE + 'groveler.rules.json'),
    get(BASE + 'groveler-ref_v1.0.spec.json'),
  ]);
  const tail = (JSON.parse(spec) as { tail?: { type?: string } }).tail?.type ?? 'Squash';
  return {
    template,
    fitRule: JSON.parse(fit) as FitRule,
    rules: JSON.parse(rules) as FamilyRules,
    tail,
  };
}
