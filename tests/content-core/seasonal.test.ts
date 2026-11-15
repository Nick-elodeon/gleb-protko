import { expect, it } from 'vitest';
import { easter, rigaToday, upcomingOccasions } from '@/lib/content-core/seasonal';

const iso = (date: Date) => date.toISOString().slice(0, 10);
const on = (value: string) => new Date(`${value}T00:00:00Z`);

it('computes Easter', () => { expect(iso(easter(2026))).toBe('2026-04-05'); expect(iso(easter(2027))).toBe('2027-03-28'); });

it('finds movable dates in 2026', () => {
  const all = upcomingOccasions(on('2026-01-01'), 365, 99);
  const byId = Object.fromEntries(all.map(item => [item.id.replace(/-\d{4}$/, ''), iso(item.date)]));
  expect(byId['black-friday']).toBe('2026-11-27');
  expect(byId['cyber-monday']).toBe('2026-11-30');
  expect(byId['mothers-day']).toBe('2026-05-10');
  expect(byId['fathers-day']).toBe('2026-09-13');
  expect(byId['clocks-autumn']).toBe('2026-10-25');
  expect(byId['clocks-spring']).toBe('2026-03-29');
});

it('lists the nearest occasions first and flags the last three weeks as time to prepare', () => {
  const list = upcomingOccasions(on('2026-11-13'));
  expect(list[0]).toMatchObject({ daysLeft: 5, prepare: true });
  expect(list.map(item => item.id.replace(/-\d{4}$/, '')).slice(0, 3)).toEqual(['independence', 'black-friday', 'cyber-monday']);
  expect(list.every(item => item.daysLeft >= 0 && item.daysLeft <= 60)).toBe(true);
  expect(list.find(item => item.id.startsWith('new-year-eve'))?.prepare).toBe(false);
});

it('rolls over into the next year and never lists past dates', () => {
  const list = upcomingOccasions(on('2026-12-30'));
  expect(list.map(item => item.id)).toEqual(['new-year-eve-2026', 'new-year-2027', 'valentine-2027']);
});

it('uses the calendar day in Riga', () => {
  expect(iso(rigaToday(new Date('2026-11-12T22:30:00Z')))).toBe('2026-11-13');
});
