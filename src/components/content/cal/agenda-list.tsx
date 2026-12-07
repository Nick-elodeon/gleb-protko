'use client';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { CalendarChip } from './calendar-chip';
import { EntryMenu } from './entry-menu';
import { fullDay, shortDay } from './calendar-format';
import { WeekStrip } from './week-strip';
import type { ViewCtx } from './view-context';

/** «Список»: a strip of the week and under it the list of days. No grid, no drag: «⋯ → Перенести». */
export function AgendaList({ ctx, days, stripDays, selected, byDay, onPick, onShiftWeek, onMoveEntry }: {
  ctx: ViewCtx; days: readonly string[]; stripDays: readonly string[]; selected: string; byDay: ReadonlyMap<string, readonly CalendarEntry[]>;
  onPick: (day: string) => void; onShiftWeek: (weeks: number) => void; onMoveEntry: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null;
}) {
  const { t, locale } = ctx;
  return <div className="cal-agenda" data-testid="calendar-agenda">
    <WeekStrip ctx={ctx} stripDays={stripDays} selected={selected} byDay={byDay} onPick={onPick} onShiftWeek={onShiftWeek}/>
    <div className="cal-days">
      {days.map((day) => {
        const list = byDay.get(day) ?? [];
        return <section key={day} className="cal-agenda-day" data-cal-day={day} data-today={day === ctx.today ? '' : undefined} data-selected={day === selected ? '' : undefined} aria-label={fullDay(locale, day)}>
          <h3 className="cal-agenda-head"><span>{day === ctx.today ? `${t('cal.cell.today')}, ${shortDay(locale, day)}` : shortDay(locale, day)}</span>{list.length ? <small>{t('cal.agenda.posts', { n: list.length })}</small> : null}</h3>
          {list.length ? <ul className="cal-agenda-list">
            {list.map((entry) => <li key={entry.key} className="cal-agenda-item">
              <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant="row" locale={locale} zone={ctx.zone} day={day}/>
              <EntryMenu ctx={ctx} entry={entry} onMove={onMoveEntry}/>
            </li>)}
          </ul> : ctx.canAdd(day)
            ? <button type="button" className="cal-agenda-empty" onClick={(event) => ctx.addOn(day, event.currentTarget)}>{t('cal.cell.emptyRow')}</button>
            : <p className="cal-agenda-empty" data-static="">{t('cal.cell.free')}</p>}
        </section>;
      })}
    </div>
  </div>;
}
