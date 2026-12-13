import type { CalendarEntry } from './types';
import { realiseHref, type RealiseFormat } from '../d/realise-pure';

export type EntryLinkOptions = {
  /** The person may create in this entry's business (writes the plan, makes materials). Without it every idea opens the plan read-only. */
  canCreate: boolean;
  /** The calendar address to come back to; the panel's pages do not read it yet, so it is not added to the address. */
  returnTo?: string;
};
type LinkEntry = Pick<CalendarEntry, 'kind' | 'state' | 'format' | 'brand' | 'ideaId' | 'contentId' | 'assetId' | 'genre' | 'threads'>;

const query = (pairs: Array<[string, string | undefined]>) => {
  const out = new URLSearchParams();
  for (const [name, value] of pairs) if (value) out.set(name, value);
  const text = out.toString();
  return text ? `?${text}` : '';
};

/** The format the «Новый пост» screen starts with for an idea entry (the realise screen takes carousel / story / post / reel). */
const realiseFormat = (format: LinkEntry['format']): RealiseFormat | null => (format === 'carousel' || format === 'story' || format === 'post' || format === 'reel' ? format : null);

/**
 * Where an entry opens. One rule for the chip, the day panel and quick add. Built with URLSearchParams so a title can never add a parameter of its own.
 * Round 2 (13.12): a plan idea the person may create from opens straight on the «Новый пост» screen (/content/plan/realise/<id>) —
 * «Сделать пост» used to land on /content/plan?idea=… on another week; without the right to create, the plan window (read-only).
 * A post opens its own page.
 */
export function entryHref(entry: LinkEntry, options: EntryLinkOptions): string {
  if (entry.kind === 'idea') {
    if (options.canCreate && entry.ideaId) return realiseHref(entry.ideaId, realiseFormat(entry.format));
    return `/content/plan${query([['idea', entry.ideaId]])}`;
  }
  if (entry.kind === 'threads' || entry.format === 'threads') return entry.ideaId ? `/content/plan${query([['idea', entry.ideaId]])}` : '/content/threads';
  if (entry.contentId) return `/content/posts/${encodeURIComponent(entry.contentId)}`;
  return '/content/plan';
}

/** Round 3: the glossary order everywhere — «Reels · Карусель · Фото · Сторис» (then Threads). */
export const MAKE_AS = ['reel', 'carousel', 'post', 'story', 'threads'] as const;
export type MakeAs = (typeof MAKE_AS)[number];

/** True when «Сделать как» applies: an ordinary plan idea that the person may create from (a Threads text and a post already are what they are). */
export const canMakeAs = (entry: Pick<CalendarEntry, 'kind' | 'ideaId'>, options: Pick<EntryLinkOptions, 'canCreate'>): boolean => entry.kind === 'idea' && !!entry.ideaId && options.canCreate;

/** The idea of this entry made as a format: the ONE «Реализовать» screen (idea, business, day, text already set; only the media are picked). Threads: the plan window, which holds the Threads text button. */
export function makeAsHref(entry: LinkEntry, target: MakeAs, _options: EntryLinkOptions): string {
  if (!entry.ideaId) return '/content/plan';
  if (target === 'threads') return `/content/plan${query([['idea', entry.ideaId], ['make', 'threads']])}`;
  return realiseHref(entry.ideaId, target);
}

/**
 * The main button of an entry (the card, «Создать сейчас»): a plan idea the person may create from opens the studio with that idea
 * and its format («Сделать карусель» makes a carousel), a Threads idea opens the plan window with its Threads text; everything else opens what it is.
 */
export function mainHref(entry: LinkEntry, options: EntryLinkOptions): string {
  if (canMakeAs(entry, options)) {
    const target = (MAKE_AS as readonly string[]).includes(entry.format) ? (entry.format as MakeAs) : null;
    if (target) return makeAsHref(entry, target, options);
  }
  return entryHref(entry, options);
}

/** «Открыть в Плане»: the plan page with this entry's idea chosen; null for an entry that has no plan idea behind it. */
export function planHref(entry: Pick<CalendarEntry, 'kind' | 'brand' | 'ideaId'>): string | null {
  if (!entry.ideaId) return null;
  return `/content/plan${query([['idea', entry.ideaId]])}`;
}
