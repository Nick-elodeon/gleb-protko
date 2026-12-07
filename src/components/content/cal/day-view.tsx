'use client';
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { canMove, wallTimeOnDay, type MoveVerdict } from '@/lib/content/cal/range';
import { STEP_MIN, clock, minutesAt, minutesOfDay, snap } from '@/lib/content/cal/day-layout';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { CalendarChip } from './calendar-chip';
import { DRAG_THRESHOLD_PX } from './calendar-dnd';
import { fullDay, verdictKey } from './calendar-format';
import { DayRows } from './day-rows';
import { DayTimeline } from './day-timeline';
import { EntryCard, EntryPanel } from './entry-card';
import { WeekStrip } from './week-strip';
import type { ViewCtx } from './view-context';

/** The right column needs this much width in the page; below it the card opens as a side panel. */
export const WIDE_PX = 1100;
/** An idea of «На день» that the keyboard has picked up: where on the ribbon it would stand, and whether that time is allowed. */
export type Placing = { entry: CalendarEntry; minutes: number; verdict: MoveVerdict };
/** Where a picked-up idea first stands: the next quarter after «now» + 1 hour on today, 08:00 on any other day. */
export function startMinutes(options: { today: boolean; nowMin: number | null }): number {
  if (options.today && options.nowMin !== null) return snap(Math.ceil((options.nowMin + 60) / STEP_MIN) * STEP_MIN);
  return 8 * 60;
}

/** On a phone «На день» shows this many entries before «ещё N». */
export const PHONE_STRIP_ROWS = 4;

function useWide(root: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setWide(el.getBoundingClientRect().width >= WIDE_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);
  return wide;
}

