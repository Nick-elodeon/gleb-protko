/** Stage 2: a post of a series carries its series to the calendar (↻), a sticker story waiting for a person is «Ждёт ручной выкладки»; counters in words. */
import { describe, expect, it } from 'vitest';
import { buildCalendarEntries, type PostSource } from '@/lib/content/cal/entries';
import { periodCounts } from '@/components/content/cal/summary-line';

const opts = { from: new Date('2026-12-07T00:00:00Z'), to: new Date('2026-12-14T00:00:00Z'), brands: new Map([['polar', { slug: 'polar', writable: true }]]) };
const post = (o: Partial<PostSource> & { id: string }): PostSource => ({ business: 'polar', format: 'story', status: 'scheduled', scheduledAt: new Date('2026-12-09T06:00:00Z'), publishedAt: null, caption: '', brief: 'Brief', cover: null, error: null, ideaId: null, canApprove: true, ...o });
const series = { id: 's1', mode: 'rule' as const, freq: 'weekly' as const, interval: 1, byWeekday: [1, 3], time: '08:00', date: '2026-12-09' };

describe('series in the calendar', () => {
  it('the series rides on the entry; the post stays its own entry', () => {
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'a', series }), post({ id: 'b' })], ideas: [], deliveries: [] }, opts);
    expect(entries.find((e) => e.key === 'content:a')!.series).toEqual(series);
    expect(entries.find((e) => e.key === 'content:b')!.series).toBeUndefined();
  });
  it('a sticker story waiting for a person gets the «manual» second line, a published one does not', () => {
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'a', status: 'approved', manualWait: true }), post({ id: 'b', status: 'published', publishedAt: new Date('2026-12-09T06:05:00Z'), manualWait: true })], ideas: [], deliveries: [] }, opts);
    expect(entries.find((e) => e.key === 'content:a')!.sub).toBe('manual');
    expect(entries.find((e) => e.key === 'content:b')!.sub).toBeUndefined();
  });
  it('counters: ideas, waiting for approval, scheduled (approved too), published, failed', () => {
    const { entries } = buildCalendarEntries({ posts: [
      post({ id: 'r', status: 'ready' }), post({ id: 's', status: 'scheduled' }), post({ id: 'ap', status: 'approved' }),
      post({ id: 'p', status: 'published', publishedAt: new Date('2026-12-09T06:00:00Z') }), post({ id: 'f', status: 'failed' }),
    ], ideas: [], deliveries: [] }, opts);
    const c = periodCounts(entries, ['2026-12-09'], () => '2026-12-09', '2026-12-01');
    expect([c.ideas, c.review, c.scheduled, c.published, c.failed]).toEqual([0, 1, 2, 1, 1]);
  });
});
