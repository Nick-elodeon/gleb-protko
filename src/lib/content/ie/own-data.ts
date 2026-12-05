import type { RawScore, ScorePart } from './scores';
import { effectiveSample } from './scores';

/**
 * IE2: the brand's own published posts as the data side of a score (docs/design/IDEA-ENGINE.md §D.2).
 * Pure functions. The formula is the spec's: X = (n_eff · X_data + K · X_prior) / (n_eff + K), K = 8, and a score with n_eff = 0
 * has no data at all (the caller keeps it capped at 70 and dashed). Counters we cannot read are null and are never counted as 0.
 */
export const SHRINK_K = 8;
/** Smallest number of the brand's posts with readable counters before a «normal» level exists at all. */
export const MIN_BASELINE_POSTS = 5;
/** The same pull toward «no difference» that the leader selection uses (spec §E.3). */
const LIFT_PRIOR_WEIGHT = 5;

export type OwnPost = { format: string; likes: number | null; comments: number | null };
export type GroupStat = { n: number; median: number | null; commentShareMedian: number | null };
export type OwnPostStats = { total: number; usable: number; baseline: number | null; commentShareBaseline: number | null; byFormat: Record<string, GroupStat> };

const clamp = (value: number, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** likes + 3 × comments. Needs both counters (a hidden like count is «unknown», not zero). */
export function engagementOf(post: { likes: number | null; comments: number | null }): number | null {
  const likes = count(post.likes), comments = count(post.comments);
  return likes === null || comments === null ? null : likes + 3 * comments;
}
/** Comments among all reactions, 0..1: a proxy for «people ask», which is closer to buying intent than a like is. */
export function commentShareOf(post: { likes: number | null; comments: number | null }): number | null {
  const likes = count(post.likes), comments = count(post.comments);
  return likes === null || comments === null || likes + comments === 0 ? null : comments / (likes + comments);
}
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function ownPostStats(posts: readonly OwnPost[]): OwnPostStats {
  const usablePosts = posts.filter(post => engagementOf(post) !== null);
  const group = (items: readonly OwnPost[]): GroupStat => ({
    n: items.filter(post => engagementOf(post) !== null).length,
    median: median(items.map(engagementOf).filter((value): value is number => value !== null)),
    commentShareMedian: median(items.map(commentShareOf).filter((value): value is number => value !== null)),
  });
  const byFormat: Record<string, GroupStat> = {};
  for (const format of new Set(posts.map(post => post.format))) byFormat[format] = group(posts.filter(post => post.format === format));
  const all = group(posts);
  return { total: posts.length, usable: usablePosts.length, baseline: usablePosts.length >= MIN_BASELINE_POSTS ? all.median : null, commentShareBaseline: usablePosts.length >= MIN_BASELINE_POSTS ? all.commentShareMedian : null, byFormat };
}

/** lift pulled toward 1 when the group is small: (n · lift + 5) / (n + 5). */
export const shrinkLift = (lift: number, n: number) => (n * lift + LIFT_PRIOR_WEIGHT) / (n + LIFT_PRIOR_WEIGHT);
/** lift (×) → 0..100, 50 = like the brand's usual post. */
export const liftToScore = (liftShrunk: number) => clamp(50 + 25 * Math.log(Math.max(liftShrunk, 0.05)));

export type OwnData = { nOwn: number; viral: number | null; sell: number | null; lift: number | null; format: string };

/** What the brand's own posts of the same format say about an idea that will run in `format` (null = we have no posts to read). */
export function ownDataFor(stats: OwnPostStats | null | undefined, format: string | null | undefined): OwnData | null {
  if (!stats || !format || stats.baseline === null || stats.baseline <= 0) return null;
  const group = stats.byFormat[format];
  if (!group || group.n < 1 || group.median === null) return null;
  const lift = group.median / stats.baseline;
  const viral = liftToScore(shrinkLift(lift, group.n));
  const sell = group.commentShareMedian !== null && stats.commentShareBaseline && stats.commentShareBaseline > 0
    ? liftToScore(shrinkLift(group.commentShareMedian / stats.commentShareBaseline, group.n)) : null;
  return { nOwn: group.n, viral, sell, lift, format };
}

/**
 * Spec shrinkage. `xData` null or n_eff 0 changes nothing (the score stays an AI estimate, capped, dashed).
 * Otherwise the number moves toward the data by n_eff / (n_eff + 8), and that share is reported as the data share.
 */
export function blendOwnData(raw: RawScore, xData: number | null, nOwn: number, nCross = 0): RawScore {
  const nEff = effectiveSample(nOwn, nCross);
  if (xData === null || nEff <= 0) return raw;
  const weight = nEff / (nEff + SHRINK_K);
  const part: ScorePart = { key: 'own_posts', value: Math.round(clamp(xData)), weight, kind: 'data' };
  const dataShare = weight + (1 - weight) * raw.dataShare;
  return {
    raw: weight * clamp(xData) + (1 - weight) * raw.raw, hasData: true, dataShare,
    source: dataShare >= 0.999 ? 'data' : 'mixed', parts: [...raw.parts, part].slice(0, 8),
  };
}
