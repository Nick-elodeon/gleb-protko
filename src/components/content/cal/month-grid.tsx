'use client';
import { Plus } from './cal-icons';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { CalendarChip, StatusDots } from './calendar-chip';
import { dayNumber, fullDay, monthOf, monthTitle, verdictKey, weekdayShort } from './calendar-format';
import { DayExtras } from './cal-extras';
import { useGridKeys, type ViewCtx } from './view-context';

export const MONTH_CHIPS = 3;

/** Month 7×6 from Monday: one card, hairlines between days, at most three chips a day and «ещё N» for the rest. */
export function MonthGrid({ ctx, days, month, byDay }: { ctx: ViewCtx; days: readonly string[]; month: string; byDay: ReadonlyMap<string, readonly CalendarEntry[]> }) {
  const { t, locale } = ctx;
  const onKeyDown = useGridKeys(days, ctx.setFocusDay);
  const rows = Array.from({ length: Math.ceil(days.length / 7) }, (_, index) => days.slice(index * 7, index * 7 + 7));
  return <div className="cal-card cal-month" role="grid" aria-label={t('cal.a11y.grid', { month: monthTitle(locale, `${month}-01`) })} aria-describedby="cal-shortcuts" onKeyDown={onKeyDown} data-testid="calendar-month">
    <div role="row" className="cal-dow">
      {days.slice(0, 7).map((day) => <span key={day} role="columnheader" className="cal-dow-cell">{weekdayShort(locale, day)}</span>)}
    </div>
    {rows.map((row) => <div role="row" className="cal-row" key={row[0]}>
      {row.map((day) => {
        const list = byDay.get(day) ?? [];
        const active = ctx.focusDay === day;
        const shown = list.slice(0, MONTH_CHIPS);
        const rest = list.length - shown.length;
        const date = fullDay(locale, day);
        const label = day === ctx.today ? t('cal.cell.aria.today', { date, n: list.length }) : list.length ? t('cal.cell.aria', { date, n: list.length }) : t('cal.cell.aria.empty', { date });
        return <div key={day} role="gridcell" className="cal-cell" data-cal-day={day} data-out={monthOf(day) !== month ? '' : undefined} data-today={day === ctx.today ? '' : undefined}
          data-past={day < ctx.today ? '' : undefined} data-empty={list.length ? undefined : ''} data-drop={ctx.mover.dropState(day)} aria-current={day === ctx.today ? 'date' : undefined}>
          <button type="button" className="cal-daynum" data-cal-focus={day} tabIndex={active ? 0 : -1} aria-label={label}
            title={t('cal.day.open')} onFocus={() => ctx.setFocusDay(day)} onClick={() => ctx.openDayView(day)}>
            <span className="cal-daynum-n">{dayNumber(day)}</span>
          </button>
          {ctx.canAdd(day) ? <button type="button" className="cal-add" tabIndex={active ? 0 : -1} aria-label={t('cal.cell.add.aria', { date })} onClick={(event) => ctx.addOn(day, event.currentTarget)}><Plus aria-hidden="true" size={14}/></button> : null}
          <DayExtras ctx={ctx} day={day}/>
          <ul className="cal-chips">
            {shown.map((entry) => <li key={entry.key}>
              <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant="chip" locale={locale} zone={ctx.zone} day={day} tabIndex={active ? 0 : -1}
                movable={ctx.canDrag(entry)} dragging={ctx.mover.dragging === entry.key} grabbed={ctx.mover.grab?.key === entry.key} handlers={ctx.canDrag(entry) ? ctx.mover.bind(entry) : undefined}
                onEnter={ctx.previewEnter} onLeave={ctx.previewLeave}/>
            </li>)}
          </ul>
          {rest > 0 ? <button type="button" className="cal-more" tabIndex={active ? 0 : -1} aria-label={t('cal.more.aria', { date, n: rest })} onClick={(event) => ctx.openDay(day, event.currentTarget)}>{t('cal.more', { n: rest })}</button> : null}
          {list.length ? <StatusDots entries={list} className="cal-dots"/> : null}
          {dropWhy(ctx, day)}
        </div>;
      })}
    </div>)}
  </div>;
}

/** A refused day says why inside the cell, as text, while a drag or a held chip is over it. */
function dropWhy(ctx: ViewCtx, day: string) {
  const state = ctx.mover.dropState(day);
  if (state !== 'no') return null;
  const verdict = ctx.mover.drag?.overDay === day ? ctx.mover.drag.verdict : ctx.mover.grab?.verdict;
  return verdict && !verdict.ok ? <span className="cal-cell-why" role="status">{ctx.t(verdictKey(verdict.reason))}</span> : null;
}
