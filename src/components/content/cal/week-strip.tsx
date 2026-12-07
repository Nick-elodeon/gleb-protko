'use client';
import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { addDays } from '@/lib/content/cal/range';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { StatusDots } from './calendar-chip';
import { dayNumber, dotStatuses, fullDay, weekdayShort } from './calendar-format';
import type { ViewCtx } from './view-context';

export const SWIPE_PX = 48;

/** The days of the strip: the Monday-to-Sunday week that holds the selected day. */
export const stripOf = (monday: string): string[] => Array.from({ length: 7 }, (_, index) => addDays(monday, index));

/** Phone: a strip of the week (seven 44×52 buttons, a swipe turns the week). The dots show the days that are loaded (the «День» view loads one day). */
export function WeekStrip({ ctx, stripDays, selected, byDay, onPick, onShiftWeek }: {
  ctx: ViewCtx; stripDays: readonly string[]; selected: string; byDay: ReadonlyMap<string, readonly CalendarEntry[]>;
  onPick: (day: string) => void; onShiftWeek: (weeks: number) => void;
}) {
  const { t, locale } = ctx;
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const down = (event: ReactPointerEvent<HTMLElement>) => { swipe.current = { x: event.clientX, y: event.clientY }; };
  const up = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipe.current; swipe.current = null;
    if (!start) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) onShiftWeek(dx < 0 ? 1 : -1);
  };
  return <div className="cal-strip" role="group" aria-label={t('cal.a11y.weekstrip')} onPointerDown={down} onPointerUp={up} onPointerCancel={() => { swipe.current = null; }}>
    <button type="button" className="cal-strip-step" aria-label={t('cal.prev.week')} onClick={() => onShiftWeek(-1)}>‹</button>
    <div className="cal-strip-days">
      {stripDays.map((day) => {
        const dots = dotStatuses(byDay.get(day) ?? []).shown;
        return <button type="button" key={day} className="cal-strip-day" data-today={day === ctx.today ? '' : undefined} data-selected={day === selected ? '' : undefined} aria-pressed={day === selected}
          aria-label={`${t('cal.a11y.day.select', { date: fullDay(locale, day) })}${dots.length ? `. ${t('cal.a11y.day.dots', { n: dots.length })}` : ''}`} onClick={() => onPick(day)}>
          <span className="cal-strip-dow">{weekdayShort(locale, day)}</span>
          <span className="cal-strip-n">{dayNumber(day)}</span>
          <StatusDots entries={byDay.get(day) ?? []} className="cal-strip-dots"/>
        </button>;
      })}
    </div>
    <button type="button" className="cal-strip-step" aria-label={t('cal.next.week')} onClick={() => onShiftWeek(1)}>›</button>
  </div>;
}
