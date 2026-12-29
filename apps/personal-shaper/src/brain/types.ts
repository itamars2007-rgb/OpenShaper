/** Shapes of the Personal-Shaper data files (fit rule and family rules). */

export type Level = 'beginner' | 'intermediate' | 'advanced' | 'expert';
export type Waves = 'small' | 'medium' | 'big';
export type Paddle = 'weak' | 'average' | 'strong';

export interface RiderAnswers {
  weightKg: number;
  level: Level;
  waves: Waves;
  paddle: Paddle;
}

export interface Factor {
  volume: number;
  evidence: string;
  why: string;
}

export interface FitRule {
  schema: 'personal-shaper.fit-rule';
  family: string;
  version: string;
  anchors: { kg: number; lengthCm: number; widthCm: number; volumeL: number }[];
  anchorsSource: string;
  anchorsEvidence: string;
  weightRangeKg: [number, number];
  factors: {
    level: Partial<Record<Level, Factor>>;
    paddle: Partial<Record<Paddle, Factor>>;
    waves: Partial<Record<Waves, Factor>>;
  };
  refuse: {
    level?: Partial<Record<Level, string>>;
    waves?: Partial<Record<Waves, string>>;
  };
}

export interface RangeRule {
  id: string;
  metric: string;
  hard: [number, number];
  soft?: [number, number];
  evidence: string;
  source?: string;
  warn?: string;
}

export interface ChoiceRule {
  id: string;
  item: string;
  allowed?: string[];
  preferred?: string[];
  hard?: [number, number];
  soft?: [number, number];
  evidence: string;
  warn?: string;
}

export interface FamilyRules {
  schema: 'personal-shaper.family-rules';
  family: string;
  version: string;
  rules: RangeRule[];
  choices?: ChoiceRule[];
}

/** One entry of Board-Library/families.json. Planned families have no files. */
export interface FamilyEntry {
  id: string;
  name: string;
  status: 'validated' | 'planned' | string;
  board?: string;
  spec?: string;
  rules?: string;
  fit?: string;
  /** The family's "shaper says" texts (S4-3); optional. */
  explain?: string;
  /** Answers this family is best for; used only to rank candidates. */
  prefer?: { level?: Level[]; waves?: Waves[]; paddle?: Paddle[] };
}

export interface FamilyIndex {
  schema: 'personal-shaper.family-index';
  version: string;
  /** What each parameter does, for every family (S4-3); optional. */
  explanations?: string;
  families: FamilyEntry[];
}
