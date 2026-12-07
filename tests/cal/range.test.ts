import { describe, expect, it } from 'vitest';
import { addDays, canMove, gridRange, mondayOfDay, movedPlannedAtInZone, parseDayKey, parseRangeQuery, wallTimeOnDay } from '@/lib/content/cal/range';

describe('day arithmetic', () => {
  it('rejects impossible days and walks across month and year ends', () => {
    expect(parseDayKey('2026-02-31')).toBeNull();
    expect(parseDayKey('2026-1-5')).toBeNull();
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(mondayOfDay('2026-12-06')).toBe('2026-11-30'); // a Sunday
    expect(mondayOfDay('2026-12-07')).toBe('2026-12-07');
  });
});

describe('gridRange', () => {
  it('the month is 6 whole weeks from the Monday on or before the 1st', () => {
    const grid = gridRange('month', '2026-12-15', 'Europe/Riga');
    expect(grid.days).toHaveLength(42);
    expect(grid.days[0]).toBe('2026-11-30');
    expect(grid.days[41]).toBe('2027-01-10');
    expect(grid.from.toISOString()).toBe('2026-11-29T22:00:00.000Z'); // midnight Riga, UTC+2
    expect(grid.to.toISOString()).toBe('2027-01-10T22:00:00.000Z');
  });
  it('a month that starts on Monday starts that very day; week and agenda follow the anchor', () => {
    expect(gridRange('month', '2026-06-20', 'Europe/Riga').days[0]).toBe('2026-06-01');
    expect(gridRange('week', '2026-12-09', 'Europe/Riga').days).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(gridRange('agenda', '2026-12-09', 'Europe/Riga').days).toHaveLength(14);
  });
  it('the summer-time switch (29 March 2026, 25 October 2026 in Riga) does not shift the day edges', () => {
    const march = gridRange('week', '2026-03-29', 'Europe/Riga');
    expect(march.days[6]).toBe('2026-03-29');
    expect(march.from.toISOString()).toBe('2026-03-22T22:00:00.000Z'); // UTC+2 on Monday 23 March
    expect(march.to.toISOString()).toBe('2026-03-29T21:00:00.000Z'); // UTC+3 after the switch: midnight Riga of 30 March
    const october = gridRange('week', '2026-10-25', 'Europe/Riga');
    expect(october.to.toISOString()).toBe('2026-10-25T22:00:00.000Z'); // midnight of 26 October, UTC+2 again
  });
});

describe('parseRangeQuery', () => {
  const ok = parseRangeQuery('2026-11-29T22:00:00.000Z', '2027-01-10T22:00:00.000Z');
  it('accepts the 6-week grid (42 days)', () => expect(ok.ok).toBe(true));
  it('refuses a missing, broken, reversed, empty, too long or out-of-century range', () => {
    for (const [from, to] of [[null, '2027-01-10T00:00:00Z'], ['x', 'y'], ['2027-01-10T00:00:00Z', '2026-12-01T00:00:00Z'], ['2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'], ['2026-12-01T00:00:00Z', '2027-02-10T00:00:00Z'], ['1999-12-01T00:00:00Z', '1999-12-10T00:00:00Z'], ['2100-12-01T00:00:00Z', '2101-01-02T00:00:00Z'], ['2026-12-01T00:00:00Z'.repeat(5), '2026-12-02T00:00:00Z']]) {
      expect(parseRangeQuery(from, to)).toEqual({ ok: false, error: 'INVALID_RANGE' });
    }
  });
  it('63 days is the limit', () => {
    expect(parseRangeQuery('2026-12-01T00:00:00Z', '2027-02-02T00:00:00Z').ok).toBe(true);
    expect(parseRangeQuery('2026-12-01T00:00:00Z', '2027-02-02T00:00:01Z').ok).toBe(false);
  });
});

describe('movedPlannedAtInZone', () => {
  it('keeps the wall-clock hours of the old moment on the new day', () => {
    expect(movedPlannedAtInZone('2026-12-10T08:30:00.000Z', '2026-12-12', 'Europe/Riga').toISOString()).toBe('2026-12-12T08:30:00.000Z');
  });
  it('keeps the wall clock across the summer-time switch (10:00 Riga stays 10:00 Riga)', () => {
    expect(movedPlannedAtInZone('2026-03-27T08:00:00.000Z', '2026-03-30', 'Europe/Riga').toISOString()).toBe('2026-03-30T07:00:00.000Z');
    expect(movedPlannedAtInZone('2026-10-24T07:00:00.000Z', '2026-10-26', 'Europe/Riga').toISOString()).toBe('2026-10-26T08:00:00.000Z');
  });
  it('without a previous time the idea lands at noon; bad input is an invalid date', () => {
    expect(movedPlannedAtInZone(null, '2026-12-12', 'Europe/Riga').toISOString()).toBe('2026-12-12T10:00:00.000Z');
    expect(Number.isNaN(movedPlannedAtInZone(null, '2026-13-12', 'Europe/Riga').getTime())).toBe(true);
    expect(Number.isNaN(movedPlannedAtInZone(null, '2026-12-12', 'Not/AZone').getTime())).toBe(true);
  });
});

