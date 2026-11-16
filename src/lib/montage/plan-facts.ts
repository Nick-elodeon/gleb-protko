import type { MontagePlan } from './plan-schema';

/** Numbers as written in speech or copy, with ',' and '.' treated alike so "4,59" matches "4.59". */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/gu) ?? []).map(n => n.replace(',', '.'));
}

/**
 * A planner may reword a headline but must not invent facts: every number it puts on screen has to come
 * from the speech or from the user's own description. Returns the offending numbers (empty = fine).
 */
export function unsupportedNumbers(plan: MontagePlan, sourceText: string): string[] {
  const allowed = new Set(numbersIn(sourceText));
  const bad = new Set<string>();
  for (const o of plan.overlays) for (const field of [o.text, o.tag, o.sub, o.chip]) {
    for (const n of numbersIn(field ?? '')) if (!allowed.has(n)) bad.add(n);
  }
  return [...bad];
}

/** price and stat plaques exist to show a number; a headline without one is the wrong template. */
export function numberlessPlaques(plan: MontagePlan): string[] {
  return plan.overlays.filter(o => (o.kind === 'price' || o.kind === 'stat') && !/\d/u.test(o.text)).map(o => `${o.kind} "${o.text.replace(/\n/gu, ' ')}"`);
}
