/**
 * Marks a board that left the family's usual ranges (Projects/16, S4-3; D-19:
 * outside the limits the shaper warns, it does not block). A warning the
 * verified template itself carries is a note, not a mark: otherwise every board
 * would be marked and the mark would mean nothing. Anything past a hard limit
 * is always marked.
 */
import type { RulesReport } from './rules-check';

export interface RangeMark {
  level: 'unusual' | 'outside';
  /** The rules behind the level (past a limit: only those), in the rules file's order. */
  ids: string[];
}

/** Ids of the range rules that warn on the template as it is. */
export function templateNotes(report: RulesReport): string[] {
  return report.results.filter((r) => r.hard && r.status === 'WARNING').map((r) => r.id);
}

export function rangeMark(report: RulesReport, known: readonly string[]): RangeMark | null {
  const ranges = report.results.filter((r) => r.hard);
  const failed = ranges.filter((r) => r.status === 'FAIL').map((r) => r.id);
  if (failed.length > 0) return { level: 'outside', ids: failed };
  const unusual = ranges
    .filter((r) => r.status === 'WARNING' && !known.includes(r.id))
    .map((r) => r.id);
  return unusual.length > 0 ? { level: 'unusual', ids: unusual } : null;
}
