'use client';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { clock, isBestHour, isBestStart, minutesOfDay, phoneRows } from '@/lib/content/cal/day-layout';
import { CalendarChip } from './calendar-chip';
import { fullDay } from './calendar-format';
import { EntryMenu } from './entry-menu';
import { useNow } from './use-now';
import type { ViewCtx } from './view-context';

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The day on a phone (design 3.2): a list, not a grid. Hours 08–22 always, an empty stretch outside them is one folded row, the entries of an hour stand in a column,
 * the «now» line sits between them by time. No drag by touch: «⋯ → Перенести» moves an entry.
 */
export function DayRows({ ctx, day, entries, selectedKey, onSelect, onMoveEntry }: {
  ctx: ViewCtx; day: string; entries: readonly CalendarEntry[]; selectedKey: string | null;
  onSelect: (entry: CalendarEntry, el: HTMLElement | null) => void;
  onMoveEntry: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null;
}) {
  const { t, zone } = ctx;
  const now = useNow(ctx.nowMs);
  const nowMin = day === ctx.today ? minutesOfDay(new Date(now).toISOString(), zone) : null;
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const timed = useMemo(() => entries.map((entry) => ({ entry, minutes: minutesOfDay(entry.at, zone) })).sort((a, b) => a.minutes - b.minutes || a.entry.key.localeCompare(b.entry.key)), [entries, zone]);
  const rows = useMemo(() => {
    const busy = new Set(timed.map((item) => Math.floor(item.minutes / 60)));
    if (nowMin !== null) busy.add(Math.floor(nowMin / 60));
    return phoneRows(busy);
  }, [timed, nowMin]);

  const hourRow = (hour: number) => {
    const list = timed.filter((item) => Math.floor(item.minutes / 60) === hour);
    const children: ReactNode[] = [];
    let nowDrawn = nowMin === null || Math.floor(nowMin / 60) !== hour;
    const nowLine = <div key="now" className="cal-dayrow-now"><span>{clock(nowMin ?? 0)}</span><span className="cal-sr">{t('cal.day.now', { time: clock(nowMin ?? 0) })}</span></div>;
    for (const item of list) {
      if (!nowDrawn && nowMin !== null && nowMin < item.minutes) { children.push(nowLine); nowDrawn = true; }
      children.push(<div key={item.entry.key} className="cal-dayrow-entry" data-selected={selectedKey === item.entry.key ? '' : undefined}>
        <CalendarChip entry={item.entry} href={ctx.hrefFor(item.entry)} variant="row" locale={ctx.locale} zone={zone} day={day}
          handlers={{ onClick: (event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); onSelect(item.entry, event.currentTarget); } }}/>
        <EntryMenu ctx={ctx} entry={item.entry} onMove={onMoveEntry}/>
      </div>);
    }
    if (!nowDrawn) children.push(nowLine);
    if (!list.length) children.push(ctx.canAdd(day)
      ? <button key="add" type="button" className="cal-dayrow-add" aria-label={t('cal.day.slot.add', { date: fullDay(ctx.locale, day), time: clock(hour * 60) })} onClick={(event) => ctx.addOn(day, event.currentTarget, hour * 60)}>+</button>
      : <span key="free" className="cal-dayrow-free"/>);
    return <section key={`h${hour}`} className="cal-dayrow" data-hour={hour} data-best={isBestHour(hour) ? '' : undefined}>
      <span className="cal-dayrow-label">{pad(hour)}</span>
      <div className="cal-dayrow-body">
        {isBestStart(hour) ? <span className="cal-dayrow-best">{t('cal.day.best.short')}</span> : null}
        {children}
      </div>
    </section>;
  };

  return <div className="cal-dayrows" data-testid="calendar-day-rows">
    {rows.map((row) => {
      if (row.kind === 'hour') return hourRow(row.hour);
      const id = `${row.from}-${row.to}`;
      const range = { from: pad(row.from), to: pad(row.to) };
      if (opened.has(id)) return <Fragment key={id}>{Array.from({ length: row.to - row.from }, (_, index) => hourRow(row.from + index))}</Fragment>;
      return <button key={id} type="button" className="cal-dayrow-gap" aria-expanded="false" aria-label={t('cal.day.gap.open', range)}
        onClick={() => setOpened((current) => new Set(current).add(id))}>{t('cal.day.gap', range)}</button>;
    })}
  </div>;
}
