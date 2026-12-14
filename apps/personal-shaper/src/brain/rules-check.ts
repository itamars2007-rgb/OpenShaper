/**
 * Family rules check: TypeScript port of Validation/tools/check-family-rules.mjs
 * (Personal-Shaper). PASS inside soft, WARNING inside hard, FAIL outside hard.
 */
import type { FamilyRules } from './types';

export interface BoardFacts {
  lengthCm: number;
  maxWidthCm: number;
  maxThicknessCm: number;
  volumeL: number;
  volumeCoefficient: number;
  widePointXCm: number;
  n12WidthCm: number;
  t12WidthCm: number;
  noseRockerCm: number;
  tailRockerCm: number;
  apexXCm: number;
  tail?: string;
  finSetup?: string;
}

export type RuleStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_RUN';

export interface RuleResult {
  id: string;
  metric: string;
  value: number | string | null;
  hard?: [number, number];
  soft?: [number, number];
  status: RuleStatus;
  evidence: string;
  warn?: string;
}

export interface RulesReport {
  family: string;
  overall: 'PASS' | 'WARNING' | 'FAIL';
  results: RuleResult[];
}

const inRange = (v: number, r: [number, number]) => v >= r[0] - 1e-9 && v <= r[1] + 1e-9;

export function derivedMetrics(f: BoardFacts): Record<string, number | string | undefined> {
  return {
    ...f,
    widePointOffsetCm: f.widePointXCm - f.lengthCm / 2,
    n12Ratio: f.n12WidthCm / f.maxWidthCm,
    t12Ratio: f.t12WidthCm / f.maxWidthCm,
    apexPosRatio: f.apexXCm / f.lengthCm,
  };
}

export function checkFamilyRules(rules: FamilyRules, facts: BoardFacts): RulesReport {
  const d = derivedMetrics(facts);
  const results: RuleResult[] = [];
  for (const r of rules.rules) {
    const v = d[r.metric];
    let status: RuleStatus = 'NOT_RUN';
    if (typeof v === 'number' && Number.isFinite(v)) {
      status = !inRange(v, r.hard) ? 'FAIL' : r.soft && !inRange(v, r.soft) ? 'WARNING' : 'PASS';
    }
    results.push({
      id: r.id,
      metric: r.metric,
      value: typeof v === 'number' ? v : null,
      hard: r.hard,
      soft: r.soft,
      status,
      evidence: r.evidence,
      warn: status === 'WARNING' || status === 'FAIL' ? r.warn : undefined,
    });
  }
  for (const c of rules.choices ?? []) {
    if (c.item !== 'tail' && c.item !== 'finSetup') continue;
    const v = facts[c.item];
    const low = (s: string) => s.toLowerCase();
    let status: RuleStatus = 'NOT_RUN';
    if (v && c.allowed) {
      const allowed = c.allowed.map(low);
      const preferred = (c.preferred ?? c.allowed).map(low);
      status = !allowed.includes(low(v)) ? 'FAIL' : preferred.includes(low(v)) ? 'PASS' : 'WARNING';
    }
    results.push({
      id: c.id,
      metric: c.item,
      value: v ?? null,
      status,
      evidence: c.evidence,
      warn: status === 'WARNING' || status === 'FAIL' ? c.warn : undefined,
    });
  }
  const overall = results.some((r) => r.status === 'FAIL')
    ? 'FAIL'
    : results.some((r) => r.status === 'WARNING')
      ? 'WARNING'
      : 'PASS';
  return { family: rules.family, overall, results };
}
