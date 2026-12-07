import { dayKeyInZone } from './zone';
import { DELAYED_AFTER_MS } from './zone';
import { isValidZone, zonedParts, zonedWallToUtc } from './zone';
import { CALENDAR_MAX_RANGE_DAYS, type CalendarEntry } from './types';

/** Pure calendar arithmetic on 'YYYY-MM-DD' keys (days of the display zone). No I/O. */
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, '0');

export function parseDayKey(value: string): { year: number; month0: number; day: number } | null {
  const match = DAY_KEY.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  // Round trip rejects 2026-02-31 and the like.
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { year, month0: month - 1, day };
}
export const isDayKey = (value: unknown): value is string => typeof value === 'string' && parseDayKey(value) !== null;
export function addDays(key: string, days: number): string {
  const parsed = parseDayKey(key);
  if (!parsed) return key;
  const date = new Date(Date.UTC(parsed.year, parsed.month0, parsed.day + days));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}
/** Monday of the week that holds `key` (weeks start on Monday). */
export function mondayOfDay(key: string): string {
  const parsed = parseDayKey(key);
  if (!parsed) return key;
  const weekday = (new Date(Date.UTC(parsed.year, parsed.month0, parsed.day)).getUTCDay() + 6) % 7;
  return addDays(key, -weekday);
}

export type CalendarView = 'day' | 'month' | 'week' | 'agenda';
export const AGENDA_DAYS = 14;
/**
 * The days a view shows and the instants that bound them in `zone`.
 * day: the anchor day alone; month: 6 whole weeks from the Monday on or before the 1st (always 42 cells); week: Monday to Sunday; agenda: 14 days from the anchor.
 */
export function gridRange(view: CalendarView, anchorDay: string, zone: string): { days: string[]; from: Date; to: Date } {
  const anchor = parseDayKey(anchorDay) ? anchorDay : dayKeyInZone(new Date(), zone);
  const first = view === 'month' ? mondayOfDay(`${anchor.slice(0, 7)}-01`) : view === 'week' ? mondayOfDay(anchor) : anchor;
  const count = view === 'month' ? 42 : view === 'week' ? 7 : view === 'day' ? 1 : AGENDA_DAYS;
  const days = Array.from({ length: count }, (_, index) => addDays(first, index));
  return { days, from: startOfDay(days[0], zone), to: startOfDay(addDays(days[count - 1], 1), zone) };
}
/** The instant a calendar day begins in `zone`. */
export function startOfDay(key: string, zone: string): Date {
  const parsed = parseDayKey(key)!;
  return zonedWallToUtc(parsed.year, parsed.month0, parsed.day, 0, zone);
}

export type RangeCheck = { ok: true; from: Date; to: Date } | { ok: false; error: 'INVALID_RANGE' };
const MIN_YEAR = 2000, MAX_YEAR = 2100;
/** Server-side check of ?from=&to= : two valid ISO moments in 2000..2100, to after from, at most 63 days (6 weeks plus zone slack). */
export function parseRangeQuery(from: unknown, to: unknown): RangeCheck {
  const bad = { ok: false, error: 'INVALID_RANGE' } as const;
  if (typeof from !== 'string' || typeof to !== 'string' || from.length > 40 || to.length > 40) return bad;
  const start = new Date(from), end = new Date(to);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return bad;
  if (start.getUTCFullYear() < MIN_YEAR || end.getUTCFullYear() > MAX_YEAR) return bad;
  if (end.getTime() <= start.getTime() || end.getTime() - start.getTime() > CALENDAR_MAX_RANGE_DAYS * DAY_MS) return bad;
  return { ok: true, from: start, to: end };
}

/**
 * The same wall-clock time as `prevIso` (in `zone`) on another day. Without a previous moment the idea gets 12:00,
 * so an idea dragged onto a day does not land at midnight and slip into the neighbouring day in another zone.
 */
export function movedPlannedAtInZone(prevIso: string | null | undefined, dayKey: string, zone: string): Date {
  const day = parseDayKey(dayKey);
  if (!day || !isValidZone(zone)) return new Date(NaN);
  let hour = 12, minute = 0;
  const prev = prevIso ? new Date(prevIso) : null;
  if (prev && Number.isFinite(prev.getTime())) { const parts = zonedParts(prev, zone); hour = parts.hour; minute = parts.minute; }
  return zonedWallToUtc(day.year, day.month0, day.day, hour, zone, minute);
}

/** «HH:MM» of the day view's step (a quarter of an hour at most is chosen by the person, any minute is valid here). */
export const WALL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The instant of `minutes` of the wall clock (0..1439) on a day of `zone`; Invalid Date for a broken day or zone. */
export function wallTimeOnDay(dayKey: string, minutes: number, zone: string): Date {
  const day = parseDayKey(dayKey);
  if (!day || !isValidZone(zone) || !Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) return new Date(NaN);
  return zonedWallToUtc(day.year, day.month0, day.day, Math.floor(minutes / 60), zone, minutes % 60);
}

export type MoveVerdict = { ok: true } | { ok: false; reason: 'NOT_MOVABLE' | 'PAST' | 'TOO_SOON' | 'THREADS_WEEK' | 'BAD_DAY' };
/** Same limits the server enforces: a post never moves into the past, an idea never onto a day that has passed, and a post due within 10 minutes stays. */
export const MIN_LEAD_SECONDS = 30;
export function canMove(entry: Pick<CalendarEntry, 'move' | 'at' | 'threads' | 'live'>, dayKey: string, options: { now: Date; zone: string; /** the exact moment the move would land on (the day view drops on a time) */ at?: Date }): MoveVerdict {
  if (!entry.move) return { ok: false, reason: 'NOT_MOVABLE' };
  if (!parseDayKey(dayKey)) return { ok: false, reason: 'BAD_DAY' };
  if (entry.threads) {
    const first = entry.threads.week, last = addDays(first, 6);
    if (dayKey < first || dayKey > last) return { ok: false, reason: 'THREADS_WEEK' };
  }
  if (entry.move === 'idea' && dayKey < dayKeyInZone(options.now, options.zone)) return { ok: false, reason: 'PAST' };
  if (entry.move === 'publication' || entry.move === 'reel') {
    const next = options.at ?? movedPlannedAtInZone(entry.at, dayKey, options.zone);
    if (!Number.isFinite(next.getTime()) || next.getTime() < options.now.getTime() + MIN_LEAD_SECONDS * 1000) return { ok: false, reason: 'PAST' };
    // a live post: due within 10 minutes it is about to go out; and it may only be put at least 10 minutes ahead (the server re-checks)
    if (entry.move === 'publication' && entry.live && (new Date(entry.at).getTime() < options.now.getTime() + DELAYED_AFTER_MS || next.getTime() < options.now.getTime() + DELAYED_AFTER_MS)) return { ok: false, reason: 'TOO_SOON' };
  }
  return { ok: true };
}
