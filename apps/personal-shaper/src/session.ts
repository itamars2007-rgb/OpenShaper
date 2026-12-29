/**
 * One rider's session: the fitted board, its tweaks and its checks. The screen
 * (questions, sliders) and the shaper agent both act through this object, so
 * they always see the same board. Every action uses the engine as-is and the
 * family rules; anything outside the hard limits is refused, never rounded.
 */
import type { BezierBoard } from '@openshaper/kernel';
import type { createBoardStore } from '@openshaper/store';
import { validateBoard } from '@ps-web/board-validate';
import { applyFit } from './brain/apply';
import { chooseFamily, type Choice } from './brain/choose';
import type { FitStep } from './brain/fit';
import { rangeMark, type RangeMark } from './brain/range-mark';
import { checkFamilyRules, type RulesReport } from './brain/rules-check';
import { runFit, type FitOutcome } from './brain/run';
import { applyShape, shapeOf, shapeRanges, type NumberRange, type Shape } from './brain/shape';
import { TweakRefused, type Tweaks } from './brain/tweak';
import type { RiderAnswers } from './brain/types';
import type { Family } from './library';

type Store = ReturnType<typeof createBoardStore>;
export type Fitted = Extract<FitOutcome, { status: 'fitted' }>;

export interface SessionState {
  answers: RiderAnswers;
  /** The family the board comes from, and why (S4-1). */
  familyId: string;
  choice: Choice | null;
  outcome: FitOutcome | null;
  /** The fitted board before any shape change: changes always start again from it. */
  base: { board: BezierBoard; outcome: Fitted; tweaks: Shape } | null;
  /** The shape controls' values (the board follows once they are applied). */
  tweaks: Shape | null;
  tweakError: boolean;
}

export type DimensionsResult =
  | { status: 'ok'; outcome: Fitted }
  | { status: 'refused'; rules: RulesReport };

export interface DimensionsTarget {
  lengthCm: number;
  widthCm: number;
  volumeL: number;
}

const START: RiderAnswers = { weightKg: 75, level: 'advanced', waves: 'small', paddle: 'average' };

const same = (a: Shape, b: Shape) => JSON.stringify(a) === JSON.stringify(b);

export class Session {
  private rangesById = new Map<string, NumberRange[]>();
  private state: SessionState = {
    answers: START,
    familyId: '',
    choice: null,
    outcome: null,
    base: null,
    tweaks: null,
    tweakError: false,
  };
  private listeners = new Set<() => void>();

  constructor(
    readonly store: Store,
    readonly families: readonly Family[],
  ) {
    if (families.length === 0) throw new Error('a session needs at least one family');
    this.state.familyId = families[0]!.id;
    store.getState().load(families[0]!.template);
  }

  /** The family of the board shown now. */
  get family(): Family {
    return this.families.find((f) => f.id === this.state.familyId) ?? this.families[0]!;
  }

  /** The slider limits of the current family. */
  get ranges(): NumberRange[] {
    const f = this.family;
    let r = this.rangesById.get(f.id);
    if (!r) {
      r = shapeRanges(f.rules);
      this.rangesById.set(f.id, r);
    }
    return r;
  }

