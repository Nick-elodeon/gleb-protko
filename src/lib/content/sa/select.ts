import type { IdeaNetwork } from '../ie/taxonomy';

/**
 * IE2.5: choose the requested number of ideas out of the scored candidate pool (DECISIONS-IE-SCORES.md).
 * Order of the rules, strongest first:
 *  1. every selected brand keeps at least one idea (a plan without a brand is invalid);
 *  2. «Развитие лидера» ideas (IE3) always stay in;
 *  3. every requested network is covered by at least one idea that targets it;
 *  4. the rest is filled by weighted value, at most MAX_PER_HOOK ideas of one hook type (relaxed only if the pool cannot fill the plan).
 * Pure and deterministic: ties keep the pool order.
 */
export const MAX_PER_HOOK = 2;
export type SelectCandidate = { brand: string; hookType: string | null; networks: readonly IdeaNetwork[]; leader: boolean; value: number };

export function selectIdeas(pool: readonly SelectCandidate[], count: number, networks: readonly IdeaNetwork[], brands: readonly string[] = []): number[] {
  const want = Math.min(count, pool.length);
  const chosen: number[] = [];
  const byValue = pool.map((_, index) => index).sort((a, b) => pool[b].value - pool[a].value || a - b);
  const hookCount = new Map<string, number>();
  const add = (index: number) => {
    if (chosen.includes(index) || chosen.length >= want) return false;
    chosen.push(index);
    const hook = pool[index].hookType; if (hook) hookCount.set(hook, (hookCount.get(hook) ?? 0) + 1);
    return true;
  };
  for (const brand of brands) { const best = byValue.find(index => pool[index].brand === brand); if (best !== undefined) add(best); }
  for (const index of byValue) if (pool[index].leader) add(index);
  for (const network of networks) {
    if (chosen.some(index => pool[index].networks.includes(network))) continue;
    // Prefer a candidate that also respects the hook cap; fall back to the best one of that network.
    const options = byValue.filter(index => !chosen.includes(index) && pool[index].networks.includes(network));
    const best = options.find(index => !pool[index].hookType || (hookCount.get(pool[index].hookType!) ?? 0) < MAX_PER_HOOK) ?? options[0];
    if (best !== undefined) add(best);
  }
  for (let cap = MAX_PER_HOOK; chosen.length < want && cap <= MAX_PER_HOOK + pool.length; cap++) {
    for (const index of byValue) {
      if (chosen.length >= want) break;
      const hook = pool[index].hookType;
      if (!hook || (hookCount.get(hook) ?? 0) < cap) add(index);
    }
  }
  return chosen.sort((a, b) => a - b);
}
