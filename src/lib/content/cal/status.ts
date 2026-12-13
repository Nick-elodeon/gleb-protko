import type { CalendarEntry, CalendarState } from './types';

/**
 * CAL-2 Z1: eight statuses, one dictionary for the chip, the legend, the filter, the day panel and the card (the names live in copy.ts,
 * the same words as the Library and Publications). Pure: the server sets `status` and `sub` on every entry from the same function the tests run.
 */
export type StatusKey = 'idea' | 'generating' | 'draft' | 'review' | 'approved' | 'scheduled' | 'published' | 'failed';
/** A second line under the status, never a status of its own. (`client` joins them with the client-review chips.) */
export type SubKey = 'publishing' | 'unconfirmed' | 'partial' | 'manual';

/** What needs a decision stands first, then what is moving, then what is done: failed → review → generating → scheduled → approved → draft → published → idea. */
export const STATUS_ORDER: readonly StatusKey[] = ['failed', 'review', 'generating', 'scheduled', 'approved', 'draft', 'published', 'idea'];
export const STATUSES: readonly StatusKey[] = ['idea', 'generating', 'draft', 'review', 'approved', 'scheduled', 'published', 'failed'];

type StatusInput = Pick<CalendarEntry, 'state'> & { manual?: true };

/**
 * An unconfirmed delivery (UNKNOWN) is written once and never changes: nothing checks it later, a resend is refused. So it goes straight to the
 * group that needs a person («failed»: its colour, its shape, the legend and the filter count it there) and is named «Не подтверждена» by its sub line.
 */
const STATE_STATUS: Record<CalendarState, StatusKey> = {
  idea: 'idea', draft: 'draft', generating: 'generating', review: 'review', approved: 'approved',
  scheduled: 'scheduled', publishing: 'scheduled', planned: 'scheduled', published: 'published', partial: 'failed', failed: 'failed', uncertain: 'failed',
};

/** Exactly one of the eight for any entry, from the state alone: no clock, no window. */
export function statusOf(entry: StatusInput): StatusKey {
  return STATE_STATUS[entry.state];
}

export function subOf(entry: StatusInput): SubKey | undefined {
  if (entry.state === 'publishing') return 'publishing';
  if (entry.state === 'partial') return 'partial';
  if (entry.state === 'uncertain') return 'unconfirmed';
  if (entry.manual) return 'manual';
  return undefined;
}

/** What the old «show» filter of the address keeps (`show=ideas|materials|posts`): ideas; the things still being made; the things that are or were published. */
export type ShowGroup = 'ideas' | 'materials' | 'posts';
export const showGroupOf = (status: StatusKey): ShowGroup => (status === 'idea' ? 'ideas' : status === 'scheduled' || status === 'published' || status === 'failed' ? 'posts' : 'materials');