  /** Set when the board shown now left the family's usual ranges. */
  get mark(): RangeMark | null {
    const o = this.state.outcome;
    return o?.status === 'fitted' ? rangeMark(o.rules, this.family.templateNotes) : null;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  get = (): SessionState => this.state;
  private set(patch: Partial<SessionState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  /** Slider position only (the board follows when setRocker runs). */
  previewTweaks(tweaks: Shape) {
    this.set({ tweaks });
  }

  /**
   * Chooses the family for these answers, then fits it. When no family takes
   * the rider, the first one is fitted anyway so its own refusal is explained.
   */
  fit(answers: RiderAnswers): FitOutcome {
    const choice = chooseFamily(
      this.families.map((f) => ({ id: f.id, fitRule: f.fitRule, prefer: f.prefer })),
      answers,
    );
    const family = this.families.find((f) => f.id === choice.chosen) ?? this.families[0]!;
    this.set({ familyId: family.id, choice });
    const outcome = runFit(this.store, family, answers);
    if (outcome.status === 'fitted') {
      const tweaks = shapeOf(outcome.facts);
      const board = this.store.getState().board!;
      this.accepted = tweaks;
      this.set({ answers, outcome, base: { board, outcome, tweaks }, tweaks, tweakError: false });
    } else {
      this.accepted = null;
      this.set({ answers, outcome, base: null, tweaks: null, tweakError: false });
    }
    return outcome;
  }

  /** Back to the questions, with the template shown again. */
  reset() {
    this.store.getState().load(this.family.template);
    this.accepted = null;
    this.set({ outcome: null, base: null, tweaks: null, tweakError: false, choice: null });
  }

  /** The shape the board has now (the last change that was accepted). */
  private accepted: Shape | null = null;

  private rocker(tweaks: Shape): Fitted {
    const base = this.state.base!;
    const r = applyShape(this.store, base.board, tweaks, this.ranges, this.family.rules, {
      tail: this.family.tail,
    });
    return { ...base.outcome, ...r };
  }

  /** Puts the board back to the base plus the last accepted shape. */
  private restore() {
    const base = this.state.base!;
    this.store.getState().load(base.board);
    let outcome: Fitted = base.outcome;
    let tweaks = base.tweaks;
    if (this.accepted && !same(this.accepted, base.tweaks)) {
      try {
        outcome = this.rocker(this.accepted);
        tweaks = this.accepted;
      } catch {
        this.store.getState().load(base.board);
      }
    }
    this.accepted = tweaks;
    this.set({ outcome, tweaks });
  }

  /** Nose and tail rocker only (the agent's tool); the other values stay. */
  setRocker(rocker: Tweaks): Fitted {
    if (!this.state.base) throw new TweakRefused('no fitted board yet');
    const now = this.accepted ?? this.state.base.tweaks;
    return this.setShape({ ...now, ...rocker });
  }

  /**
   * Every shape value at once. Throws TweakRefused outside the hard limits and
   * ShapeRejected when the engine or the geometry check refuses; either way the
   * board goes back to the last accepted shape.
   */
  setShape(tweaks: Shape): Fitted {
    if (!this.state.base) throw new TweakRefused('no fitted board yet');
    try {
      const outcome = this.rocker(tweaks);
      this.accepted = tweaks;
      this.set({ outcome, tweaks, tweakError: false });
      return outcome;
    } catch (e) {
      this.restore();
      this.set({ tweakError: true });
      throw e;
    }
  }

  /**
   * New length, width and volume from the template (what the rider asked for in
   * the chat). The family rules decide: a FAIL is refused and the board stays as
   * it was. Shape changes already made are applied again on the new board.
   */
  setDimensions(target: DimensionsTarget): DimensionsResult {
    const base = this.state.base;
    if (!base) throw new TweakRefused('no fitted board yet');
    const keep = this.accepted && !same(this.accepted, base.tweaks) ? this.accepted : null;
    const { facts } = applyFit(this.store, this.family.template, target, {
      tail: this.family.tail,
    });
    const rules = checkFamilyRules(this.family.rules, facts);
    if (rules.overall === 'FAIL') {
      this.restore();
      return { status: 'refused', rules };
    }
    const report = validateBoard(this.store.getState().board!, [], {
      targets: {
        lengthCm: target.lengthCm,
        maxWidthCm: target.widthCm,
        volumeL: target.volumeL,
        volumeToleranceL: 0.01,
      },
    });
    const step: FitStep = {
      kind: 'request',
      value: `${target.lengthCm.toFixed(1)}|${target.widthCm.toFixed(1)}|${target.volumeL.toFixed(1)}`,
      volumeFactor: 1,
      evidence: 'request',
      why: 'asked by the rider in the chat; checked against the family rules',
    };
    const outcome: Fitted = {
      status: 'fitted',
      plan: {
        ...base.outcome.plan,
        ...target,
        steps: [...base.outcome.plan.steps.filter((s) => s.kind !== 'request'), step],
      },
      facts,
      rules,
      geometry: {
        status: report.geometryStatus,
        fail: report.summary.fail,
        warning: report.summary.warning,
      },
    };
    const tweaks = shapeOf(facts);
    const board = this.store.getState().board!;
    this.set({ outcome, base: { board, outcome, tweaks }, tweaks, tweakError: false });
    this.accepted = tweaks;
    if (keep) {
      const kept: Shape = {
        ...keep,
        lengthCm: tweaks.lengthCm,
        widthCm: tweaks.widthCm,
        volumeL: tweaks.volumeL,
      };
      try {
        this.set({ outcome: this.rocker(kept), tweaks: kept });
        this.accepted = kept;
      } catch {
        this.store.getState().load(board);
      }
    }
    return { status: 'ok', outcome: this.state.outcome as Fitted };
  }
}
