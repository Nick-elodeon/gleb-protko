import type { CSSProperties } from 'react';
import { brandHue } from '@/lib/content/cal/brand-hue';
import { formatInZone } from '@/lib/content/cal/zone';
import { parseDayKey } from '@/lib/content/cal/range';
import type { CalKey } from '@/lib/content/cal/text';
import { STATUS_ORDER, type StatusKey, type SubKey } from '@/lib/content/cal/status';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { EntryLanguage } from '@/lib/content/cal/text';

/** Pure text and grouping helpers of the calendar views. Dates are cut in the display zone, never with the device clock. */
const tag = (locale: EntryLanguage) => (locale === 'lv' ? 'lv-LV' : 'ru-RU');
const noon = (key: string) => { const p = parseDayKey(key); return p ? new Date(Date.UTC(p.year, p.month0, p.day, 12)) : new Date(Number.NaN); };

/** Formatters are built once per locale, zone and options: a month of 200 entries renders ~500 dates, and a new Intl.DateTimeFormat each time is the slow part. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const id = `${locale}|${JSON.stringify(options)}`;
  let found = formatters.get(id);
  if (!found) { found = new Intl.DateTimeFormat(locale, options); formatters.set(id, found); }
  return found;
}

export function dayText(locale: EntryLanguage, key: string, options: Intl.DateTimeFormatOptions): string {
  const date = noon(key);
  return Number.isFinite(date.getTime()) ? formatter(tag(locale), { ...options, timeZone: 'UTC' }).format(date) : key;
}
/** «четверг, 12 декабря» */
export const fullDay = (locale: EntryLanguage, key: string) => dayText(locale, key, { weekday: 'long', day: 'numeric', month: 'long' });
/** After «на» (a day panel «Записи на среду»): Russian weekdays take the accusative, the other languages are unchanged. */
const RU_ACCUSATIVE: Record<string, string> = { 'среда': 'среду', 'пятница': 'пятницу', 'суббота': 'субботу' };
export const fullDayOn = (locale: EntryLanguage, key: string) => {
  const text = fullDay(locale, key);
  return locale === 'ru' ? text.replace(/^[а-яё]+/u, (word) => RU_ACCUSATIVE[word] ?? word) : text;
};
/** «12 декабря» */
export const longDay = (locale: EntryLanguage, key: string) => dayText(locale, key, { day: 'numeric', month: 'long' });
/** «пт, 12 декабря» */
export const shortDay = (locale: EntryLanguage, key: string) => dayText(locale, key, { weekday: 'short', day: 'numeric', month: 'long' });
/** «30 нояб. – 6 дек.»: the week in the short form a phone has room for. */
export function weekRange(locale: EntryLanguage, from: string, to: string): string {
  const start = noon(from), end = noon(to);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return from;
  return formatter(tag(locale), { day: 'numeric', month: 'short', timeZone: 'UTC' }).formatRange(start, end);
}
export const monthTitle = (locale: EntryLanguage, key: string) => dayText(locale, key, { month: 'long', year: 'numeric' });
/** Latvian short weekdays from Intl are «Ceturtd.» and «Piektd.»: too wide for a seven-day strip. The usual calendar forms are one or two letters (B3). */
const LV_WEEKDAY = ['Sv', 'P', 'O', 'T', 'C', 'Pk', 'S'] as const;
export const weekdayShort = (locale: EntryLanguage, key: string) => {
  if (locale === 'lv') { const date = noon(key); if (Number.isFinite(date.getTime())) return LV_WEEKDAY[date.getUTCDay()]; }
  return dayText(locale, key, { weekday: 'short' });
};
export const dayNumber = (key: string) => parseDayKey(key)?.day ?? 0;
export const monthOf = (key: string) => key.slice(0, 7);

/** «10:00» in the display zone, or '' for an entry that has no time of its own (an idea, a material). */
export function entryTime(entry: Pick<CalendarEntry, 'at' | 'timed'>, zone: string, locale: EntryLanguage): string {
  if (!entry.timed) return '';
  const date = new Date(entry.at);
  if (!Number.isFinite(date.getTime())) return '';
  // the same rule as formatInZone (an unknown zone falls back to the device), with a cached formatter
  try { return formatter(tag(locale), { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: zone }).format(date); }
  catch { return formatInZone(date, tag(locale), zone, { hour: '2-digit', minute: '2-digit', hour12: false }); }
}

/** The colour of a brand: the same slug is the same colour on every screen (--brand-dot is the one custom property the style guard allows). */
export const brandStyle = (slug: string): CSSProperties => ({ ['--brand-dot' as string]: slug === 'polar' ? 'rgb(var(--polar))' : slug === 'homestory' ? 'rgb(var(--home))' : `hsl(${brandHue(slug)} 55% 48%)` });

