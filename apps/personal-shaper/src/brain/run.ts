/** One fit, end to end: plan, apply to the template, family rules, geometry check. */
import type { createBoardStore } from '@openshaper/store';
import { validateBoard } from '@ps-web/board-validate';
import type { Family } from '../library';
import { applyFit } from './apply';
import { planFit, type FitPlan } from './fit';
import { checkFamilyRules, type BoardFacts, type RulesReport } from './rules-check';
import type { RiderAnswers } from './types';

export type FitOutcome =
  | { status: 'refused'; plan: Extract<FitPlan, { status: 'refused' }> }
  | {
      status: 'out-of-family';
      plan: Extract<FitPlan, { status: 'ok' }>;
      facts: BoardFacts;
      rules: RulesReport;
    }
  | {
      status: 'fitted';
      plan: Extract<FitPlan, { status: 'ok' }>;
      facts: BoardFacts;
      rules: RulesReport;
      geometry: { status: 'PASS' | 'WARNING' | 'FAIL'; fail: number; warning: number };
    };

export function runFit(
  store: ReturnType<typeof createBoardStore>,
  family: Family,
  answers: RiderAnswers,
): FitOutcome {
  const plan = planFit(family.fitRule, answers);
  if (plan.status === 'refused') {
    store.getState().load(family.template);
    return { status: 'refused', plan };
  }
  const { facts } = applyFit(store, family.template, plan, { tail: family.tail });
  const rules = checkFamilyRules(family.rules, facts);
  if (rules.overall === 'FAIL') {
    // Refused, not rounded: show the template again, and say which limits were crossed.
    store.getState().load(family.template);
    return { status: 'out-of-family', plan, facts, rules };
  }
  const report = validateBoard(store.getState().board!, [], {
    targets: {
      lengthCm: plan.lengthCm,
      maxWidthCm: plan.widthCm,
      volumeL: plan.volumeL,
      volumeToleranceL: 0.01,
    },
  });
  return {
    status: 'fitted',
    plan,
    facts,
    rules,
    geometry: {
      status: report.geometryStatus,
      fail: report.summary.fail,
      warning: report.summary.warning,
    },
  };
}
