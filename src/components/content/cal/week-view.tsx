'use client';
import { Plus } from './cal-icons';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { CalendarChip } from './calendar-chip';
import { EntryMenu } from './entry-menu';
import { dayNumber, fullDay, weekdayShort } from './calendar-format';
import { DayExtras } from './cal-extras';
import { useGridKeys, type ViewCtx } from './view-context';

export const WEEK_CARDS = 8;

/** Week: seven columns, cards in time order with a cover, no hour grid. An empty column keeps a dashed ghost and one «Добавить». */
export function WeekView({ ctx, days, byDay }: { ctx: ViewCtx; days: readonly string[]; byDay: ReadonlyMap<string, readonly CalendarEntry[]> }) {
  const { t, locale } = ctx;
  const onKeyDown = useGridKeys(days, ctx.setFocusDay);
  return <div className="cal-card cal-week" role="grid" aria-label={t('cal.weekOf', { date: fullDay(locale, days[0]) })} aria-describedby="cal-shortcuts" onKeyDown={onKeyDown} data-testid="calendar-week">
    <div role="row" className="cal-week-cols">
      {days.map((day) => {
        const list = byDay.get(day) ?? [];
        const shown = list.slice(0, WEEK_CARDS);
        const rest = list.length - shown.length;
        const active = ctx.focusDay === day;
        const date = fullDay(locale, day);
        const label = day === ctx.today ? t('cal.cell.aria.today', { date, n: list.length }) : list.length ? t('cal.cell.aria', { date, n: list.length }) : t('cal.cell.aria.empty', { date });
        return <div key={day} role="gridcell" className="cal-col" data-cal-day={day} data-today={day === ctx.today ? '' : undefined} data-past={day < ctx.today ? '' : undefined}
          data-empty={list.length ? undefined : ''} data-drop={ctx.mover.dropState(day)}>
          <button type="button" className="cal-col-head" data-cal-focus={day} tabIndex={active ? 0 : -1} aria-label={label} title={t('cal.day.open')} onFocus={() => ctx.setFocusDay(day)} onClick={() => ctx.openDayView(day)}>
            <span className="cal-col-dow">{weekdayShort(locale, day)}</span>
            <span className="cal-daynum-n">{dayNumber(day)}</span>
          </button>
          {ctx.canAdd(day) && list.length ? <button type="button" className="cal-add" tabIndex={active ? 0 : -1} aria-label={t('cal.cell.add.aria', { date })} onClick={(event) => ctx.addOn(day, event.currentTarget)}><Plus aria-hidden="true" size={14}/></button> : null}
          <DayExtras ctx={ctx} day={day} slots/>
          <ul className="cal-cards">
            {shown.map((entry) => <li key={entry.key}>
              <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant="card" locale={locale} zone={ctx.zone} day={day} tabIndex={active ? 0 : -1}
                movable={ctx.canDrag(entry)} dragging={ctx.mover.dragging === entry.key} grabbed={ctx.mover.grab?.key === entry.key} handlers={ctx.canDrag(entry) ? ctx.mover.bind(entry) : undefined}
                onEnter={ctx.previewEnter} onLeave={ctx.previewLeave}/>
              <EntryMenu ctx={ctx} entry={entry} onMove={null} showOpen={false} className="cal-icon-btn cal-card-menu" tabIndex={active ? 0 : -1}/>
            </li>)}
          </ul>
          {rest > 0 ? <button type="button" className="cal-more" tabIndex={active ? 0 : -1} aria-label={t('cal.more.aria', { date, n: rest })} onClick={(event) => ctx.openDay(day, event.currentTarget)}>{t('cal.more', { n: rest })}</button> : null}
          {!list.length ? (ctx.canAdd(day)
            ? <button type="button" className="cal-ghost-add" tabIndex={active ? 0 : -1} aria-label={t('cal.cell.add.aria', { date })} onClick={(event) => ctx.addOn(day, event.currentTarget)}><Plus aria-hidden="true" size={14}/>{t('cal.week.ghost')}</button>
            : <span className="cal-ghost-add" data-static="" aria-hidden="true"/>) : null}
        </div>;
      })}
    </div>
  </div>;
}