/** Order inside a day: failed → review → generating → scheduled (by time) → approved → draft → published → idea. */
export function sortDay(entries: readonly CalendarEntry[]): CalendarEntry[] {
  return [...entries].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

export function groupByDay(entries: readonly CalendarEntry[], dayOf: (entry: CalendarEntry) => string): Map<string, CalendarEntry[]> {
  const map = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const key = dayOf(entry);
    const list = map.get(key);
    if (list) list.push(entry); else map.set(key, [entry]);
  }
  for (const [key, list] of map) map.set(key, sortDay(list));
  return map;
}

/** The name of a status: one dictionary for the chip, the legend, the day panel and the hint (the same words as the Library). */
export const STATUS_KEY: Record<StatusKey, CalKey> = {
  idea: 'cal.state.idea', generating: 'cal.state.creating', draft: 'cal.state.draft', review: 'cal.state.review',
  approved: 'cal.state.approved', scheduled: 'cal.state.scheduled', published: 'cal.state.published', failed: 'cal.state.failed',
};
/** The short second line of a status: the chip's tooltip and the screen-reader label. «not confirmed» has a longer line in the card (`cal.sub.unconfirmed`). */
export const SUB_KEY: Record<SubKey, CalKey> = { publishing: 'cal.sub.publishing', unconfirmed: 'cal.sub.unconfirmed.short', partial: 'cal.sub.partial', manual: 'cal.sub.manual' };
/** The group title of the day panel for a status. */
export const GROUP_KEY: Record<StatusKey, CalKey> = {
  failed: 'cal.day.group.failed', review: 'cal.day.group.review', generating: 'cal.day.group.generating', scheduled: 'cal.day.group.scheduled',
  approved: 'cal.day.group.approved', draft: 'cal.day.group.draft', published: 'cal.day.group.published', idea: 'cal.day.group.idea',
};
/** What an entry is called: «Не подтверждена» replaces «Не опубликована» for a post the network did not confirm (the colour and the group stay those of a failure). */
/** Round 2: an idea of a proposed plan is «Идея · ждёт одобрения плана» (never «Черновик»). */
export const statusName = (t: (key: CalKey) => string, entry: Pick<CalendarEntry, 'status' | 'sub'> & { proposal?: true }): string =>
  entry.proposal ? t('cal.state.ideaProposal') : entry.sub === 'unconfirmed' ? t(SUB_KEY.unconfirmed) : t(STATUS_KEY[entry.status]);
/** «Опубликована. Опубликована не везде» as one phrase, for a label read aloud. */
export const statusLabel = (t: (key: CalKey) => string, entry: Pick<CalendarEntry, 'status' | 'sub'> & { proposal?: true }): string =>
  entry.sub && entry.sub !== 'unconfirmed' && !entry.proposal ? `${t(STATUS_KEY[entry.status])}. ${t(SUB_KEY[entry.sub])}` : statusName(t, entry);
export const kindKey = (kind: CalendarEntry['kind']): CalKey => (kind === 'idea' || kind === 'threads' ? 'cal.kind.idea' : kind === 'material' ? 'cal.kind.material' : 'cal.kind.post');
export const formatKey = (format: CalendarEntry['format']): CalKey => {
  switch (format) {
    case 'story': return 'cal.format.story';
    case 'photo': case 'post': return 'cal.format.photo';
    case 'reel': return 'cal.format.video';
    case 'threads': return 'cal.format.threads';
    default: return 'cal.format.carousel';
  }
};

/** A cover is only ever our own media path; the client adds the size and nothing else. */
/** Round 6: a picture cover (`/api/files/<key>`); a video cover is `coverVideo`. */
export const coverSrc = (cover?: string): string | undefined => (cover && /^\/api\/files\/[\w./-]{1,200}$/.test(cover) ? cover : undefined);
/** Round 6: a Reels video without a picture: its first frame is the poster (`#t=0.1`). */
export const coverVideo = (cover?: string): string | undefined => (cover && /^video:\/api\/files\/[\w./-]{1,200}$/.test(cover) ? `${cover.slice(6)}#t=0.1` : undefined);

/** Up to three status dots for the compact month and the week strip, the most important first; `more` is how many other statuses the day holds. */
export function dotStatuses(entries: readonly CalendarEntry[]): { shown: StatusKey[]; more: number } {
  const present = new Set(entries.map((entry) => entry.status));
  const ordered = STATUS_ORDER.filter((status) => present.has(status));
  return { shown: ordered.slice(0, 3), more: Math.max(0, ordered.length - 3) };
}

/** Why a day is refused, in words (the same texts the move hook shows after the drop). */
export const verdictKey = (reason: 'NOT_MOVABLE' | 'PAST' | 'TOO_SOON' | 'THREADS_WEEK' | 'BAD_DAY'): CalKey =>
  reason === 'PAST' ? 'cal.move.past' : reason === 'TOO_SOON' ? 'cal.move.soon' : reason === 'THREADS_WEEK' ? 'cal.move.week' : reason === 'BAD_DAY' ? 'cal.move.fail' : 'cal.move.locked';

/** Panel: the business slug as the person reads it. */
export const brandLabel = (slug: string) => (slug === 'polar' ? 'Polar' : slug === 'homestory' ? 'HomeStory' : slug);
