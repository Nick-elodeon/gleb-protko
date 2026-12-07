import { describe, expect, it } from 'vitest';
import { calendarQuery, knownBrand, parseCalendarQuery, phoneView } from '@/lib/content/cal/url';

describe('calendar address', () => {
  it('reads a full address', () => {
    expect(parseCalendarQuery('cview=week&date=2026-12-06&brand=acme&net=threads,instagram&status=failed,review&type=video,carousel')).toEqual({
      view: 'week', date: '2026-12-06', brand: 'acme', net: ['instagram', 'threads'], status: ['review', 'failed'], type: ['carousel', 'video'],
    });
  });
  it('reads the day view and takes the year for the month until the year exists', () => {
    expect(parseCalendarQuery('cview=day&date=2026-12-10').view).toBe('day');
    expect(parseCalendarQuery('cview=year').view).toBe('month');
  });
  it('drops everything outside the whitelists', () => {
    const q = parseCalendarQuery('cview=<script>&date=1999-01-01&brand=a%20b%22&net=tiktok,instagram&status=all,bogus&type=article,<b>');
    expect(q).toEqual({ view: undefined, date: undefined, brand: 'all', net: ['instagram'], status: [], type: [] });
  });
  it('rejects impossible and out-of-range days', () => {
    expect(parseCalendarQuery('date=2026-02-30').date).toBeUndefined();
    expect(parseCalendarQuery('date=2101-01-01').date).toBeUndefined();
    expect(parseCalendarQuery('date=2000-01-01').date).toBe('2000-01-01');
  });
  it('an empty or complete list means everything', () => {
    expect(parseCalendarQuery('net=').net).toEqual([]);
    expect(parseCalendarQuery('net=instagram,facebook,threads').net).toEqual([]);
    expect(parseCalendarQuery('status=idea,generating,draft,review,approved,scheduled,published,failed').status).toEqual([]);
    expect(parseCalendarQuery('type=carousel,story,photo,video,threads').type).toEqual([]);
  });
  it('reads URLSearchParams and plain records', () => {
    expect(parseCalendarQuery(new URLSearchParams('cview=agenda')).view).toBe('agenda');
    expect(parseCalendarQuery({ cview: ['month', 'week'], brand: 'x' })).toMatchObject({ view: 'month', brand: 'x' });
    expect(parseCalendarQuery(undefined).brand).toBe('all');
  });
  it('writes a clean address without defaults and in a fixed order', () => {
    expect(calendarQuery({})).toBe('');
    expect(calendarQuery({ brand: 'all', net: [], status: [], type: [] })).toBe('');
    expect(calendarQuery({ view: 'month', date: '2026-12-01', brand: 'acme', net: ['threads', 'instagram'], status: ['failed', 'idea'], type: ['video', 'story'] }))
      .toBe('cview=month&date=2026-12-01&brand=acme&net=instagram%2Cthreads&status=idea%2Cfailed&type=story%2Cvideo');
  });
  it('round-trips', () => {
    const q = parseCalendarQuery('cview=day&date=2026-12-06&brand=acme&net=facebook&status=idea,review&type=photo');
    expect(parseCalendarQuery(calendarQuery(q))).toEqual(q);
  });
  it('an unknown brand falls back to all', () => {
    expect(knownBrand('ghost', ['acme'])).toBe('all');
    expect(knownBrand('acme', ['acme'])).toBe('acme');
  });
});

describe('old plan links (show=) open the matching statuses (K10)', () => {
  it('show=ideas is the status «Идея»', () => { expect(parseCalendarQuery('show=ideas').status).toEqual(['idea']); });
  it('show=materials and show=posts name their statuses, in the order of the legend', () => {
    expect(parseCalendarQuery('show=materials').status).toEqual(['generating', 'draft', 'review', 'approved']);
    expect(parseCalendarQuery('show=posts').status).toEqual(['scheduled', 'published', 'failed']);
    expect(parseCalendarQuery('show=posts,ideas').status).toEqual(['idea', 'scheduled', 'published', 'failed']);
  });
  it('all three words, an empty or an unknown word mean everything', () => {
    expect(parseCalendarQuery('show=ideas,materials,posts').status).toEqual([]);
    expect(parseCalendarQuery('show=').status).toEqual([]);
    expect(parseCalendarQuery('show=<script>').status).toEqual([]);
  });
  it('status= wins over show= and the old word is never written back', () => {
    expect(parseCalendarQuery('status=failed&show=ideas').status).toEqual(['failed']);
    const q = parseCalendarQuery('brand=acme&show=ideas');
    expect(calendarQuery(q)).toBe('brand=acme&status=idea');
    expect(calendarQuery(q)).not.toContain('show');
  });
});

describe('phoneView', () => {
  it('the list is not offered on a phone: its address opens the week', () => {
    expect(phoneView('agenda')).toBe('week');
    expect(phoneView('day')).toBe('day');
    expect(phoneView('month')).toBe('month');
  });
});
