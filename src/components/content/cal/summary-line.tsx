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
 * Round 3: «Ждут одобрения N» counts the period, exactly as the legend chip; posts of other dates that wait too are «(всего M)».
 * Stage 2 (owner 13.12): the period in words, no unlabeled icons — «Идеи 3 · Ждут одобрения 2 · Запланировано 5 · Вышло 4 · Ошибка 0».
 * Every part is always there (a zero says «nothing waits» as clearly as a number).
 */
export function SummaryLine({ counts, zone }: { counts: PeriodCounts; t?: Translate; /** the time zone note stands on the same line: «… · Время по Риге» */ zone?: string }) {
  const parts: [string, number, string][] = [
    ['ideas', counts.ideas, tl("series.count.ideas")], ['review', counts.review, tl("series.count.review")], ['scheduled', counts.scheduled, tl("series.count.scheduled")],
    ['published', counts.published, tl("series.count.published")], ['failed', counts.failed, tl("series.count.failed")],
  ];
  return <p className="cal-summary" data-testid="calendar-summary" aria-label={tl("series.count.aria")}>
    {parts.map(([key, n, word], index) => <Fragment key={key}>{index ? ' · ' : null}<span data-count={key} data-zero={n ? undefined : ''}>{word} <strong>{n}</strong>
      {/* round 3: the period's number is the legend chip's number; the to-do of other dates is named as such, never mixed in */}
      {/* round 7: «(всего 3)» is a link to those posts — a number a person can click, never one without cards behind it */}
      {key === 'review' && counts.reviewAll !== undefined && counts.reviewAll > n ? <span className="cal-summary-all" data-count="reviewAll"> (<a className="cal-link" href={REVIEW_ALL_HREF} data-testid="calendar-review-all">{tl("series.count.reviewAll", { n: counts.reviewAll })}</a>)</span> : null}</span></Fragment>)}
    {zone ? <span className="cal-zone"> · {zone}</span> : null}
  </p>;
}
