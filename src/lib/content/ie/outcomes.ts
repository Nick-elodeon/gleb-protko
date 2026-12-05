import { engagementOf, median, shrinkLift } from './own-data';
import { slotInstant } from '../threads-rules';

/**
 * IE3 pure logic (ported from Social Assist docs/design/IDEA-ENGINE.md §E): when a post is measured, how a lift is made, who becomes the weekly leader.
 * No I/O. Counters Meta does not give us are null and never counted as 0. Only likes and comments exist today; reach, saves, shares and
 * watch time are added later inside `metrics` without a schema change. Formats here are the comparable groups of
 * `measureFormatOf` (Instagram reel | story | feed, Facebook post).
 */
export type WindowKind = 'early' | 'final';
export type MeasureNetwork = 'instagram' | 'facebook' | 'threads';

const HOUR = 3_600_000;
/** Hours after publishing: [early, final]. `final` null = the early slice is all there is (Stories, metrics live 24 h). */
export function windowHours(network: MeasureNetwork, format: string): { early: number; final: number | null } {
  if (network === 'threads') return { early: 24, final: 72 };
  if (network === 'facebook') return { early: 72, final: 168 };
  if (format === 'reel') return { early: 48, final: 168 };
  if (format === 'story') return { early: 24, final: null };
  return { early: 72, final: 168 }; // feed: carousel, photo
}
/** An early slice is only honest shortly after its time: later than this and it is skipped (the final slice still comes). */
export const EARLY_GRACE_HOURS = 48;
/** A measurement made later than this after its window is marked `late` (the counters kept growing). */
export const LATE_AFTER_HOURS = 48;
export const LOOKBACK_DAYS = 90;

export type DueInput = { network: MeasureNetwork; format: string; publishedAt: Date; now: Date; measured: ReadonlySet<WindowKind> };
export type DueWindow = { kind: WindowKind; late: boolean };

/** Windows that should be measured now. Never more than once per window; nothing for a post older than the look-back. */
export function dueWindows({ network, format, publishedAt, now, measured }: DueInput): DueWindow[] {
  const age = (now.getTime() - publishedAt.getTime()) / HOUR;
  if (!(age >= 0) || age > LOOKBACK_DAYS * 24) return [];
  const spec = windowHours(network, format);
  const due: DueWindow[] = [];
  if (!measured.has('early') && age >= spec.early && (spec.final === null ? true : age <= spec.early + EARLY_GRACE_HOURS)) due.push({ kind: 'early', late: age > spec.early + LATE_AFTER_HOURS });
  if (spec.final !== null && !measured.has('final') && age >= spec.final) due.push({ kind: 'final', late: age > spec.final + LATE_AFTER_HOURS });
  return due;
}
/** Hours until the next window of a post, or null when everything has been measured (for «готово через 2 д.»). */
export function nextWindowInHours(input: Omit<DueInput, 'now'> & { now: Date }): number | null {
  const age = (input.now.getTime() - input.publishedAt.getTime()) / HOUR;
  const spec = windowHours(input.network, input.format);
  const pending = [!input.measured.has('early') ? spec.early : null, spec.final !== null && !input.measured.has('final') ? spec.final : null].filter((value): value is number => value !== null && value > age);
  return pending.length ? Math.max(0, Math.min(...pending) - age) : null;
}

export type OutcomeMetrics = { likes: number | null; comments: number | null; source: 'instagram' | 'facebook' | 'threads'; late: boolean; engagement: number | null; /* TODO(IE5): reach, saved, shares, views, avgWatchTime */ [key: string]: unknown };
const asCount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export function outcomeMetrics(raw: { likes?: unknown; comments?: unknown }, source: OutcomeMetrics['source'], late: boolean): OutcomeMetrics {
  const likes = asCount(raw.likes), comments = asCount(raw.comments);
  return { likes, comments, source, late, engagement: engagementOf({ likes, comments }) };
}
/** Engagement per follower when the audience size is known; null when the counters are unreadable. */
export const perFollower = (engagement: number | null, followers: number | null) => engagement === null || !followers || followers <= 0 ? null : engagement / followers;

