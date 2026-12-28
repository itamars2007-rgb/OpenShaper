/**
 * The shaper agent's tools. Their schemas go to the Claude API (through the dev
 * server); the tools themselves run here in the browser, on the same session the
 * screen uses. There is no tool that draws curves: the agent can only fit the
 * verified template, set the rocker and the dimensions, and every change goes
 * through the family rules and the geometry check (Projects/15 §3).
 */
import { feetText, inchesText } from '../format';
import type { FitOutcome } from '../brain/run';
import { TweakRefused } from '../brain/tweak';
import type { RiderAnswers } from '../brain/types';
import type { Session } from '../session';
import { LEVELS, PADDLE, WAVES } from './schemas';

export { TOOL_SCHEMAS } from './schemas';

export interface ToolOutput {
  content: string;
  isError: boolean;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

function boardOf(o: Extract<FitOutcome, { status: 'fitted' | 'out-of-family' }>) {
  const f = o.facts;
  return {
    lengthCm: r1(f.lengthCm),
    length: feetText(f.lengthCm),
    widthCm: r1(f.maxWidthCm),
    width: inchesText(f.maxWidthCm),
    thicknessCm: r2(f.maxThicknessCm),
    thickness: inchesText(f.maxThicknessCm),
    volumeL: r1(f.volumeL),
    noseRockerCm: r2(f.noseRockerCm),
    tailRockerCm: r2(f.tailRockerCm),
    tail: f.tail,
  };
}

function rulesOf(o: Extract<FitOutcome, { status: 'fitted' | 'out-of-family' }>) {
  return {
    overall: o.rules.overall,
    results: o.rules.results.map((r) => ({
      id: r.id,
      metric: r.metric,
      value: typeof r.value === 'number' ? r2(r.value) : r.value,
      hard: r.hard,
      soft: r.soft,
      status: r.status,
      evidence: r.evidence,
      ...(r.status === 'PASS' ? {} : { note: r.warn }),
    })),
  };
}

/** What the agent sees of the session (also the result of each changing tool). */
export function describe(session: Session) {
  const s = session.get();
  const o = s.outcome;
  const base = {
    family: `${session.family.name} (verified template)`,
    answers: o ? s.answers : null,
    rockerLimits: session.ranges.map((r) => ({
      id: r.id,
      rule: r.ruleId,
      hard: r.hard,
      usual: r.soft,
      evidence: r.evidence,
    })),
  };
  if (!o) return { ...base, status: 'no-fit-yet' as const };
  if (o.status === 'refused')
    return { ...base, status: o.status, reason: o.plan.reason, why: o.plan.why };
  const decisions = o.plan.steps.map((st) => ({
    kind: st.kind,
    value: st.value,
    volumeFactor: st.volumeFactor,
    evidence: st.evidence,
    why: st.why,
  }));
  if (o.status === 'out-of-family')
    return { ...base, status: o.status, wouldBe: boardOf(o), decisions, rules: rulesOf(o) };
  return {
    ...base,
    status: o.status,
    board: boardOf(o),
    decisions,
    rules: rulesOf(o),
    geometry: o.geometry,
  };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const json = (v: unknown) => JSON.stringify(v);

/** Runs one tool call. Bad input or a refusal comes back as an error result, never a throw. */
export function executeTool(session: Session, name: string, input: unknown): ToolOutput {
  const a = (input ?? {}) as Record<string, unknown>;
  const fail = (message: string): ToolOutput => ({
    content: json({ error: message }),
    isError: true,
  });
  try {
    switch (name) {
      case 'get_board':
        return { content: json(describe(session)), isError: false };
      case 'fit_board': {
        if (
          !isNum(a.weightKg) ||
          !(LEVELS as readonly string[]).includes(a.level as string) ||
          !(WAVES as readonly string[]).includes(a.waves as string) ||
          !(PADDLE as readonly string[]).includes(a.paddle as string)
        )
          return fail('weightKg (number), level, waves and paddle are required');
        session.fit({
          weightKg: a.weightKg,
          level: a.level,
          waves: a.waves,
          paddle: a.paddle,
        } as RiderAnswers);
        return { content: json(describe(session)), isError: false };
      }
      case 'set_dimensions': {
        if (!isNum(a.lengthCm) || !isNum(a.widthCm) || !isNum(a.volumeL))
          return fail('lengthCm, widthCm and volumeL (numbers) are required');
        if (session.get().outcome?.status !== 'fitted') return fail('there is no fitted board yet');
        const r = session.setDimensions({
          lengthCm: a.lengthCm,
          widthCm: a.widthCm,
          volumeL: a.volumeL,
        });
        if (r.status === 'refused')
          return {
            content: json({
              refused: 'outside the family hard limits; the board is unchanged',
              failed: r.rules.results
                .filter((x) => x.status === 'FAIL')
                .map((x) => ({
                  id: x.id,
                  metric: x.metric,
                  value: x.value,
                  hard: x.hard,
                  note: x.warn,
                })),
            }),
            isError: true,
          };
        return { content: json(describe(session)), isError: false };
      }
      case 'set_rocker': {
        if (!isNum(a.noseRockerCm) || !isNum(a.tailRockerCm))
          return fail('noseRockerCm and tailRockerCm (numbers) are required');
        if (session.get().outcome?.status !== 'fitted') return fail('there is no fitted board yet');
        session.setRocker({ noseRockerCm: a.noseRockerCm, tailRockerCm: a.tailRockerCm });
        return { content: json(describe(session)), isError: false };
      }
      default:
        return fail(`unknown tool ${name}`);
    }
  } catch (e) {
    if (e instanceof TweakRefused)
      return fail(
        `refused: ${e.message}; the board is unchanged. Limits: ${json(session.ranges.map((r) => ({ id: r.id, hard: r.hard })))}`,
      );
    return fail(`the engine did not accept the change: ${String(e)}; the board is unchanged`);
  }
}
