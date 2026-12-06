import { round5 } from '@/lib/content/ie/scores';
import { MONTAGE_SCORE_KEYS, type MontageScoreSet, type MontageScoreKey } from './scores';

/**
 * MONTAGE-GENRES MG5 (§6.5 point 4): when the brand has real results of its own montages, two of the three scales stop being an AI estimate.
 *  - «Сила хука» and «Продающая сила» move from the rules score by what the brand's published montages of this genre actually earned:
 *      score = clamp(prior + 15 · tanh(ln(lift)))      lift = shrunk reactions-per-follower against the brand's own Reels (IdeaOutcome.liftShrunk)
 *    with no cap at 70 and the note «по вашим N роликам». It needs n_eff >= 3 montages with a final measurement; without them nothing changes.
 *  - «Темп и удержание» never unlocks here: watch time and average view duration exist only after Instagram insights (`instagram_manage_insights`).
 *    Likes are not retention, so this scale stays an estimate (dashed, at most 70) however many results the brand has.
 * Pure functions. The numbers come from the server (`readMontageBrandData`), never from the browser's own claim: the server checks them again when the export is recorded.
 */
export const DATA_MIN_N = 3;
export type LiftGroup = { n: number; lift: number };
export type MontageBrandData = { all: LiftGroup | null; genres: Record<string, LiftGroup> };
export const DATA_SCALES: readonly MontageScoreKey[] = ['hook', 'sell'];

const clamp100 = (value: number) => Math.min(100, Math.max(0, value));
/** Geometric mean of the lifts (a lift of 2 and of 0.5 cancel out), grouped per genre and for the whole brand. Groups with fewer than DATA_MIN_N results are kept out. */
export function summarizeLifts(rows: ReadonlyArray<{ genre: string; lift: number }>): MontageBrandData {
  const usable = rows.filter(row => Number.isFinite(row.lift) && row.lift > 0);
  const group = (items: typeof usable): LiftGroup | null => items.length >= DATA_MIN_N ? { n: items.length, lift: Math.exp(items.reduce((sum, row) => sum + Math.log(Math.max(row.lift, 0.05)), 0) / items.length) } : null;
  const genres: Record<string, LiftGroup> = {};
  for (const name of new Set(usable.map(row => row.genre))) { const made = group(usable.filter(row => row.genre === name)); if (made) genres[name] = made; }
  return { all: group(usable), genres };
}
/** The step the data adds to the prior, in points: at most ±15. */
export const dataShift = (lift: number) => 15 * Math.tanh(Math.log(Math.max(lift, 0.05)));
/** The group that backs a plan of this genre: the brand's results in the same genre first, else its montages of all genres (said so on the bar). */
export function dataGroupFor(data: MontageBrandData | null | undefined, genre: string | undefined): { group: LiftGroup; scope: 'genre' | 'brand' } | null {
  if (!data) return null;
  const own = genre ? data.genres[genre] : undefined;
  if (own && own.n >= DATA_MIN_N) return { group: own, scope: 'genre' };
  return data.all && data.all.n >= DATA_MIN_N ? { group: data.all, scope: 'brand' } : null;
}

export function applyOutcomeData(set: MontageScoreSet, data: MontageBrandData | null | undefined): MontageScoreSet {
  const backing = dataGroupFor(data, set.genre);
  if (!backing) return set;
  const scores = { ...set.scores };
  let any = false;
  for (const key of DATA_SCALES) {
    const entry = scores[key];
    if (entry.value === null || entry.prior === undefined) continue;
    let value = round5(clamp100(entry.prior + dataShift(backing.group.lift)));
    if (key === 'sell' && set.warnings.length) value = Math.min(value, 30); // an invented number on a plaque still caps the selling scale
    scores[key] = { ...entry, value, estimate: false, source: 'data', data: { n: backing.group.n, scope: backing.scope } };
    any = true;
  }
  return any ? { ...set, scores, hasData: true } : set;
}
/** Which scales the shown set claims to be data based (what the editor reports at export; the server re-checks). */
export const dataScalesOf = (set: MontageScoreSet) => ({ hook: set.scores.hook.source === 'data', sell: set.scores.sell.source === 'data' });
export const anyEstimateLeft = (set: MontageScoreSet) => MONTAGE_SCORE_KEYS.some(key => set.scores[key].value !== null && set.scores[key].estimate);
