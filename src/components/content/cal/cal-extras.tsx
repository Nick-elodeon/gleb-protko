'use client';
import Link from 'next/link';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { t } from '@/i18n';
import { audienceOf } from '@/lib/content/plan-list';
import { audienceLabel as audienceWord } from '@/components/content/audience';
import { IdeaScoreMini } from '@/components/content/ie/idea-score-bars';
import type { ViewCtx } from './view-context';

/** Panel: holiday pills of a day (link to the season tab) and, when `slots`, the brand's free posting slots as links to a new post at that time. */
export function DayExtras({ ctx, day, slots = false }: { ctx: ViewCtx; day: string; slots?: boolean }) {
  const occasions = ctx.occasionsOn(day);
  const free = slots && day >= ctx.today ? ctx.slotsOn(day) : [];
  if (!occasions.length && !free.length) return null;
  return <>
    {occasions.map((o) => <Link key={o.id} href="/content/trends?tab=season" className="cal-occasion" title={o.name} prefetch={false}>{o.name}</Link>)}
    {/* round 2: a free slot is a light «+ свободно 18:00», never a dashed plate that reads as a post; the brand is in the hint */}
    {free.map((s) => <Link key={`${s.time}${s.format}${s.business}`} href={`/content/studio?new=1&at=${day}T${s.time}&format=${s.format}&biz=${s.business}`} className="cal-slot" data-slot="free"
      title={`${t("content.planCal.freeSlot")} · ${s.business === 'polar' ? 'Polar' : 'HomeStory'}`} prefetch={false}>{t("content.cal.slotFree", { time: s.time })}</Link>)}
  </>;
}

/** Panel: what the plan card adds to a calendar entry: «needs montage / needs fix» label, the three idea scores and who the idea is for.
 * «Разобрать идею / заново» lives in the card's «⋯» (round 2). */
export function EntryExtras({ entry }: { entry: CalendarEntry }) {
  const flag = entry.flag === 'needs_montage' ? t("content.reelState.title") : entry.flag === 'needs_fix' ? t("content.planBoard.postNeedsFix") : null;
  if (!flag && !entry.ie) return null;
  return <div className="cal-extra" data-testid="calendar-entry-extras">
    {flag ? <p className="cal-extra-flag" role="status">{flag}</p> : null}
    {/* round 4: the bars carry their names and numbers; «Для кого: новые / сравнивают / готовы купить» instead of the funnel term */}
    {entry.ie ? <><IdeaScoreMini ie={entry.ie} labeled/>{audienceOf(entry.ie.analysis.awareness) ? <p className="cal-awareness">{t("content.audience.line", { who: audienceWord(audienceOf(entry.ie.analysis.awareness)!) })}</p> : null}</> : null}
  </div>;
}
