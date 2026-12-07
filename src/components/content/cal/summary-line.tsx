import { Fragment } from 'react';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { Translate } from './calendar-chip';
import { showGroupOf } from '@/lib/content/cal/status';

/** «<b>3</b> идеи» from the texts: the bold marks are split into elements here, the text is never written as HTML (CAL M8.1). */
export function RichText({ text }: { text: string }) {
  return <>{text.split(/(<b>[^<]*<\/b>)/g).map((part, index) => (part.startsWith('<b>') ? <strong key={index}>{part.slice(3, -4)}</strong> : <Fragment key={index}>{part}</Fragment>))}</>;
}

export type PeriodCounts = { ideas: number; materials: number; posts: number; gaps: number };
/**
 * What the period holds, counted on the days it shows. A «gap» is a day that is not past and has no post (not published, scheduled or failed).
 * `inPeriod` limits the count to the days of the month (the grid also shows the neighbour days) or of the week.
 */
export function periodCounts(entries: readonly CalendarEntry[], periodDays: readonly string[], dayOf: (entry: CalendarEntry) => string, today: string): PeriodCounts {
  const inside = new Set(periodDays);
  const postDays = new Set<string>();
  const counts: PeriodCounts = { ideas: 0, materials: 0, posts: 0, gaps: 0 };
  for (const entry of entries) {
    const day = dayOf(entry);
    if (!inside.has(day)) continue;
    const group = showGroupOf(entry.status);
    if (group === 'ideas') counts.ideas += 1;
    else if (group === 'materials') counts.materials += 1;
    else { counts.posts += 1; postDays.add(day); }
  }
  counts.gaps = periodDays.filter((day) => day >= today && !postDays.has(day)).length;
  return counts;
}

/** «12 идей · 5 материалов · 7 публикаций · 4 дня без постов» — one line, zero parts left out. */
export function SummaryLine({ counts, t, zone }: { counts: PeriodCounts; t: Translate; /** the time zone note stands on the same line: «… · Время по Риге» */ zone?: string }) {
  const parts: string[] = [];
  if (counts.ideas) parts.push(t('cal.sum.ideas', { n: counts.ideas }));
  if (counts.materials) parts.push(t('cal.sum.materials', { n: counts.materials }));
  if (counts.posts) parts.push(t('cal.sum.posts', { n: counts.posts }));
  if (parts.length && counts.gaps) parts.push(t('cal.sum.gaps', { n: counts.gaps }));
  return <p className="cal-summary" data-testid="calendar-summary">{parts.length ? parts.map((part, index) => <Fragment key={index}>{index ? ' · ' : null}<RichText text={part}/></Fragment>) : t('cal.sum.empty')}{zone ? <span className="cal-zone"> · {zone}</span> : null}</p>;
}
