import type { CutRange } from './time-map';

/** Mark a deterministic suggestion as a rule-derived cut after explicit user confirmation. */
export function reviewedRuleCut(cut: CutRange, reason: string): CutRange {
  return { ...cut, origin: 'rule', reason };
}
