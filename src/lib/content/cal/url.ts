import type { CalendarNetwork } from './types';
import { isDayKey, type CalendarView } from './range';
import { STATUSES, type StatusKey } from './status';

/**
 * The calendar keeps its place in the address: ?cview=day|week|month|agenda&date=YYYY-MM-DD&brand=<slug>|all&net=…&status=…&type=…
 * Every value is cut down to a whitelist here and nothing from the address is ever printed as it came (M7.5).
 * The old `show=ideas|materials|posts` of the plan links is read as `status=` and never written back.
 */
/** The address names the calendar's view `cview`: the plan page keeps `view=` for itself (plan | calendar). */
export const CALENDAR_PARAMS = ['cview', 'date', 'brand', 'net', 'status', 'type'] as const;
export const CALENDAR_VIEWS: readonly CalendarView[] = ['day', 'week', 'month', 'agenda'];
export const CALENDAR_NETWORKS: readonly CalendarNetwork[] = ['instagram', 'facebook', 'threads'];
/** The kinds of material the «Тип» filter offers (the article joins them with the SEO entries, B1). */
export const CALENDAR_TYPES = ['carousel', 'story', 'photo', 'video', 'threads'] as const;
export type CalendarType = (typeof CALENDAR_TYPES)[number];
/** The old «show» words of the address and the statuses each one stands for. */
export const LEGACY_SHOWS: Readonly<Record<string, readonly StatusKey[]>> = {
  ideas: ['idea'],
  materials: ['generating', 'draft', 'review', 'approved'],
  posts: ['scheduled', 'published', 'failed'],
};

export type CalendarQuery = {
  /** Undefined: the page picks it (device memory, then the window width). */
  view?: CalendarView;
  /** Undefined: today in the display zone. */
  date?: string;
  /** 'all' or one brand slug. */
  brand: string;
  /** Empty means every network. */
  net: CalendarNetwork[];
  /** Empty means every status. */
  status: StatusKey[];
  /** Empty means every type. */
  type: CalendarType[];
};

const SLUG = /^[A-Za-z0-9_-]{1,64}$/;
type Source = string | URLSearchParams | { get(name: string): string | null } | Record<string, string | string[] | undefined> | null | undefined;

function read(source: Source, name: string): string {
  if (!source) return '';
  if (typeof source === 'string') return new URLSearchParams(source).get(name) ?? '';
  if (typeof (source as { get?: unknown }).get === 'function') return (source as { get(name: string): string | null }).get(name) ?? '';
  const value = (source as Record<string, string | string[] | undefined>)[name];
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/** A comma list cut to the allowed words, in the fixed order, without repeats. */
function pick<T extends string>(raw: string, allowed: readonly T[]): T[] {
  if (!raw || raw.length > 200) return [];
  const asked = new Set(raw.split(',').map(part => part.trim().toLowerCase()));
  const found = allowed.filter(word => asked.has(word));
  return found.length === allowed.length ? [] : found;
}

/** The old `show=` list as statuses: any known word keeps its statuses; all three words together mean everything. */
function legacyStatuses(raw: string): StatusKey[] {
  if (!raw || raw.length > 200) return [];
  const asked = new Set(raw.split(',').map(part => part.trim().toLowerCase()));
  const found = Object.keys(LEGACY_SHOWS).filter(word => asked.has(word));
  if (!found.length || found.length === Object.keys(LEGACY_SHOWS).length) return [];
  const keep = new Set(found.flatMap(word => LEGACY_SHOWS[word]));
  return STATUSES.filter(status => keep.has(status));
}

/** On a phone «Список» is not offered: its address opens the week. */
export const phoneView = (view: CalendarView): CalendarView => (view === 'agenda' ? 'week' : view);

export function parseCalendarQuery(source: Source): CalendarQuery {
  const view = read(source, 'cview');
  const date = read(source, 'date');
  const brand = read(source, 'brand');
  const status = pick(read(source, 'status'), STATUSES);
  const dateOk = isDayKey(date) && Number(date.slice(0, 4)) >= 2000 && Number(date.slice(0, 4)) <= 2100;
  return {
    view: view === 'year' ? 'month' : (CALENDAR_VIEWS as readonly string[]).includes(view) ? (view as CalendarView) : undefined,
    date: dateOk ? date : undefined,
    brand: brand && brand !== 'all' && SLUG.test(brand) ? brand : 'all',
    net: pick(read(source, 'net'), CALENDAR_NETWORKS),
    status: status.length ? status : legacyStatuses(read(source, 'show')),
    type: pick(read(source, 'type'), CALENDAR_TYPES),
  };
}

/** The brand of the address, only when the workspace really has it; anything else means «all brands». */
export function knownBrand(brand: string, slugs: readonly string[]): string {
  return brand !== 'all' && slugs.includes(brand) ? brand : 'all';
}

/** Query string without «?»; defaults are left out, so a clean calendar has a clean address. */
/** The address of the page with the calendar's parameters replaced and every other parameter (the plan page's own `view=calendar`) kept. */
export function mergeCalendarSearch(current: string, query: Partial<CalendarQuery>): string {
  const keep = new URLSearchParams(current);
  for (const name of CALENDAR_PARAMS) keep.delete(name);
  for (const [name, value] of new URLSearchParams(calendarQuery(query))) keep.set(name, value);
  const text = keep.toString();
  return text ? `?${text}` : '';
}

export function calendarQuery(query: Partial<CalendarQuery>): string {
  const out = new URLSearchParams();
  if (query.view && CALENDAR_VIEWS.includes(query.view)) out.set('cview', query.view);
  if (query.date && isDayKey(query.date)) out.set('date', query.date);
  if (query.brand && query.brand !== 'all' && SLUG.test(query.brand)) out.set('brand', query.brand);
  const net = CALENDAR_NETWORKS.filter(item => query.net?.includes(item));
  if (net.length && net.length < CALENDAR_NETWORKS.length) out.set('net', net.join(','));
  const status = STATUSES.filter(item => query.status?.includes(item));
  if (status.length && status.length < STATUSES.length) out.set('status', status.join(','));
  const type = CALENDAR_TYPES.filter(item => query.type?.includes(item));
  if (type.length && type.length < CALENDAR_TYPES.length) out.set('type', type.join(','));
  return out.toString();
}
