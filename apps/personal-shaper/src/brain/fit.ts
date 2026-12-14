/**
 * From a rider's answers to target dimensions for one template (pure).
 * The numbers come from the family's fit rule file; nothing is invented here.
 */
import type { Factor, FitRule, RiderAnswers } from './types';

export interface FitStep {
  /** What this step decided, for the explanation shown to the rider. */
  kind: 'anchor' | 'level' | 'paddle' | 'waves' | 'request';
  value: string;
  volumeFactor: number;
  evidence: string;
  why: string;
}

export type FitPlan =
  | {
      status: 'ok';
      lengthCm: number;
      widthCm: number;
      volumeL: number;
      baseVolumeL: number;
      steps: FitStep[];
    }
  | { status: 'refused'; reason: 'level' | 'waves' | 'weight'; why: string };

/** Linear between anchors; beyond the ends, the slope of the nearest pair. */
export function interpolate(xs: readonly number[], ys: readonly number[], x: number): number {
  if (xs.length !== ys.length || xs.length < 2) throw new Error('need two anchors or more');
  let i = 0;
  while (i < xs.length - 2 && x > xs[i + 1]!) i++;
  const x0 = xs[i]!;
  const x1 = xs[i + 1]!;
  const y0 = ys[i]!;
  const y1 = ys[i + 1]!;
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

const round = (v: number, step: number) => Math.round(v / step) * step;

export function planFit(rule: FitRule, a: RiderAnswers): FitPlan {
  const refuseLevel = rule.refuse.level?.[a.level];
  if (refuseLevel) return { status: 'refused', reason: 'level', why: refuseLevel };
  const refuseWaves = rule.refuse.waves?.[a.waves];
  if (refuseWaves) return { status: 'refused', reason: 'waves', why: refuseWaves };
  const [minKg, maxKg] = rule.weightRangeKg;
  if (!Number.isFinite(a.weightKg) || a.weightKg < minKg || a.weightKg > maxKg) {
    return { status: 'refused', reason: 'weight', why: `weight outside ${minKg}-${maxKg} kg` };
  }

  const anchors = [...rule.anchors].sort((p, q) => p.kg - q.kg);
  const kg = anchors.map((p) => p.kg);
  const lengthCm = round(
    interpolate(
      kg,
      anchors.map((p) => p.lengthCm),
      a.weightKg,
    ),
    0.1,
  );
  const widthCm = round(
    interpolate(
      kg,
      anchors.map((p) => p.widthCm),
      a.weightKg,
    ),
    0.1,
  );
  const baseVolumeL = interpolate(
    kg,
    anchors.map((p) => p.volumeL),
    a.weightKg,
  );

  const steps: FitStep[] = [
    {
      kind: 'anchor',
      value: String(a.weightKg),
      volumeFactor: 1,
      evidence: rule.anchorsEvidence,
      why: rule.anchorsSource,
    },
  ];
  let volumeL = baseVolumeL;
  const pick = (kind: FitStep['kind'], value: string, f: Factor | undefined) => {
    if (!f) throw new Error(`fit rule has no ${kind} factor for ${value}`);
    volumeL *= f.volume;
    steps.push({ kind, value, volumeFactor: f.volume, evidence: f.evidence, why: f.why });
  };
  pick('level', a.level, rule.factors.level[a.level]);
  pick('paddle', a.paddle, rule.factors.paddle[a.paddle]);
  pick('waves', a.waves, rule.factors.waves[a.waves]);

  return {
    status: 'ok',
    lengthCm,
    widthCm,
    volumeL: round(volumeL, 0.1),
    baseVolumeL,
    steps,
  };
}
