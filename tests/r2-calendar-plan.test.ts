/**
 * Round 2 (13.12): the calendar and «Идеи недели» showed different weeks (calendar 10 entries, plan 14; stories and a Reels missing;
 * the Reels at another time). The calendar now shows every idea the plan board shows, ideas of a proposed plan are
 * «Идея · ждёт одобрения плана», at the plan's own time. «Сделать пост» goes straight to the «Новый пост» screen.
 */
import { describe, expect, it } from 'vitest';
import { buildCalendarEntries, isProposal, ideaTimed, type IdeaSource, type PostSource } from '@/lib/content/cal/entries';
import { entryHref, mainHref, makeAsHref, planHref } from '@/lib/content/cal/links';
import { statusName, statusLabel } from '@/components/content/cal/calendar-format';
import { feedGroupOf, groupCounts, groupFeed } from '@/lib/decisions/groups';
import { calText } from '@/lib/content/cal/text';

const from = new Date('2026-12-14T00:00:00Z'), to = new Date('2026-12-21T00:00:00Z');
const brands = new Map([['polar', { slug: 'polar', writable: true }], ['homestory', { slug: 'homestory', writable: true }]]);
const opts = { from, to, brands };
const idea = (o: Partial<IdeaSource> & { id: string }): IdeaSource => ({ business: 'polar', source: 'plan', format: 'carousel', status: 'new', plannedAt: new Date('2026-12-15T17:00:00Z'), title: 'Idea', hook: '', postId: null, details: {}, ie: null, planRunId: 'run1', ...o });
const post = (o: Partial<PostSource> & { id: string }): PostSource => ({ business: 'polar', format: 'carousel', status: 'draft', scheduledAt: new Date('2026-12-16T10:00:00Z'), publishedAt: null, caption: 'C', brief: '', cover: null, error: null, ideaId: null, canApprove: true, ...o });

/** What the plan board shows on a week (plan-board.tsx `visible` + the week filter): every idea with a business and a date in the week, not dropped. */
const planWeek = (ideas: IdeaSource[]) => ideas.filter((i) => i.status !== 'dropped' && i.business && i.plannedAt >= from && i.plannedAt < to);

describe('calendar = «Идеи недели»', () => {
  it('a proposed plan of 14 ideas (stories, Reels, carousels, Threads) is 14 entries; none is «Черновик»', () => {
    const formats = ['carousel', 'story', 'story', 'reel', 'carousel', 'post', 'story', 'reel', 'carousel', 'story', 'carousel', 'reel', 'story', 'carousel'];
    const ideas = formats.map((format, n) => idea({ id: `i${n}`, format, plannedAt: new Date(Date.UTC(2026, 11, 14 + (n % 7), 7 + n)) }));
    ideas.push(idea({ id: 'th', source: 'threads', format: 'post', details: { threads: { weekStart: '2026-12-14', text: 'Готовый текст', origin: 'plan' } } }));
    const { entries } = buildCalendarEntries({ posts: [], ideas, deliveries: [] }, opts);
    expect(entries.length).toBe(planWeek(ideas).length);
    expect(entries.every((e) => e.proposal === true)).toBe(true);
    expect(entries.every((e) => e.status === 'idea')).toBe(true); // a Threads text of a proposal was «draft» = «Черновик»
    const t = (key: string) => calText('ru', key as never);
    expect(entries.map((e) => statusName(t, e))).toEqual(entries.map(() => 'Идея · ждёт одобрения плана'));
    expect(statusLabel(t, entries[0]!)).toBe('Идея · ждёт одобрения плана');
    expect(calText('lv', 'cal.state.ideaProposal')).not.toContain('cal.');
  });

  it('a plan idea keeps the plan time (Reels Tue 19:00 Riga); only a hand-dated idea without a time is a whole-day idea', () => {
    const reel = idea({ id: 'r', format: 'reel', plannedAt: new Date('2026-12-15T17:00:00Z') }); // 19:00 in Riga
    const [e] = buildCalendarEntries({ posts: [], ideas: [reel], deliveries: [] }, opts).entries;
    expect(e!.timed).toBe(true);
    expect(e!.at).toBe('2026-12-15T17:00:00.000Z');
    expect(ideaTimed({ details: {}, planRunId: null })).toBe(false);
    expect(ideaTimed({ details: { timeSet: true }, planRunId: null })).toBe(true);
    expect(ideaTimed({ details: { timeSet: false }, planRunId: 'r' })).toBe(false);
    expect(isProposal({ status: 'new', planRunId: 'r' })).toBe(true);
    expect(isProposal({ status: 'planned', planRunId: 'r' })).toBe(false);
    expect(isProposal({ status: 'new', planRunId: null })).toBe(false);
  });

  it('an idea in work whose post is not on this screen (no date / another week) still shows, as on the plan; a post in range stands for its idea', () => {
    const ideas = [
      idea({ id: 'a', status: 'in_work', postId: 'pa', format: 'story' }), // its post has no date
      idea({ id: 'b', status: 'in_work', postId: 'pb', format: 'reel' }), // its post is next week (not read)
      idea({ id: 'c', status: 'in_work', postId: 'pc' }), // its post is on screen
      idea({ id: 'd', status: 'planned' }),
      idea({ id: 'x', status: 'dropped' }),
    ];
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'pc', ideaId: 'c' })], ideas, deliveries: [] }, opts);
    expect(entries.map((e) => e.key).sort()).toEqual(['content:pc', 'idea:a', 'idea:b', 'idea:d']);
    expect(planWeek(ideas).length).toBe(4); // the plan shows a, b, c, d — the calendar shows c as its post
    expect(entries.find((e) => e.key === 'idea:a')!.move).toBeNull(); // an idea in work is not dragged as an idea
    expect(entries.find((e) => e.key === 'idea:d')!.proposal).toBeUndefined();
  });
});

