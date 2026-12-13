import { describe, expect, it } from 'vitest';
import { buildCalendarEntries, deliveryState, type PostSource, type IdeaSource, type DeliverySource } from '@/lib/content/cal/entries';

const from = new Date('2026-12-07T00:00:00Z'), to = new Date('2026-12-14T00:00:00Z');
const brands = new Map([['polar', { slug: 'polar', writable: true }], ['homestory', { slug: 'homestory', writable: false }]]);
const opts = { from, to, brands };
const at = (s: string) => new Date(s);
const post = (o: Partial<PostSource> & { id: string }): PostSource => ({ business: 'polar', format: 'carousel', status: 'draft', scheduledAt: at('2026-12-09T10:00:00Z'), publishedAt: null, caption: 'Caption', brief: '', cover: null, error: null, ideaId: null, canApprove: true, ...o });
const idea = (o: Partial<IdeaSource> & { id: string }): IdeaSource => ({ business: 'polar', source: 'manual', format: 'carousel', status: 'planned', plannedAt: at('2026-12-10T09:00:00Z'), title: 'Idea', hook: '', postId: null, details: {}, ie: null, ...o });
const delivery = (o: Partial<DeliverySource> & { id: string; postId: string }): DeliverySource => ({ channel: 'instagram', format: 'feed', status: 'queued', scheduledAt: null, permalink: null, error: null, ...o });

describe('calendar entries of the panel', () => {
  it('one post is one card, and the idea it covers disappears', () => {
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'p1', ideaId: 'i1' })], ideas: [idea({ id: 'i1' }), idea({ id: 'i2', title: 'Free' })], deliveries: [] }, opts);
    expect(entries.map((e) => e.key).sort()).toEqual(['content:p1', 'idea:i2']);
  });
  it('an idea moves as an idea, a draft post as a publication, a Threads text does not move', () => {
    const { entries } = buildCalendarEntries({
      posts: [post({ id: 'p1' })], ideas: [idea({ id: 'i2' }), idea({ id: 't1', source: 'threads', format: 'post', details: { threads: { weekStart: '2026-12-07', text: 'x', origin: 'plan' } } }) /* round 3: a plan Threads text (a «Лента Threads» draft is not a plan idea) */], deliveries: [],
    }, opts);
    const by = (k: string) => entries.find((e) => e.key === k)!;
    expect(by('idea:i2').move).toBe('idea');
    expect(by('content:p1').move).toBe('publication');
    expect(by('threads:t1').move).toBeNull();
  });
  it('a live (approved) post moves only for a person who may approve; a published one never', () => {
    const live = (canApprove: boolean) => buildCalendarEntries({ posts: [post({ id: 'p', status: 'approved', canApprove })], ideas: [], deliveries: [] }, opts).entries[0]!;
    expect(live(true).move).toBe('publication');
    expect(live(true).live).toBe(true);
    expect(live(false).move).toBeNull();
    const pub = buildCalendarEntries({ posts: [post({ id: 'p', status: 'published', publishedAt: at('2026-12-08T10:00:00Z') })], ideas: [], deliveries: [] }, opts).entries[0]!;
    expect(pub.move).toBeNull();
  });
  it('a read-only business is never movable', () => {
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'h', business: 'homestory' })], ideas: [idea({ id: 'hi', business: 'homestory' })], deliveries: [] }, opts);
    expect(entries.every((e) => e.move === null)).toBe(true);
  });
  it('the worst delivery state wins', () => {
    expect(deliveryState([delivery({ id: 'a', postId: 'p', status: 'published' }), delivery({ id: 'b', postId: 'p', status: 'failed' })])).toBe('partial');
    expect(deliveryState([delivery({ id: 'a', postId: 'p', status: 'unknown' })])).toBe('uncertain');
    expect(deliveryState([delivery({ id: 'a', postId: 'p', status: 'cancelled' })])).toBeNull();
  });
  it('keeps the needs_montage / needs_fix flag of a post', () => {
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'p', flag: 'needs_fix' })], ideas: [], deliveries: [] }, opts);
    expect(entries[0]!.flag).toBe('needs_fix');
  });
  it('leaves out what is outside the range, and a dropped idea', () => {
    const { entries } = buildCalendarEntries({ posts: [post({ id: 'p', scheduledAt: at('2026-12-20T10:00:00Z') })], ideas: [idea({ id: 'd', status: 'dropped' })], deliveries: [] }, opts);
    expect(entries).toEqual([]);
  });
});