// ---------------------------------------------------------------------------------------------------------------------
// Lift and leaders

export type OutcomeRow = {
  outcomeId: string; brandId: string; ideaId: string | null; network: string; format: string; windowKind: string;
  engagement: number | null; exposure: number | null; boosted: boolean; measuredAt: Date; publishedAt: Date;
};
export const MIN_GROUP_POSTS = 8;
export const MIN_LIFT = 1.5;
export const TOP_SHARE = 0.2;
export const MAX_LEADERS_PER_NETWORK_WEEK = 2;

/** One comparable group's lifts. Per-follower values only when EVERY post of the group has an audience size, otherwise raw counters. */
export function liftTable(rows: readonly Pick<OutcomeRow, 'outcomeId' | 'engagement' | 'exposure'>[]) {
  const usable = rows.filter(row => row.engagement !== null);
  const useFollowers = usable.length > 0 && usable.every(row => (row.exposure ?? 0) > 0);
  const value = (row: Pick<OutcomeRow, 'engagement' | 'exposure'>) => useFollowers ? row.engagement! / row.exposure! : row.engagement!;
  const mid = median(usable.map(value));
  const lifts = new Map<string, { lift: number; liftShrunk: number }>();
  if (mid !== null && mid > 0) for (const row of usable) { const lift = value(row) / mid; lifts.set(row.outcomeId, { lift, liftShrunk: shrinkLift(lift, usable.length) }); }
  return { n: usable.length, median: mid, perFollower: useFollowers, lifts };
}

export type GroupStatus = { brandId: string; network: string; format: string; n: number; needed: number; status: 'ok' | 'insufficient' };
export type LeaderCandidate = { outcomeId: string; ideaId: string; brandId: string; network: string; format: string; lift: number; liftShrunk: number; groupSize: number; incomplete: boolean };

/** Monday 06:00 (local time of `timeZone`) at or before `now`, and the ISO date of that Monday. The weekly decision is taken «as of» this instant. */
export function decisionPoint(now: Date, timeZone = 'Europe/Riga'): { asOf: Date; weekStart: string } {
  let local: string;
  try { local = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); } catch { local = now.toISOString().slice(0, 10); }
  const date = new Date(`${local}T00:00:00Z`);
  const monday = new Date(date); monday.setUTCDate(monday.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  let weekStart = monday.toISOString().slice(0, 10);
  let asOf = slotInstant(weekStart, { day: 0, time: '06:00' }, timeZone);
  if (asOf.getTime() > now.getTime()) { monday.setUTCDate(monday.getUTCDate() - 7); weekStart = monday.toISOString().slice(0, 10); asOf = slotInstant(weekStart, { day: 0, time: '06:00' }, timeZone); }
  return { asOf, weekStart };
}

/**
 * Spec §E.3. Groups are (business, network, format) over the last 90 days, final-window rows only (for stories the 24 h slice is final),
 * boosted posts left out.
 * A group needs ≥ 8 posts with readable counters; a leader has shrunk lift ≥ 1.5, is in the top 20 % of its group and is linked to an idea.
 * At most 2 leaders per brand × network and week (`alreadyThisWeek` counts those chosen earlier this week). Deterministic for a given `asOf`.
 */
