import type { CalendarEntry } from '@/lib/content/cal/types';
import type { Translate } from './calendar-chip';

/** The second line of a status in words: for a delivery the network did not confirm, what happened and what to do; else the short name of the sub-status. */
export function subLine(t: Translate, entry: Pick<CalendarEntry, 'sub'>): string | null {
  if (!entry.sub) return null;
  if (entry.sub === 'unconfirmed') return t('cal.sub.unconfirmed');
  return t(entry.sub === 'publishing' ? 'cal.sub.publishing' : entry.sub === 'manual' ? 'cal.sub.manual' : 'cal.sub.partial');
}

/** Why an entry is «not published», in one line with the next step; null when it is not or the server gave no reason. */
export function failureLine(t: Translate, entry: Pick<CalendarEntry, 'status' | 'reason'>): string | null {
  if (entry.status !== 'failed' || !entry.reason) return null;
  return t('cal.tip.failedWhy', { reason: entry.reason });
}