describe('canMove', () => {
  const now = new Date('2026-12-10T10:00:00.000Z');
  const options = { now, zone: 'Europe/Riga' };
  it('a published or failed entry (move null) never moves', () => expect(canMove({ move: null, at: '2026-12-12T10:00:00Z' }, '2026-12-13', options)).toEqual({ ok: false, reason: 'NOT_MOVABLE' }));
  it('an idea moves to today or later, never to a day before today', () => {
    expect(canMove({ move: 'idea', at: '2026-12-12T10:00:00Z' }, '2026-12-01', options)).toEqual({ ok: false, reason: 'PAST' });
    expect(canMove({ move: 'idea', at: '2026-12-12T10:00:00Z' }, '2026-12-10', options)).toEqual({ ok: true });
  });
  it('a publication does not move into the past or when it is due within 10 minutes', () => {
    expect(canMove({ move: 'publication', at: '2026-12-12T10:00:00Z' }, '2026-12-09', options)).toEqual({ ok: false, reason: 'PAST' });
    expect(canMove({ move: 'publication', live: true, at: '2026-12-10T10:05:00Z' }, '2026-12-14', options)).toEqual({ ok: false, reason: 'TOO_SOON' });
    expect(canMove({ move: 'publication', at: '2026-12-12T10:00:00Z' }, '2026-12-14', options)).toEqual({ ok: true });
  });
  it('a Threads post stays in its own Monday-Sunday week', () => {
    const entry = { move: 'idea' as const, at: '2026-12-09T08:00:00Z', threads: { week: '2026-12-07' } };
    expect(canMove(entry, '2026-12-13', options)).toEqual({ ok: true });
    expect(canMove(entry, '2026-12-14', options)).toEqual({ ok: false, reason: 'THREADS_WEEK' });
    expect(canMove(entry, '2026-12-06', options)).toEqual({ ok: false, reason: 'THREADS_WEEK' });
  });
});

describe('the day view range (CAL-2 A2)', () => {
  it('is the anchor day alone, from its own midnight to the next one', () => {
    const { days, from, to } = gridRange('day', '2026-12-10', 'Europe/Riga');
    expect(days).toEqual(['2026-12-10']);
    expect(from.toISOString()).toBe('2026-12-09T22:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-10T22:00:00.000Z');
  });
});

describe('wallTimeOnDay and a move to a time (day view)', () => {
  it('is the wall clock of the zone on that day, summer and winter', () => {
    expect(wallTimeOnDay('2026-12-12', 14 * 60 + 15, 'Europe/Riga').toISOString()).toBe('2026-12-12T12:15:00.000Z');
    expect(wallTimeOnDay('2026-07-12', 14 * 60 + 15, 'Europe/Riga').toISOString()).toBe('2026-07-12T11:15:00.000Z');
  });
  it('a broken day, zone or minute is an Invalid Date, never a guess', () => {
    for (const date of [wallTimeOnDay('2026-02-31', 60, 'UTC'), wallTimeOnDay('2026-12-12', 60, 'Nowhere/City'), wallTimeOnDay('2026-12-12', 1440, 'UTC'), wallTimeOnDay('2026-12-12', 1.5, 'UTC')]) expect(Number.isNaN(date.getTime())).toBe(true);
  });
  it('canMove judges the exact moment when it is given: an earlier time today is the past, a later one is fine', () => {
    const now = new Date('2026-12-10T10:00:00Z');
    const entry = { move: 'publication' as const, at: '2026-12-12T15:00:00Z' };
    expect(canMove(entry, '2026-12-10', { now, zone: 'UTC', at: new Date('2026-12-10T09:00:00Z') })).toEqual({ ok: false, reason: 'PAST' });
    expect(canMove(entry, '2026-12-10', { now, zone: 'UTC', at: new Date('2026-12-10T18:15:00Z') })).toEqual({ ok: true });
  });
});
