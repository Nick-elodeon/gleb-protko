import { describe, expect, it } from 'vitest';
import { activeFilterCount, countMatching, type EntryFilters, filterEntries, legendCounts, matchesFilters, toggleIn, typeOf } from '@/lib/content/cal/filters';
import { STATUSES, type StatusKey } from '@/lib/content/cal/status';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { CALENDAR_NETWORKS, CALENDAR_TYPES } from '@/lib/content/cal/url';

const entry = (key: string, status: StatusKey, over: Partial<CalendarEntry> = {}): CalendarEntry => ({
  key, kind: 'material', state: 'draft', status, brand: 'acme', at: '2026-12-10T10:00:00.000Z', timed: false, title: key, format: 'carousel', networks: ['instagram'], move: null, rev: key, ...over,
});
const none: EntryFilters = { brand: 'all', net: [], status: [], type: [] };
const LIST = [
  entry('a', 'idea', { networks: [], format: 'photo' }), entry('b', 'draft'), entry('c', 'failed', { format: 'reel', networks: ['facebook'] }),
  entry('d', 'failed', { brand: 'other', format: 'story' }), entry('e', 'published', { format: 'threads', networks: ['threads'] }), entry('f', 'generating', { format: 'post' }),
];

describe('typeOf', () => {
  it('names every format by one of the five type words', () => {
    expect(typeOf({ format: 'carousel' })).toBe('carousel');
    expect(typeOf({ format: 'story' })).toBe('story');
    expect(typeOf({ format: 'photo' })).toBe('photo');
    expect(typeOf({ format: 'post' })).toBe('photo');
    expect(typeOf({ format: 'reel' })).toBe('video');
    expect(typeOf({ format: 'threads' })).toBe('threads');
    for (const format of ['carousel', 'story', 'photo', 'post', 'reel', 'threads'] as const) expect(CALENDAR_TYPES).toContain(typeOf({ format }));
  });
});

describe('matchesFilters and filterEntries', () => {
  const keys = (filters: Partial<EntryFilters>) => filterEntries(LIST, { ...none, ...filters }).map((item) => item.key);
  it('no filter keeps everything', () => { expect(keys({})).toEqual(['a', 'b', 'c', 'd', 'e', 'f']); });
  it('status keeps the chosen statuses', () => {
    expect(keys({ status: ['failed'] })).toEqual(['c', 'd']);
    expect(keys({ status: ['idea', 'published'] })).toEqual(['a', 'e']);
  });
  it('type keeps the chosen types', () => {
    expect(keys({ type: ['video'] })).toEqual(['c']);
    expect(keys({ type: ['photo'] })).toEqual(['a', 'f']);
  });
  it('brand keeps one brand', () => { expect(keys({ brand: 'other' })).toEqual(['d']); });
  it('an idea (no network) stays while a network filter is on', () => { expect(keys({ net: ['facebook'] })).toEqual(['a', 'c']); });
  it('filters add up: status and type and brand', () => { expect(keys({ status: ['failed'], type: ['story'], brand: 'other' })).toEqual(['d']); });
  it('the status check can be skipped for the legend', () => {
    expect(matchesFilters(LIST[1], { ...none, status: ['failed'] })).toBe(false);
    expect(matchesFilters(LIST[1], { ...none, status: ['failed'] }, { status: true })).toBe(true);
  });
});

describe('legendCounts (K9)', () => {
  it('counts each status of the period before the status filter', () => {
    const counts = legendCounts(LIST, { ...none, status: ['failed'] });
    expect(counts).toMatchObject({ idea: 1, draft: 1, failed: 2, published: 1, generating: 1, review: 0, approved: 0, scheduled: 0 });
  });
  it('the eight numbers add up to the entries of the period for any brand, type and network', () => {
    const cases: EntryFilters[] = [none, { ...none, brand: 'acme' }, { ...none, type: ['photo'] }, { ...none, net: ['instagram'] }, { ...none, brand: 'acme', type: ['carousel'], net: ['instagram', 'facebook'] }];
    for (const filters of cases) {
      const sum = Object.values(legendCounts(LIST, filters)).reduce((total, n) => total + n, 0);
      expect(sum).toBe(LIST.filter((item) => matchesFilters(item, filters, { status: true })).length);
    }
  });
  it('a chip pressed alone leaves exactly its number', () => {
    const counts = legendCounts(LIST, { ...none, type: ['photo', 'video'] });
    for (const status of STATUSES) expect(countMatching(LIST, { ...none, type: ['photo', 'video'], status: [status] })).toBe(counts[status]);
  });
  it('counts only the entries of the period', () => {
    const counts = legendCounts(LIST, none, (item) => item.key !== 'c');
    expect(counts.failed).toBe(1);
  });
});

describe('the button count and the toggle', () => {
  it('counts type and network always, status only when the sheet holds it (phone)', () => {
    const filters: EntryFilters = { brand: 'all', net: ['instagram', 'threads'], status: ['failed'], type: ['video'] };
    expect(activeFilterCount(filters, false)).toBe(3);
    expect(activeFilterCount(filters, true)).toBe(4);
    // the brand counts on a phone only (it is a section of the sheet there), and only when it is not «all»
    expect(activeFilterCount(filters, true, 'beta')).toBe(5);
    expect(activeFilterCount(filters, true, 'all')).toBe(4);
    expect(activeFilterCount(filters, false, 'beta')).toBe(3);
    expect(activeFilterCount({ net: [], status: [], type: [] }, true)).toBe(0);
  });
  it('an empty list is all: the first press picks one, the last off returns to all, every one on is all', () => {
    expect(toggleIn([], 'threads', CALENDAR_NETWORKS)).toEqual(['threads']);
    expect(toggleIn(['threads'], 'instagram', CALENDAR_NETWORKS)).toEqual(['threads', 'instagram']);
    expect(toggleIn(['threads'], 'threads', CALENDAR_NETWORKS)).toEqual([]);
    expect(toggleIn(['threads', 'instagram'], 'facebook', CALENDAR_NETWORKS)).toEqual([]);
  });
});
