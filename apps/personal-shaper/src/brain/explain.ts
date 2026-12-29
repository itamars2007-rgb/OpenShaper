/**
 * "The shaper says" (Projects/16, S4-3): what each parameter does in the water,
 * in general and in one family. The texts, their evidence and their sources
 * live in the Personal-Shaper folder; only files the user approved are used.
 */
import type { NumberId, NumberRange, Shape } from './shape';

export interface Sentence {
  he: string;
  en: string;
  /** null: we have no source, and the text says so. */
  evidence: string | null;
  source: { doc: string; section: string; quote: string } | null;
}

interface ChoiceTexts {
  about: Sentence[];
  options: Record<string, Sentence[]>;
}

export interface GeneralTexts {
  schema: 'personal-shaper.explanations';
  status: string;
  docs: Record<string, string>;
  parameters: Record<NumberId, { more: Sentence[]; less: Sentence[] }>;
  choices: { rails: ChoiceTexts; fins: ChoiceTexts };
}

export interface FamilyTexts {
  schema: 'personal-shaper.family-explanations';
  status: string;
  parameters: Record<NumberId, Sentence[]>;
  choices: { rails: Sentence[]; fins: Sentence[] };
  fixed: { tail: Sentence[]; bottom: Sentence[] };
}

export interface Explanations {
  general: GeneralTexts;
  family: FamilyTexts;
}

/** Both files parsed, or null unless both are approved. */
export function buildExplanations(general: string, family: string): Explanations | null {
  const g = JSON.parse(general) as GeneralTexts;
  const f = JSON.parse(family) as FamilyTexts;
  return g.status === 'approved' && f.status === 'approved' ? { general: g, family: f } : null;
}

/** Where a value is against the family's usual band. */
export function positionOf(r: NumberRange, value: number): 'low' | 'in' | 'high' {
  if (value < r.soft[0] - 1e-9) return 'low';
  if (value > r.soft[1] + 1e-9) return 'high';
  return 'in';
}

/** Which way the rider moved a value from the fitted board, beyond half a step. */
export function directionOf(r: NumberRange, value: number, fitted: number): 'more' | 'less' | null {
  if (value - fitted > r.step / 2) return 'more';
  if (fitted - value > r.step / 2) return 'less';
  return null;
}

/** The notes for the rails picked now: the layout rule, each picked rail once, the family. */
export function railNotes(ex: Explanations, rails: Shape['rails']) {
  const picked = [...new Set([rails.nose, rails.center, rails.tail])].filter(
    (r) => r !== 'template',
  );
  return {
    about: ex.general.choices.rails.about,
    picked: picked.map((id) => ({ id, notes: ex.general.choices.rails.options[id] ?? [] })),
    family: ex.family.choices.rails,
  };
}
