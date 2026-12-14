/**
 * Round 3 (14.12): week 14–20 Dec «Идеи недели» showed 13 cards (8 IG/FB ideas + 5 Threads texts), the calendar 10: five ideas with a
 * Threads text made from them were hidden («closed» by the text), and two «Лента Threads» drafts showed on the calendar only.
 * Both screens now read one list (plan-ideas.ts). Free-slot plates are computed after every idea and post is placed (free-slots.ts).
 */
import { describe, expect, it } from 'vitest';
import { buildCalendarEntries, type IdeaSource } from '@/lib/content/cal/entries';
import { isPlanIdea, isThreadsFeedIdea } from '@/lib/content/plan-ideas';
import { freeSlotsOf } from '@/lib/content/cal/free-slots';

const from = new Date('2026-12-13T22:00:00Z'), to = new Date('2026-12-20T22:00:00Z'); // Mon 14 – Sun 20 Dec, Riga
const brands = new Map([['polar', { slug: 'polar', writable: true }], ['homestory', { slug: 'homestory', writable: true }]]);
/** Riga wall clock (UTC+2 in December) → instant. */
const riga = (day: number, hhmm: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+02:00`);
const idea = (o: Partial<IdeaSource> & { id: string }): IdeaSource => ({ business: 'polar', source: 'plan', format: 'carousel', status: 'new', plannedAt: riga(14, '12:00'), title: o.id, hook: '', postId: null, details: {}, ie: null, planRunId: 'run1', ...o });
const threadsOf = (id: string, ideaId: string | null, at: Date, origin: 'plan' | null = 'plan') => idea({ id, source: 'threads', format: 'post', plannedAt: at, details: { threads: { weekStart: '2026-12-14', text: `Текст ${id}`, ...(origin ? { origin } : {}), ...(ideaId ? { ideaId } : {}) } } });

/** The week of the tester: 8 IG/FB ideas of a proposed plan (stories, Reels, photo, carousels), 5 of them with a Threads text made from them, 2 feed drafts. */
function week(): IdeaSource[] {
  const ig = [
    idea({ id: 'mon-story', format: 'story', plannedAt: riga(14, '12:30') }),
    idea({ id: 'tue-carousel', format: 'carousel', plannedAt: riga(15, '18:00') }),
    idea({ id: 'wed-story', format: 'story', plannedAt: riga(16, '09:00') }),
    idea({ id: 'thu-carousel', format: 'carousel', plannedAt: riga(17, '18:00') }),
    idea({ id: 'fri-story', format: 'story', plannedAt: riga(18, '12:30') }),
    idea({ id: 'sat-reel', format: 'reel', plannedAt: riga(19, '11:00') }),
    idea({ id: 'sun-photo', format: 'post', plannedAt: riga(20, '11:00') }),
    idea({ id: 'sun-carousel', format: 'carousel', plannedAt: riga(20, '18:00'), status: 'planned' }),
  ];
  const fromIdea = ['mon-story', 'wed-story', 'fri-story', 'sat-reel', 'sun-photo'].map((id, n) => threadsOf(`th-${id}`, id, riga(14 + n, '20:00')));
  const feed = [threadsOf('feed-tue', null, riga(15, '09:00'), null), threadsOf('feed-thu', null, riga(17, '12:00'), null)];
  return [...ig, ...fromIdea, ...feed, idea({ id: 'gone', status: 'dropped', plannedAt: riga(16, '10:00') })];
}
/** What «Идеи недели» shows (plan-board.tsx: listIdeas without feed drafts, `visible` without dropped, the week). */
const planBoard = (ideas: IdeaSource[]) => ideas.filter((i) => isPlanIdea(i) && i.plannedAt >= from && i.plannedAt < to);

describe('calendar = «Идеи недели» (one list)', () => {
  it('13 cards on the plan board = 13 entries on the calendar, at the same times; a Threads text never hides its idea', () => {
    const ideas = week();
    const board = planBoard(ideas);
    expect(board.length).toBe(13);
    const { entries } = buildCalendarEntries({ posts: [], ideas, deliveries: [] }, { from, to, brands });
    expect(entries.length).toBe(13);
    expect(entries.map((e) => e.ideaId).sort()).toEqual(board.map((i) => i.id).sort());
    for (const i of board) expect(entries.find((e) => e.ideaId === i.id)!.at).toBe(i.plannedAt.toISOString());
    for (const id of ['mon-story', 'wed-story', 'fri-story', 'sat-reel', 'sun-photo']) expect(entries.some((e) => e.key === `idea:${id}`)).toBe(true);
    expect(entries.find((e) => e.key === 'idea:sat-reel')!.format).toBe('reel');
    expect(entries.find((e) => e.key === 'idea:sun-photo')!.format).toBe('post');
    // the «Лента Threads» drafts are not plan ideas: on neither screen
    expect(entries.some((e) => e.key.startsWith('threads:feed'))).toBe(false);
    expect(entries.filter((e) => e.kind === 'threads').length).toBe(5);
  });
  it('the rule: dropped ideas and feed drafts are out; a plan Threads text is in', () => {
    expect(isThreadsFeedIdea({ source: 'threads', details: { threads: { origin: 'plan' } } })).toBe(false);
    expect(isThreadsFeedIdea({ source: 'threads', details: { threads: {} } })).toBe(true);
    expect(isThreadsFeedIdea({ source: 'plan', details: null })).toBe(false);
    expect(isPlanIdea({ source: 'manual', status: 'dropped', details: {} })).toBe(false);
    expect(isPlanIdea({ source: 'manual', status: 'in_work', details: {} })).toBe(true);
  });
});

describe('free slots come after the ideas and posts of the day', () => {
  const slots = [
    { date: '2026-12-19', time: '11:00', format: 'reel' as const, business: 'polar' },
    { date: '2026-12-19', time: '18:00', format: 'carousel' as const, business: 'polar' },
    { date: '2026-12-19', time: '11:00', format: 'reel' as const, business: 'homestory' },
  ];
  it('«+ свободно 11:00» is gone where the Saturday Reels idea stands; another brand keeps its own slot', () => {
    const { entries } = buildCalendarEntries({ posts: [], ideas: week(), deliveries: [] }, { from, to, brands });
    const free = freeSlotsOf(slots, entries, 'Europe/Riga');
    expect(free.map((s) => `${s.business} ${s.time}`)).toEqual(['polar 18:00', 'homestory 11:00']);
  });
  it('a post of the brand at that time takes the slot too; a whole-day idea takes none', () => {
    const free = freeSlotsOf(slots, [
      { brand: 'polar', at: riga(19, '18:00').toISOString(), timed: true },
      { brand: 'polar', at: riga(19, '11:00').toISOString(), timed: false },
    ], 'Europe/Riga');
    expect(free.map((s) => `${s.business} ${s.time}`)).toEqual(['polar 11:00', 'homestory 11:00']);
  });
});

describe('«Ждут одобрения»: one obvious number on the calendar', () => {
  it('the summary says the period number (the chip\'s) and names the rest «всего N»; an empty week shows no grey placeholders', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { SummaryLine } = await import('@/components/content/cal/summary-line');
    const empty = { ideas: 0, materials: 0, posts: 0, gaps: 7, review: 0, scheduled: 0, published: 0, failed: 0, reviewAll: 3 };
    // round 9: the period's numbers are the legend chips only; this line names the posts of other dates that wait too
    const html = renderToStaticMarkup(createElement(SummaryLine, { counts: empty }));
    expect(html.replace(/<[^>]+>/g, '')).toContain('Ждут одобрения: всего 3');
    const same = renderToStaticMarkup(createElement(SummaryLine, { counts: { ...empty, review: 3 } }));
    expect(same).not.toContain('всего');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/components/content/cal/calendar-page.tsx', 'utf8')).not.toContain('cal-empty-ghost');
  });
});
