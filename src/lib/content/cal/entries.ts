import { statusOf, subOf } from './status';
import { safePermalink } from './permalink';
import { namedPostTitle } from '../post-title';
import {
  CALENDAR_MAX_ENTRIES, CALENDAR_TITLE_MAX, type CalendarAccount, type CalendarEntry, type CalendarFlag, type CalendarFormat, type CalendarKind, type CalendarNetwork, type CalendarState,
} from './types';
import type { IdeaEngineMeta } from '../ie/schema';
import { isPlanIdea } from '../plan-ideas';

/**
 * What the panel's database holds, turned into calendar entries. This file does no I/O: the same input always gives the same entries.
 * A post (any status) is one entry; a plan idea without a post is one; a Threads text of the plan is one; an idea covered by a post disappears.
 * Which ideas count is the plan board's rule (plan-ideas.ts): the calendar and «Идеи недели» show the same list at the same times.
 */
export type DeliverySource = { id: string; postId: string; channel: string; format: string; status: string; scheduledAt: Date | null; permalink: string | null; error: string | null };
export type PostSource = {
  id: string; business: string; format: 'story' | 'post' | 'carousel' | 'reel'; status: string; scheduledAt: Date | null; publishedAt: Date | null;
  caption: string; brief: string; cover: string | null; error: string | null; ideaId: string | null; flag?: CalendarFlag;
  /** The approver's right to move a post that stands in the schedule. */
  canApprove: boolean;
  /** Round 2: a «ready» post waits for approval only while its approval card is open (awaiting-approval.ts); absent = as before (waits). */
  awaiting?: boolean;
  /** Stage 2: the series the post belongs to, and whether a sticker story waits to be put out by hand. */
  series?: import('./types').CalendarSeries;
  manualWait?: boolean;
  /** Round 7: `scheduledAt` is where the post WOULD go (it waits for approval and has no time yet): the card says «план …». */
  planTime?: boolean;
};
export type IdeaSource = {
  id: string; business: string | null; source: string; format: string; status: string; plannedAt: Date; title: string; hook: string; postId: string | null; details: unknown;
  /** The plan run the idea came from (null = added by hand): a «new» idea of a run is a proposal waiting for «Одобрить план». */
  planRunId?: string | null;
  ie: IdeaEngineMeta | null; genre?: string;
};
export type CalendarSources = { posts: PostSource[]; ideas: IdeaSource[]; deliveries: DeliverySource[] };
export type BuildOptions = {
  from: Date; to: Date; brands: ReadonlyMap<string, { slug: string; writable: boolean }>; max?: number;
  /**
   * Round 8 (owner 14.12): the plan runs still waiting for a decision. Their «new» ideas are proposals of «Предложения ИИ на неделю»
   * (the block under the calendar) and never stand in the calendar grid: the calendar shows only what is accepted.
   */
  openRuns?: ReadonlySet<string>;
};

type Draft = Omit<CalendarEntry, 'status' | 'sub'>;
const finish = (draft: Draft): CalendarEntry => { const sub = subOf(draft); return { ...draft, status: statusOf(draft), ...(sub ? { sub } : {}) }; };

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
/**
 * Round 6: the cover is a ready file path from the server (`/api/files/<key>`: the first public picture of the post — its cover, the
 * first slide, the first photo — or `video:/api/files/<key>` for a Reels video whose first frame is the poster). The old
 * `/api/media/<id>` route never existed: every card showed an empty grey tile.
 */
const FILE_PATH = /^(?:video:)?\/api\/files\/[\w./-]{1,200}$/;
const mediaPath = (path: string | null) => (path && FILE_PATH.test(path) ? path : undefined);
const inRange = (date: Date, options: BuildOptions) => date.getTime() >= options.from.getTime() && date.getTime() < options.to.getTime();

/** Cut by code points: a surrogate pair is never split. */
export function clipTitle(value: string, max = CALENDAR_TITLE_MAX): string {
  const flat = value.replace(/\s+/gu, ' ').trim();
  const points = Array.from(flat);
  return points.length <= max ? flat : points.slice(0, max).join('').trimEnd();
}

