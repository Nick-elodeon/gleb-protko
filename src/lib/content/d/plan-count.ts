/** SA «Идей» (3..16): N is the TOTAL for the plan, split over the selected businesses by their free slots, spread over the whole period. Pure. */

/** `n` evenly spaced items of an already sorted list (all of them when n >= length): the plan covers the whole period, not its first days. */
export function spreadPick<T>(sorted: readonly T[], n: number): T[] {
  const len = sorted.length;
  if (n <= 0) return [];
  if (n >= len) return [...sorted];
  return Array.from({ length: n }, (_, i) => sorted[Math.min(len - 1, Math.floor(((i + 0.5) * len) / n))]!);
}

/** Splits `total` over businesses in proportion to their free slots (largest remainder); nobody gets more than they have, and the sum is min(total, all slots). */
export function splitCount(total: number, sizes: readonly number[]): number[] {
  const all = sizes.reduce((a, b) => a + b, 0);
  if (total >= all) return [...sizes];
  if (total <= 0 || !all) return sizes.map(() => 0);
  const exact = sizes.map((s) => (s * total) / all);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || sizes[b.i]! - sizes[a.i]!);
  for (const { i } of order) { if (left <= 0) break; if (out[i]! < sizes[i]!) { out[i]!++; left--; } }
  return out;
}

/** The free slots each business keeps for a plan of `total` ideas: split by free slots, then spread over the period (no total = all of them). */
export function capSlots<S extends { date: string; time: string }>(perBusiness: readonly (readonly S[])[], total?: number): S[][] {
  const sorted = perBusiness.map((l) => [...l].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)));
  if (!total) return sorted;
  const caps = splitCount(total, sorted.map((l) => l.length));
  return sorted.map((l, i) => spreadPick(l, caps[i]!));
}