/** «На день»: the entries that have no time of day (ideas, materials). One row by default; «ещё N» opens the rest in place. */
function DayStrip({ ctx, day, entries, phone, selectedKey, onSelect, onDropAt, placing, onPlacing }: {
  ctx: ViewCtx; day: string; entries: readonly CalendarEntry[]; phone: boolean; selectedKey: string | null; onSelect: (entry: CalendarEntry, el: HTMLElement | null) => void;
  placing: Placing | null; onPlacing: (next: Placing | null) => void;
  /** null: nothing may be put on an hour (a viewer, a phone) */
  onDropAt: ((entry: CalendarEntry, minutes: number) => void) | null;
}) {
  const { t, locale, zone } = ctx;
  const [open, setOpen] = useState(false);
  const [rowHidden, setRowHidden] = useState(0);
  /** The measured height of the first row of chips (null until measured): the folded strip is exactly one row, whatever the font or a progress bar makes of a chip. */
  const [rowPx, setRowPx] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || phone) return;
    const measure = () => {
      const kids = Array.from(el.children) as HTMLElement[];
      const first = kids[0]?.offsetTop ?? 0;
      setRowHidden(kids.filter((kid) => kid.offsetTop > first + 2).length);
      const firstRow = kids.filter((kid) => kid.offsetTop <= first + 2);
      setRowPx(firstRow.length ? Math.ceil(Math.max(...firstRow.map((kid) => kid.offsetHeight))) : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const kid of Array.from(el.children)) observer.observe(kid);
    return () => observer.disconnect();
  }, [entries, phone]);

  // A chip of the strip is dragged onto the ribbon: the hour under the pointer (steps of 15 minutes) is its time; a refused time says why and nothing is saved.
  const press = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);
  const [drag, setDrag] = useState<{ key: string; x: number; y: number; over: { minutes: number; verdict: MoveVerdict } | null } | null>(null);
  const movable = (entry: CalendarEntry) => !!onDropAt && !phone && entry.move === 'idea' && !entry.threads && ctx.canDrag(entry);
  const overRibbon = (entry: CalendarEntry, x: number, y: number) => {
    const ribbon = list.current?.closest('.cal-dayview')?.querySelector<HTMLElement>('[data-testid="calendar-day-timeline"]');
    if (!ribbon) return null;
    const rect = ribbon.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    const minutes = snap(minutesAt(y - rect.top + ribbon.scrollTop));
    return { minutes, verdict: canMove(entry, day, { now: new Date(ctx.nowMs()), zone, at: wallTimeOnDay(day, minutes, zone) }) };
  };
  const onDown = (entry: CalendarEntry) => (event: PointerEvent<HTMLElement>) => {
    if (!movable(entry) || event.button !== 0 || event.pointerType === 'touch') return;
    press.current = { key: entry.key, x: event.clientX, y: event.clientY, moved: false };
  };
  const onMove = (entry: CalendarEntry) => (event: PointerEvent<HTMLElement>) => {
    const start = press.current;
    if (!start || start.key !== entry.key) return;
    if (!start.moved) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      start.moved = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setDrag({ key: entry.key, x: event.clientX, y: event.clientY, over: overRibbon(entry, event.clientX, event.clientY) });
  };
  const onUp = (entry: CalendarEntry) => (event: PointerEvent<HTMLElement>) => {
    const start = press.current;
    press.current = null;
    if (!start?.moved) return;
    justDragged.current = true;
    setTimeout(() => { justDragged.current = false; }, 0);
    setDrag(null);
    const over = overRibbon(entry, event.clientX, event.clientY);
    if (over?.verdict.ok) onDropAt?.(entry, over.minutes);
  };
  const onCancel = () => { press.current = null; setDrag(null); };

  // The keyboard way: Space picks the idea up and puts it on the ribbon, Up/Down move it by 15 minutes, Enter saves the time, Esc leaves it where it was.
  const [say, setSay] = useState('');
  const judge = (entry: CalendarEntry, minutes: number): MoveVerdict => canMove(entry, day, { now: new Date(ctx.nowMs()), zone, at: wallTimeOnDay(day, minutes, zone) });
  const onKeys = (entry: CalendarEntry) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (placing?.entry.key === entry.key) {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const minutes = snap(placing.minutes + (event.key === 'ArrowUp' ? -STEP_MIN : STEP_MIN));
        const verdict = judge(entry, minutes);
        onPlacing({ entry, minutes, verdict });
        setSay(`${t('cal.day.kb.over', { title: entry.title, date: fullDay(locale, day), time: clock(minutes) })}${verdict.ok ? '' : `. ${t(verdictKey(verdict.reason))}`}`);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (placing.verdict.ok) {
          onDropAt?.(entry, placing.minutes);
          setSay(t('cal.day.kb.drop', { title: entry.title, date: fullDay(locale, day), time: clock(placing.minutes) }));
          onPlacing(null);
        } else setSay(t(verdictKey(placing.verdict.reason)));
      } else if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        onPlacing(null);
        setSay(t('cal.day.kb.cancel', { title: entry.title }));
      }
      return;
    }
    if (event.key === ' ' && movable(entry)) {
      event.preventDefault();
      const nowMin = day === ctx.today ? minutesOfDay(new Date(ctx.nowMs()).toISOString(), zone) : null;
      const minutes = startMinutes({ today: day === ctx.today, nowMin });
      onPlacing({ entry, minutes, verdict: judge(entry, minutes) });
      setSay(t('cal.day.kb.place', { title: entry.title, time: clock(minutes) }));
    }
  };
  const hidden = phone ? Math.max(0, entries.length - PHONE_STRIP_ROWS) : rowHidden;
  const shown = phone && !open ? entries.slice(0, PHONE_STRIP_ROWS) : entries;
  return <section className="cal-day-strip" aria-label={t('cal.day.strip', { n: entries.length })} data-testid="calendar-day-strip" data-open={open ? '' : undefined}>
    <header className="cal-day-strip-head">
      <h3>{t('cal.day.strip', { n: entries.length })}</h3>
      {hidden > 0 || open ? <button type="button" className="cal-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('cal.day.strip.less') : t('cal.more', { n: hidden })}</button> : null}
    </header>
    <ul ref={list} className="cal-day-strip-items" data-collapsed={!open && !phone ? '' : undefined} style={!open && !phone && rowPx ? { maxHeight: rowPx + 4 } : undefined}>
      {shown.map((entry) => <li key={entry.key} data-selected={selectedKey === entry.key ? '' : undefined} data-dragging={drag?.key === entry.key ? '' : undefined}
        onPointerDown={onDown(entry)} onPointerMove={onMove(entry)} onPointerUp={onUp(entry)} onPointerCancel={onCancel} onKeyDown={onKeys(entry)}
        onBlur={(event) => { if (placing?.entry.key === entry.key && !event.currentTarget.contains(event.relatedTarget as Node | null)) onPlacing(null); }}>
        <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant={phone ? 'row' : 'chip'} locale={locale} zone={zone} day={day} dragging={drag?.key === entry.key} movable={movable(entry)} grabbed={placing?.entry.key === entry.key}
          handlers={{ onClick: (event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); if (!justDragged.current) onSelect(entry, event.currentTarget); } }}/>
      </li>)}
    </ul>
    <p className="cal-sr" role="status" aria-live="polite">{say}</p>
    {/* in <body>: .cal-page is a size container (T5), and a container is the containing block of a fixed child, so the time would stand off the pointer */}
    {drag ? createPortal(<span className="cal-day-ghost" data-refused={drag.over && !drag.over.verdict.ok ? '' : undefined} style={{ left: drag.x + 14, top: drag.y + 14 }} aria-hidden="true">
      {drag.over ? `${clock(drag.over.minutes)}${drag.over.verdict.ok ? '' : ` · ${t(verdictKey(drag.over.verdict.reason))}`}` : t('cal.day.ghost.hint')}
    </span>, document.body) : null}
  </section>;
}

