/**
 * Which family to offer a rider (Projects/16, S4-1). Transparent and
 * deterministic: a family is a candidate when its own fit rule refuses none of
 * the answers; among candidates the most 'prefer' matches wins, and a tie goes
 * to the earlier family in the index. Every family considered gets a reason,
 * so the screen can say why one was chosen and why the others were not.
 */
import { planFit } from './fit';
import type { FitRule, Level, Paddle, RiderAnswers, Waves } from './types';

export interface Candidate {
  id: string;
  fitRule: FitRule;
  prefer?: { level?: Level[]; waves?: Waves[]; paddle?: Paddle[] };
}

export type Consideration =
  | { id: string; eligible: true; matches: ('level' | 'waves' | 'paddle')[] }
  | { id: string; eligible: false; reason: 'level' | 'waves' | 'weight' };

export interface Choice {
  chosen: string | null;
  considered: Consideration[];
}

export function chooseFamily(candidates: readonly Candidate[], answers: RiderAnswers): Choice {
  const considered: Consideration[] = candidates.map((c) => {
    const plan = planFit(c.fitRule, answers);
    if (plan.status === 'refused') return { id: c.id, eligible: false, reason: plan.reason };
    const p = c.prefer ?? {};
    const matches = (
      [
        ['level', p.level?.includes(answers.level)],
        ['waves', p.waves?.includes(answers.waves)],
        ['paddle', p.paddle?.includes(answers.paddle)],
      ] as const
    )
      .filter(([, hit]) => hit)
      .map(([k]) => k);
    return { id: c.id, eligible: true, matches };
  });
  let chosen: string | null = null;
  let best = -1;
  for (const c of considered) {
    if (c.eligible && c.matches.length > best) {
      best = c.matches.length;
      chosen = c.id;
    }
  }
  return { chosen, considered };
}
