import { STATUSES, type StatusKey } from './status';
import type { CalendarEntry, CalendarFormat } from './types';
import type { CalendarQuery, CalendarType } from './url';

/**
 * CAL-2 Z5: the filters of the calendar in one place. Pure: the page, the legend, the sheet and the tests all count with these functions,
 * so the number on a legend chip is exactly the number of entries the chip leaves on the screen.
 * An empty list in a filter means «everything».
 */
export type EntryFilters = Pick<CalendarQuery, 'brand' | 'net' | 'status' | 'type'>;

/** The type filter word of an entry: a photo and a plain post are one «Фото-пост», a Reel is «Видео». */
export function typeOf(entry: Pick<CalendarEntry, 'format'>): CalendarType {
  const format: CalendarFormat = entry.format;
  return format === 'reel' ? 'video' : format === 'photo' || format === 'post' ? 'photo' : format;
}

type Skip = { status?: boolean };
/** True when the entry passes brand, network, type and (unless skipped) status. An idea has no network of its own: it stays while a network filter is on. */
export function matchesFilters(entry: CalendarEntry, filters: EntryFilters, skip: Skip = {}): boolean {
  if (filters.brand !== 'all' && entry.brand !== filters.brand) return false;
  if (!skip.status && filters.status.length && !filters.status.includes(entry.status)) return false;
  if (filters.type.length && !filters.type.includes(typeOf(entry))) return false;
  if (filters.net.length && entry.networks.length && !entry.networks.some((network) => filters.net.includes(network))) return false;
  return true;
}

export function filterEntries(entries: readonly CalendarEntry[], filters: EntryFilters): CalendarEntry[] {
  return entries.filter((entry) => matchesFilters(entry, filters));
}

export type LegendCounts = Record<StatusKey, number>;
export const emptyCounts = (): LegendCounts => Object.fromEntries(STATUSES.map((status) => [status, 0])) as LegendCounts;

/**
 * How many entries each status holds in the period, after brand, type and network but BEFORE the status filter: the number on a chip is what the
 * chip would show if it were pressed, and the eight numbers add up to the entries of the period (K9). `inPeriod` limits the count to the days of the period.
 */
export function legendCounts(entries: readonly CalendarEntry[], filters: EntryFilters, inPeriod: (entry: CalendarEntry) => boolean = () => true): LegendCounts {
  const counts = emptyCounts();
  for (const entry of entries) if (inPeriod(entry) && matchesFilters(entry, filters, { status: true })) counts[entry.status] += 1;
  return counts;
}

/** How many entries of the period a set of filters leaves (the «Показать (N)» of the phone sheet). */
export function countMatching(entries: readonly CalendarEntry[], filters: EntryFilters, inPeriod: (entry: CalendarEntry) => boolean = () => true): number {
  let n = 0;
  for (const entry of entries) if (inPeriod(entry) && matchesFilters(entry, filters)) n += 1;
  return n;
}

/** The number on the «Фильтры · N» button: every chosen value in status (phone only), type and network. On a computer the brand has its own select; on a phone it is the first section of the sheet and counts when it is not «all». */
export const activeFilterCount = (filters: Pick<EntryFilters, 'net' | 'status' | 'type'>, withStatus: boolean, brand = 'all'): number =>
  filters.net.length + filters.type.length + (withStatus ? filters.status.length + (brand !== 'all' ? 1 : 0) : 0);

/** A list toggled the way the chips work: an empty list is «all», the first press picks one, the last one off returns to «all», every one on is «all» again. */
export function toggleIn<T extends string>(list: readonly T[], item: T, all: readonly T[]): T[] {
  const next = list.length === 0 ? [item] : list.includes(item) ? list.filter((value) => value !== item) : [...list, item];
  return next.length >= all.length ? [] : next;
}