/**
 * The «День» view: «На день» for what has no time, the hourly ribbon (a list of hours on a phone), and the card of the chosen entry:
 * a column on the right when the page is wide enough, a side panel (a full-screen sheet on a phone) when it is not.
 */
export function DayView({ ctx, day, entries, phone, readOnly, stripDays, byDay, onPickDay, onShiftWeek, onMoveEntry, onMoveAt }: {
  ctx: ViewCtx; day: string; entries: readonly CalendarEntry[]; phone: boolean; readOnly: boolean;
  stripDays: readonly string[]; byDay: ReadonlyMap<string, readonly CalendarEntry[]>;
  onPickDay: (day: string) => void; onShiftWeek: (weeks: number) => void;
  onMoveEntry: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null;
  onMoveAt: (entry: CalendarEntry, day: string, minutes: number) => void;
}) {
  const { t } = ctx;
  const root = useRef<HTMLDivElement>(null);
  const wide = useWide(root) && !phone;
  const [selected, setSelected] = useState<{ day: string; key: string; trigger: HTMLElement | null } | null>(null);
  const [picked, setPicked] = useState<Placing | null>(null);
  const timed = useMemo(() => entries.filter((entry) => entry.timed), [entries]);
  const untimed = useMemo(() => entries.filter((entry) => !entry.timed), [entries]);
  // a picked-up idea stops being «picked» once it has a time or the day changes
  const placing = picked && untimed.some((entry) => entry.key === picked.entry.key) ? picked : null;
  const selectedKey = selected?.day === day ? selected.key : null;
  const chosen = selectedKey ? entries.find((entry) => entry.key === selectedKey) ?? null : null;
  const shownOnCard = chosen ?? (selectedKey ? null : wide ? timed[0] ?? untimed[0] ?? null : null);
  const select = (entry: CalendarEntry, trigger: HTMLElement | null) => setSelected({ day, key: entry.key, trigger });
  const past = day < ctx.today;
  const empty = entries.length === 0;
  const canWrite = !readOnly;
  return <div ref={root} className="cal-dayview" data-testid="calendar-day-view" data-phone={phone ? '' : undefined} data-wide={wide ? '' : undefined}>
    {phone ? <WeekStrip ctx={ctx} stripDays={stripDays} selected={day} byDay={byDay} onPick={onPickDay} onShiftWeek={onShiftWeek}/> : null}
    <div className="cal-day-grid">
      <div className="cal-day-main">
        {empty ? <div className="cal-day-empty" data-testid="calendar-day-empty">
          <p>{past ? t('cal.day.none.past') : t('cal.day.none.future')}</p>
          {!past && ctx.canAdd(day) ? <button type="button" className="cal-btn cal-btn-primary" onClick={(event) => ctx.addOn(day, event.currentTarget)}>{t('cal.empty.secondary')}</button> : null}
        </div> : null}
        {untimed.length ? <DayStrip ctx={ctx} day={day} entries={untimed} phone={phone} selectedKey={selectedKey} onSelect={select} onDropAt={canWrite ? (entry, minutes) => onMoveAt(entry, day, minutes) : null} placing={placing} onPlacing={setPicked}/> : null}
        {phone
          ? <DayRows ctx={ctx} day={day} entries={timed} selectedKey={selectedKey} onSelect={select} onMoveEntry={onMoveEntry}/>
          : <DayTimeline ctx={ctx} day={day} entries={timed} selectedKey={selectedKey ?? shownOnCard?.key ?? null} onSelect={select} onMoveAt={canWrite ? onMoveAt : null} placing={placing}/>}
      </div>
      {wide ? <aside className="cal-day-side" aria-label={t('cal.card.label')}>
        <EntryCard ctx={ctx} entry={shownOnCard} day={day} gone={!!selectedKey && !chosen} onMove={onMoveEntry} canWrite={canWrite}/>
      </aside> : null}
    </div>
    {!wide && chosen && selected ? <EntryPanel ctx={ctx} entry={chosen} day={day} trigger={selected.trigger} onClose={() => setSelected(null)} onMove={onMoveEntry} canWrite={canWrite}/> : null}
  </div>;
}