export function selectLeaders(rows: readonly OutcomeRow[], opts: { asOf: Date; alreadyThisWeek?: ReadonlyMap<string, number>; incompleteMetrics?: boolean; /** outcomes that already were a leader (a post leads once) */ exclude?: ReadonlySet<string> }): { leaders: LeaderCandidate[]; groups: GroupStatus[] } {
  const from = opts.asOf.getTime() - LOOKBACK_DAYS * 86_400_000;
  const eligible = rows.filter(row => (row.windowKind === 'final' || (row.windowKind === 'early' && windowHours(row.network as MeasureNetwork, row.format).final === null)) && !row.boosted && row.measuredAt.getTime() <= opts.asOf.getTime() && row.publishedAt.getTime() >= from);
  const groups = new Map<string, OutcomeRow[]>();
  for (const row of eligible) { const key = `${row.brandId}\u0000${row.network}\u0000${row.format}`; (groups.get(key) ?? groups.set(key, []).get(key)!).push(row); }
  const statuses: GroupStatus[] = [], found: LeaderCandidate[] = [];
  for (const [key, members] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [brandId, network, format] = key.split('\u0000');
    const table = liftTable(members);
    statuses.push({ brandId, network, format, n: table.n, needed: Math.max(0, MIN_GROUP_POSTS - table.n), status: table.n >= MIN_GROUP_POSTS ? 'ok' : 'insufficient' });
    if (table.n < MIN_GROUP_POSTS || !table.lifts.size) continue;
    const ranked = [...members].filter(row => table.lifts.has(row.outcomeId)).sort((a, b) => table.lifts.get(b.outcomeId)!.liftShrunk - table.lifts.get(a.outcomeId)!.liftShrunk || a.outcomeId.localeCompare(b.outcomeId));
    const top = Math.max(1, Math.ceil(table.n * TOP_SHARE));
    ranked.slice(0, top).forEach(row => {
      const lift = table.lifts.get(row.outcomeId)!;
      if (lift.liftShrunk >= MIN_LIFT && row.ideaId && !opts.exclude?.has(row.outcomeId)) found.push({ outcomeId: row.outcomeId, ideaId: row.ideaId, brandId, network, format, lift: lift.lift, liftShrunk: lift.liftShrunk, groupSize: table.n, incomplete: opts.incompleteMetrics ?? true });
    });
  }
  const used = new Map(opts.alreadyThisWeek ?? []);
  const leaders: LeaderCandidate[] = [];
  for (const candidate of found.sort((a, b) => b.liftShrunk - a.liftShrunk || a.outcomeId.localeCompare(b.outcomeId))) {
    const slot = `${candidate.brandId}\u0000${candidate.network}`;
    if ((used.get(slot) ?? 0) >= MAX_LEADERS_PER_NETWORK_WEEK) continue;
    used.set(slot, (used.get(slot) ?? 0) + 1); leaders.push(candidate);
  }
  return { leaders, groups: statuses };
}

/** Plain hypotheses about why a leader worked, from the idea's own card (no AI call). The UI says «гипотеза». */
export type LeaderReason = { kind: 'hook_type' | 'topic_class' | 'format' | 'motive' | 'proof'; value: string };
export function leaderReasons(analysis: { hook?: { type?: string | null }; topicClass?: string | null; motive?: string | null; proofKind?: string | null } | null | undefined, format: string): LeaderReason[] {
  const reasons: LeaderReason[] = [{ kind: 'format', value: format }];
  if (analysis?.hook?.type) reasons.push({ kind: 'hook_type', value: analysis.hook.type });
  if (analysis?.topicClass) reasons.push({ kind: 'topic_class', value: analysis.topicClass });
  if (analysis?.motive) reasons.push({ kind: 'motive', value: analysis.motive });
  if (analysis?.proofKind && analysis.proofKind !== 'none') reasons.push({ kind: 'proof', value: analysis.proofKind });
  return reasons.slice(0, 4);
}

/** One leader as the next plan sees it (built from IdeaLeader + the leader's own idea card). Nothing here is a foreign brand's text. */
export type LeaderBrief = {
  id: string; brand: string; ideaId: string; network: string; format: string; lift: number; title: string; hook: string;
  hookType: string | null; topicClass: string | null; motive: string | null; reasons: LeaderReason[];
};