/**
 * Round 7: the networks a card may show are the ones that can publish that format — a story and a Reels go to Instagram and Facebook,
 * Threads takes only a Threads text (a Stories idea said «IG FB Threads»).
 */
export function networksForFormat(format: CalendarFormat, networks: readonly CalendarNetwork[]): CalendarNetwork[] {
  const out = [...new Set(networks)];
  return format === 'threads' ? out.filter((n) => n === 'threads') : out.filter((n) => n !== 'threads');
}

/** A channel word of a delivery as a network of the calendar; a manual channel counts for none. */
export function networkOf(channel: string): CalendarNetwork | null {
  const head = channel.split(':')[0];
  return head === 'instagram' || head === 'facebook' || head === 'threads' ? head : null;
}

/** The state a post's deliveries say, or null when it has none. An unconfirmed delivery needs a person at once (the failure group, named «не подтверждена»). */
export function deliveryState(deliveries: readonly DeliverySource[]): CalendarState | null {
  const live = deliveries.filter((delivery) => delivery.status !== 'cancelled');
  if (!live.length) return null;
  const count = (...statuses: string[]) => live.filter((delivery) => statuses.includes(delivery.status)).length;
  const published = count('published'), failed = count('failed'), unknown = count('unknown');
  if (failed && published) return 'partial';
  if (failed) return 'failed';
  if (unknown) return 'uncertain';
  if (count('preparing', 'media_ready', 'submitting')) return 'publishing';
  if (count('queued')) return 'scheduled';
  if (published === live.length) return 'published';
  return null;
}

const POST_STATE: Record<string, CalendarState> = {
  draft: 'draft', generating: 'generating', ready: 'review', pending_approval: 'review', approved: 'approved', scheduled: 'scheduled',
  publishing: 'publishing', published: 'published', failed: 'failed', rejected: 'draft',
};
const KIND_OF: Partial<Record<CalendarState, CalendarKind>> = { scheduled: 'scheduled', publishing: 'scheduled', approved: 'scheduled', published: 'published', failed: 'failed', partial: 'failed', uncertain: 'failed' };
const KIND_ORDER: Record<CalendarKind, number> = { failed: 0, scheduled: 1, published: 2, threads: 3, material: 4, idea: 5 };
const LIVE = new Set(['approved', 'scheduled']);
const LOCKED = new Set(['published', 'publishing']);

