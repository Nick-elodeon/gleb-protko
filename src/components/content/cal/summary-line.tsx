import { Fragment } from 'react';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { Translate } from './calendar-chip';
import { showGroupOf } from '@/lib/content/cal/status';
import { t as tl } from '@/i18n';

/** «<b>3</b> идеи» from the texts: the bold marks are split into elements here, the text is never written as HTML (CAL M8.1). */
export function RichText({ text }: { text: string }) {
  return <>{text.split(/(<b>[^<]*<\/b>)/g).map((part, index) => (part.startsWith('<b>') ? <strong key={index}>{part.slice(3, -4)}</strong> : <Fragment key={index}>{part}</Fragment>))}</>;
}

/** Every post that waits for approval, all dates (the Library filter of awaiting-approval.ts). */
export const REVIEW_ALL_HREF = '/content/library?status=pending_approval';

export type PeriodCounts = { ideas: number; materials: number; posts: number; gaps: number; /** stage 2: the five words of the counters line */ review: number; scheduled: number; published: number; failed: number;
  /** round 3: every post that waits for approval (all dates, chosen brand) — said next to the period's number only when it is larger */ reviewAll?: number };
/**
 * What the period holds, counted on the days it shows. A «gap» is a day that is not past and has no post (not published, scheduled or failed).
 * `inPeriod` limits the count to the days of the month (the grid also shows the neighbour days) or of the week.
 */
export function periodCounts(entries: readonly CalendarEntry[], periodDays: readonly string[], dayOf: (entry: CalendarEntry) => string, today: string): PeriodCounts {
  const inside = new Set(periodDays);
  const postDays = new Set<string>();
  const counts: PeriodCounts = { ideas: 0, materials: 0, posts: 0, gaps: 0, review: 0, scheduled: 0, published: 0, failed: 0 };
  for (const entry of entries) {
    const day = dayOf(entry);
    if (!inside.has(day)) continue;
    if (entry.status === 'review') counts.review += 1;
    else if (entry.status === 'scheduled' || entry.status === 'approved') counts.scheduled += 1;
    else if (entry.status === 'published') counts.published += 1;
    else if (entry.status === 'failed') counts.failed += 1;
    const group = showGroupOf(entry.status);
    if (group === 'ideas') counts.ideas += 1;
    else if (group === 'materials') counts.materials += 1;
    else { counts.posts += 1; postDays.add(day); }
  }
  counts.gaps = periodDays.filter((day) => day >= today && !postDays.has(day)).length;
  return counts;
}

/**
 * Round 9 (tester: «Идеи 3 · Ждут одобрения 6…» and the legend under it said the same twice): the legend chips are THE counts of the
 * period (icon + word + number, also the status filter). This line only says what the legend cannot: the time zone, what «план 18:00»
 * vs «18:00» means, and — when other dates wait too — «Ждут одобрения: всего N» as a link to those posts.
 */
export function SummaryLine({ counts, zone }: { counts: PeriodCounts; t?: Translate; /** the time zone note: «Время по Риге» */ zone?: string }) {
  const more = counts.reviewAll !== undefined && counts.reviewAll > counts.review;
  return <p className="cal-summary" data-testid="calendar-summary">
    {zone ? <span className="cal-zone">{zone}</span> : null}
    <span className="cal-times" data-testid="calendar-times">{zone ? ' · ' : null}{tl("content.cal.legend.times")}</span>
    {/* round 7: «всего 3» is a link to those posts — a number a person can click, never one without cards behind it */}
    {more ? <span className="cal-summary-all" data-count="reviewAll"> · <a className="cal-link" href={REVIEW_ALL_HREF} data-testid="calendar-review-all">{tl("series.count.review")}: {tl("series.count.reviewAll", { n: counts.reviewAll! })}</a></span> : null}
  </p>;
}