describe('links: «Сделать пост» and «Открыть в Плане»', () => {
  const e = { kind: 'idea' as const, state: 'idea' as const, format: 'reel' as const, brand: 'polar', ideaId: 'i-1' };
  it('an idea the person may create from opens the «Новый пост» screen of that idea, in its format', () => {
    expect(entryHref(e, { canCreate: true })).toBe('/content/plan/realise/i-1?format=reel');
    expect(mainHref(e, { canCreate: true })).toBe('/content/plan/realise/i-1?format=reel');
    expect(makeAsHref(e, 'post', { canCreate: true })).toBe('/content/plan/realise/i-1?format=post');
    expect(entryHref({ ...e, format: 'carousel' }, { canCreate: true })).toBe('/content/plan/realise/i-1?format=carousel');
  });
  it('without the right to create, the idea opens in the plan (read-only window); «Открыть в Плане» names the idea', () => {
    expect(entryHref(e, { canCreate: false })).toBe('/content/plan?idea=i-1');
    expect(planHref(e)).toBe('/content/plan?idea=i-1');
  });
  it('a post opens its own page; a Threads text its plan window', () => {
    expect(entryHref({ kind: 'material', state: 'draft', format: 'carousel', brand: 'polar', contentId: 'p-1' }, { canCreate: true })).toBe('/content/posts/p-1');
    expect(entryHref({ kind: 'threads', state: 'idea', format: 'threads', brand: 'polar', ideaId: 't-1' }, { canCreate: true })).toBe('/content/plan?idea=t-1');
  });
});

describe('«Ждут меня» groups', () => {
  it('posts to approve, other decisions and technical tasks are separate', () => {
    expect(feedGroupOf({ kind: 'approval', approvalKind: 'post.publish' })).toBe('posts');
    expect(feedGroupOf({ kind: 'approval', approvalKind: 'data.retention' })).toBe('tasks');
    expect(feedGroupOf({ kind: 'ai_step' })).toBe('tasks');
    expect(feedGroupOf({ kind: 'failure' })).toBe('tasks');
    expect(feedGroupOf({ kind: 'approval', approvalKind: 'quote.send' })).toBe('decisions');
    expect(feedGroupOf({ kind: 'mention' })).toBe('assignments');
    const items = [{ kind: 'ai_step' }, { kind: 'approval', approvalKind: 'post.publish' }, { kind: 'approval', approvalKind: 'quote.send' }, { kind: 'approval', approvalKind: 'post.publish' }];
    expect(groupCounts(items)).toEqual({ posts: 2, decisions: 1, tasks: 1, assignments: 0 });
    expect(groupFeed(items, (i) => i).map((g) => [g.group, g.items.length])).toEqual([['posts', 2], ['decisions', 1], ['tasks', 1]]);
  });
});