function postEntry(post: PostSource, deliveries: DeliverySource[], idea: IdeaSource | undefined, options: BuildOptions): CalendarEntry | null {
  const brand = options.brands.get(post.business);
  if (!brand) return null;
  const live = deliveries.filter((delivery) => delivery.status !== 'cancelled');
  const fromDeliveries = deliveryState(live);
  // one definition of «ждёт одобрения»: a «ready» post without an open approval card is not waiting for anyone
  const base = post.status === 'ready' && post.awaiting === false ? 'draft' : POST_STATE[post.status] ?? 'draft';
  const state: CalendarState = fromDeliveries ?? base;
  const at = post.status === 'published' || state === 'published' || state === 'partial' ? post.publishedAt ?? post.scheduledAt : post.scheduledAt ?? post.publishedAt;
  if (!at || !inRange(at, options)) return null;
  const kind = KIND_OF[state] ?? 'material';
  const networks = [...new Set(live.map((delivery) => networkOf(delivery.channel)).filter((value): value is CalendarNetwork => value !== null))];
  const accounts: CalendarAccount[] = live.map((delivery) => ({
    id: delivery.id, provider: networkOf(delivery.channel) ?? delivery.channel, format: delivery.format === 'story' ? 'story' : 'feed',
    state: delivery.status === 'published' ? 'published' : delivery.status === 'failed' ? 'failed' : delivery.status === 'unknown' ? 'unknown' : 'scheduled',
    ...(delivery.status === 'failed' && delivery.error ? { reason: clipTitle(delivery.error, 160) } : {}),
  }));
  const failedReason = accounts.find((account) => account.state === 'failed' && account.reason)?.reason ?? (post.status === 'failed' && post.error ? clipTitle(post.error, 160) : undefined);
  const link = state === 'published' || state === 'partial' ? live.map((delivery) => safePermalink(delivery.permalink)).find((value): value is string => !!value) : undefined;
  const needsApprove = LIVE.has(post.status);
  const movable = brand.writable && !LOCKED.has(post.status) && state !== 'published' && state !== 'publishing' && (!needsApprove || post.canApprove);
  // the same human name as the post page and the Queue (post-title.ts): idea title → brief topic without «Тема:» / «Крючок (…):» → caption
  const title = clipTitle(namedPostTitle({ ideaTitle: idea?.title, brief: post.brief, caption: post.format === 'story' ? '' : post.caption }));
  const cover = mediaPath(post.cover);
  return finish({
    key: `content:${post.id}`, kind, state, brand: brand.slug, at: at.toISOString(), timed: true, title, format: post.format, networks,
    contentId: post.id, ...(idea || post.ideaId ? { ideaId: idea?.id ?? post.ideaId ?? undefined, fromIdea: true as const } : {}),
    ...(cover ? { cover } : {}),
    ...(accounts.length ? { accounts } : {}),
    ...(failedReason ? { reason: failedReason } : {}), ...(link ? { permalink: link } : {}),
    ...(post.flag ? { flag: post.flag } : {}), ...(needsApprove ? { live: true as const } : {}),
    ...(post.series ? { series: post.series } : {}), ...(post.manualWait && state !== 'published' ? { manual: true as const } : {}),
    ...(post.planTime && !post.publishedAt ? { planTime: true as const } : {}),
    move: movable ? 'publication' : null,
    rev: at.toISOString(),
  });
}

/**
 * Round 2: an idea of a plan that is proposed and not yet approved (accepting the plan turns «new» into «planned», plan-run.ts).
 * Round 8: proposals of an open plan never reach the calendar (`openRuns`); a «new» idea of a run that is decided (a Threads text of an
 * accepted plan) still carries the mark.
 */
export const isProposal = (row: Pick<IdeaSource, 'status' | 'planRunId'>): boolean => row.status === 'new' && !!row.planRunId;
/**
 * The plan board shows an idea at its own time (plan-board.tsx, ideaView): a plan idea stands on a slot of the brand, so it has a real time.
 * Only an idea dated by hand without a time (details.timeSet false/absent and no plan run) is a «whole day» idea.
 */
export const ideaTimed = (row: Pick<IdeaSource, 'details' | 'planRunId'>): boolean => {
  const set = record(row.details).timeSet;
  return set === true || (set !== false && !!row.planRunId);
};

function threadsEntry(row: IdeaSource, options: BuildOptions): CalendarEntry | null {
  const brand = row.business ? options.brands.get(row.business) : undefined;
  if (!brand || row.status === 'dropped') return null;
  const details = record(row.details);
  const info = record(details.threads);
  const week = text(info.weekStart);
  // round 8: with `openRuns` known the proposals are filtered out before; a «new» Threads text of a decided plan is no proposal
  const proposal = isProposal(row) && !options.openRuns;
  const state: CalendarState = row.status === 'done' ? 'published' : row.status === 'in_work' ? 'approved' : proposal ? 'idea' : text(info.text).trim() ? 'draft' : 'idea';
  const link = safePermalink(record(info.publish).permalink);
  return finish({
    key: `threads:${row.id}`, kind: state === 'published' ? 'published' : 'threads', state, brand: brand.slug, at: row.plannedAt.toISOString(), timed: true,
    title: clipTitle(row.title || text(info.text)), format: 'threads', networks: ['threads'], ideaId: row.id, threads: { week },
    ...(link ? { permalink: link } : {}), ...(row.hook ? { hook: row.hook } : {}), ...(proposal ? { proposal: true as const } : {}),
    // a Threads text keeps its time in the Threads week
    move: null, rev: row.plannedAt.toISOString(),
  });
}

/**
 * Round 2 (13.12): the calendar showed 10 of the 14 ideas of «Идеи недели». The calendar now shows every idea the plan board shows on that
 * week (not dropped): a proposal, a planned idea, and an idea already in work whose post is not on the calendar's screen (no date yet, or
 * another week) — at the plan's own time. An idea whose post stands in the range is that post's card (one thing, one card).
 */
const IDEA_STATE: Record<string, CalendarState> = { new: 'idea', planned: 'idea', in_work: 'draft', done: 'published' };
function ideaEntry(row: IdeaSource, options: BuildOptions): CalendarEntry | null {
  const brand = row.business ? options.brands.get(row.business) : undefined;
  const state = IDEA_STATE[row.status];
  if (!brand || !state) return null;
  const format: CalendarFormat = row.format === 'story' || row.format === 'reel' || row.format === 'post' || row.format === 'carousel' ? row.format : 'carousel';
  const networks = row.ie ? networksForFormat(format, row.ie.channels.map((channel) => channel.network) as CalendarNetwork[]) : [];
  return finish({
    key: `idea:${row.id}`, kind: 'idea', state, brand: brand.slug, at: row.plannedAt.toISOString(), timed: ideaTimed(row),
    title: clipTitle(row.title), format, networks, ideaId: row.id, ...(row.genre ? { genre: row.genre } : {}),
    ...(row.hook ? { hook: row.hook } : {}), ...(row.ie ? { ie: row.ie } : {}), ...(isProposal(row) && !options.openRuns ? { proposal: true as const } : {}),
    ...(row.postId ? { contentId: row.postId } : {}),
    move: brand.writable && state === 'idea' ? 'idea' : null, rev: row.plannedAt.toISOString(),
  });
}

/** One thing, one card: an idea covered by a post disappears; a post with deliveries is one card in its worst state. */
export function buildCalendarEntries(sources: CalendarSources, options: BuildOptions): { entries: CalendarEntry[]; truncated: boolean } {
  const ideasById = new Map(sources.ideas.map((idea) => [idea.id, idea]));
  const deliveriesByPost = new Map<string, DeliverySource[]>();
  for (const delivery of sources.deliveries) deliveriesByPost.set(delivery.postId, [...(deliveriesByPost.get(delivery.postId) ?? []), delivery]);
  const entries: CalendarEntry[] = [];
  const covered = new Set<string>();
  const shownPosts = new Set<string>();
  for (const post of sources.posts) {
    const entry = postEntry(post, deliveriesByPost.get(post.id) ?? [], post.ideaId ? ideasById.get(post.ideaId) : undefined, options);
    if (entry) { entries.push(entry); shownPosts.add(post.id); if (post.ideaId) covered.add(post.ideaId); }
  }
  // round 3: a Threads text made from an idea is its own card and never hides the idea (the calendar lost 5 ideas of «Идеи недели»);
  // the plan board's own rule decides which ideas are on the calendar at all (plan-ideas.ts: not dropped, no «Лента Threads» drafts)
  for (const row of sources.ideas) {
    if (!isPlanIdea(row)) continue;
    // round 8: a proposal of an open plan is not in the calendar (it waits in «Предложения ИИ» under it)
    if (options.openRuns && row.status === 'new' && row.planRunId && options.openRuns.has(row.planRunId)) continue;
    // the idea's post is a card of this range: the post stands for the idea. A post out of the range (no date, another week) does not.
    if (row.postId && shownPosts.has(row.postId)) covered.add(row.id);
    if (!inRange(row.plannedAt, options)) continue;
    const entry = row.source === 'threads' ? threadsEntry(row, options) : covered.has(row.id) ? null : ideaEntry(row, options);
    if (entry) entries.push(entry);
  }
  entries.sort((a, b) => a.at.localeCompare(b.at) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.key.localeCompare(b.key));
  const max = options.max ?? CALENDAR_MAX_ENTRIES;
  return entries.length > max ? { entries: entries.slice(0, max), truncated: true } : { entries, truncated: false };
}
