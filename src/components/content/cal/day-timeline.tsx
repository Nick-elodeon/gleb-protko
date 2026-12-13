'use client';
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { canMove, addDays, wallTimeOnDay, type MoveVerdict } from '@/lib/content/cal/range';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { BLOCK_PX, DAY_MIN, HOUR_PX, STEP_MIN, clock, isBestHour, isBestStart, layoutLanes, minutesAt, minutesOfDay, snap, topOf, type LaneBlock } from '@/lib/content/cal/day-layout';
import { CalendarChip } from './calendar-chip';
import { DRAG_THRESHOLD_PX } from './calendar-dnd';
import { fullDay, verdictKey } from './calendar-format';
import type { Placing } from './day-view';
import { useNow } from './use-now';
import type { ViewCtx } from './view-context';

/** The width of the «+N» block that stands in the fourth lane. */
export const MORE_PX = 56;
const pad = (value: number) => String(value).padStart(2, '0');

type Live = { key: string; day: string; minutes: number; verdict: MoveVerdict; how: 'pointer' | 'keys' };

/** The «now» pill sits in the hour column; the short best-time word under the hour label hides while «now» is in that hour (QA D1-bis). */
export function nowInHour(nowMin: number | null, hour: number): boolean {
  return nowMin !== null && nowMin >= hour * 60 && nowMin < hour * 60 + 60;
}

/** The hour of the first entry (or 08:00, or an hour before «now» today) is where the ribbon opens. */
export function openingMinutes(options: { today: boolean; nowMin: number | null; first: number | null }): number {
  if (options.today && options.nowMin !== null) return Math.max(0, options.nowMin - 60);
  if (options.first !== null && options.first < 8 * 60) return Math.max(0, options.first - 60);
  return 8 * 60;
}

/**
 * The hourly ribbon of one day (design 3.1): 24 rows of 56 px, the usual best hours tinted, the «now» line on today, a block for every entry that has a time.
 * A block moves by the mouse or the keyboard in steps of 15 minutes; a refused time says why next to the block and nothing is saved.
 */
export function DayTimeline({ ctx, day, entries, selectedKey, onSelect, onMoveAt, placing = null }: {
  ctx: ViewCtx; day: string; entries: readonly CalendarEntry[]; selectedKey: string | null;
  onSelect: (entry: CalendarEntry, el: HTMLElement | null) => void;
  /** null: the person may not change anything */
  onMoveAt: ((entry: CalendarEntry, day: string, minutes: number) => void) | null;
  /** an idea of «На день» that the keyboard holds: drawn as a block at its time until it is put down */
  placing?: Placing | null;
}) {
  const { t, locale, zone } = ctx;
  const ribbon = useRef<HTMLDivElement>(null);
  const items = useMemo(() => entries.map((entry) => ({ key: entry.key, minutes: minutesOfDay(entry.at, zone) })), [entries, zone]);
  const lanes = useMemo(() => layoutLanes(items), [items]);
  const byKey = useMemo(() => new Map(entries.map((entry) => [entry.key, entry])), [entries]);
  const minutesOf = useMemo(() => new Map(items.map((item) => [item.key, item.minutes])), [items]);
  const [openMore, setOpenMore] = useState<string | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [say, setSay] = useState('');
  const now = useNow(ctx.nowMs);
  const isToday = day === ctx.today;
  const nowMin = isToday ? minutesOfDay(new Date(now).toISOString(), zone) : null;
  const press = useRef<{ key: string; y: number; from: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);

  // The ribbon opens at the working hours (or just before «now» today), once for each day.
  const openedFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = ribbon.current;
    if (!el || openedFor.current === day) return;
    openedFor.current = day;
    const first = items.length ? Math.min(...items.map((item) => item.minutes)) : null;
    el.scrollTop = topOf(openingMinutes({ today: isToday, nowMin, first }));
  });

  // `--cal-day-top`: where the ribbon starts on the page, so its height can be what is left of the window (the CSS keeps a floor of 420 px).
  useLayoutEffect(() => {
    const el = ribbon.current;
    const root = el?.closest<HTMLElement>('.cal-dayview');
    if (!el || !root) return;
    const measure = () => root.style.setProperty('--cal-day-top', `${Math.round(el.getBoundingClientRect().top + window.scrollY + 16)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  // the ribbon scrolls so that a picked-up idea stays in view while the arrow keys move it
  const placeAt = placing?.minutes ?? null;
  useLayoutEffect(() => {
    const el = ribbon.current;
    if (!el || placeAt === null) return;
    const top = topOf(placeAt);
    if (top < el.scrollTop) el.scrollTop = Math.max(0, top - HOUR_PX / 2);
    else if (el.clientHeight > 0 && top + BLOCK_PX > el.scrollTop + el.clientHeight) el.scrollTop = top + BLOCK_PX - el.clientHeight + HOUR_PX / 2;
  }, [placeAt]);

  const judge = (entry: CalendarEntry, toDay: string, minutes: number): MoveVerdict =>
    canMove(entry, toDay, { now: new Date(ctx.nowMs()), zone, at: wallTimeOnDay(toDay, minutes, zone) });
  const movable = (entry: CalendarEntry) => !!onMoveAt && ctx.canDrag(entry);

  const down = (entry: CalendarEntry, minutes: number) => (event: PointerEvent<HTMLElement>) => {
    if (!movable(entry) || event.button !== 0 || event.pointerType === 'touch') return;
    press.current = { key: entry.key, y: event.clientY, from: minutes, moved: false };
  };
  const slotFor = (from: number, startY: number, y: number) => snap(from + minutesAt(y - startY));
  const move = (entry: CalendarEntry) => (event: PointerEvent<HTMLElement>) => {
    const start = press.current;
    if (!start || start.key !== entry.key) return;
    if (!start.moved) {
      if (Math.abs(event.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      start.moved = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    const minutes = slotFor(start.from, start.y, event.clientY);
    setLive({ key: entry.key, day, minutes, verdict: judge(entry, day, minutes), how: 'pointer' });
  };
  const up = (entry: CalendarEntry) => (event: PointerEvent<HTMLElement>) => {
    const start = press.current;
    press.current = null;
    if (!start?.moved) return;
    justDragged.current = true;
    setTimeout(() => { justDragged.current = false; }, 0);
    const minutes = slotFor(start.from, start.y, event.clientY);
    setLive(null);
    // Alt / Option held: a copy at the new time, the original stays (stage 2)
    if (event.altKey && ctx.copyAt) { if (judge(entry, day, minutes).ok) ctx.copyAt(entry, day, minutes); return; }
    if (minutes !== start.from && judge(entry, day, minutes).ok) onMoveAt?.(entry, day, minutes);
  };
  const cancelPointer = () => { press.current = null; setLive((current) => (current?.how === 'pointer' ? null : current)); };

  const sayOver = (entry: CalendarEntry, next: Live) =>
    `${t('cal.day.kb.over', { title: entry.title, date: fullDay(locale, next.day), time: clock(next.minutes) })}${next.verdict.ok ? '' : `. ${t(verdictKey(next.verdict.reason))}`}`;
  const keys = (entry: CalendarEntry, minutes: number) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (live?.how === 'keys' && live.key === entry.key) {
      let next: Live | null = null;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') next = { ...live, minutes: snap(live.minutes + (event.key === 'ArrowUp' ? -STEP_MIN : STEP_MIN)) };
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = { ...live, day: addDays(live.day, event.key === 'ArrowRight' ? 1 : -1) };
      if (next) {
        event.preventDefault();
        const verdict = judge(entry, next.day, next.minutes);
        next = { ...next, verdict };
        setLive(next); setSay(sayOver(entry, next));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        setLive(null);
        if (live.verdict.ok && (live.day !== day || live.minutes !== minutes)) { onMoveAt?.(entry, live.day, live.minutes); setSay(t('cal.day.kb.drop', { title: entry.title, date: fullDay(locale, live.day), time: clock(live.minutes) })); }
        else setSay(live.verdict.ok ? t('cal.day.kb.cancel', { title: entry.title }) : t(verdictKey(live.verdict.reason)));
      } else if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        setLive(null); setSay(t('cal.day.kb.cancel', { title: entry.title }));
      }
      return;
    }
    if (event.key === ' ' && movable(entry)) {
      event.preventDefault();
      setLive({ key: entry.key, day, minutes, verdict: { ok: true }, how: 'keys' });
      setSay(t('cal.day.kb.grab', { title: entry.title, time: clock(minutes) }));
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const order = [...lanes.blocks].sort((a, b) => a.minutes - b.minutes || a.lane - b.lane).map((block) => block.key);
      const at = order.indexOf(entry.key) + (event.key === 'ArrowDown' ? 1 : -1);
      const target = order[at] ? Array.from(ribbon.current?.querySelectorAll<HTMLElement>('[data-cal-entry]') ?? []).find((el) => el.getAttribute('data-cal-entry') === order[at]) : undefined;
      if (target) { event.preventDefault(); target.focus(); }
    }
  };

  const block = (item: LaneBlock) => {
    const entry = byKey.get(item.key);
    if (!entry) return null;
    const mine = live?.key === item.key ? live : null;
    const reserve = item.more ? MORE_PX + 4 : 0;
    return <div key={item.key} className="cal-day-block" data-selected={selectedKey === item.key ? '' : undefined} data-dragging={mine ? '' : undefined} data-refused={mine && !mine.verdict.ok ? '' : undefined}
      style={{ top: topOf(mine ? mine.minutes : item.minutes), height: BLOCK_PX, left: `calc((100% - ${reserve}px) * ${item.lane / item.lanes})`, width: `calc((100% - ${reserve}px) / ${item.lanes} - 4px)` }}
      onPointerDown={down(entry, item.minutes)} onPointerMove={move(entry)} onPointerUp={up(entry)} onPointerCancel={cancelPointer} onKeyDown={keys(entry, item.minutes)}
      onBlur={(event) => { if (mine?.how === 'keys' && !event.currentTarget.contains(event.relatedTarget as Node | null)) setLive(null); }}>
      <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant="card" locale={locale} zone={zone} day={day} movable={movable(entry)} grabbed={mine?.how === 'keys'}
        handlers={{ onClick: (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          if (!justDragged.current) onSelect(entry, event.currentTarget);
        } }}/>
      {mine ? <span className="cal-day-drag-time" data-refused={!mine.verdict.ok ? '' : undefined}>{`${mine.day !== day ? `${fullDay(locale, mine.day)}, ` : ''}${clock(mine.minutes)}${mine.verdict.ok ? '' : ` · ${t(verdictKey(mine.verdict.reason))}`}`}</span> : null}
    </div>;
  };

  const opened = openMore ? lanes.more.find((item) => item.id === openMore) : undefined;
  const openedFrom = opened ? Math.floor(Math.min(...opened.all.map((key) => minutesOf.get(key) ?? 0)) / 60) * 60 : 0;
  return <div ref={ribbon} className="cal-card cal-day-ribbon" role="group" aria-label={t('cal.day.timeline.aria', { date: fullDay(locale, day) })} data-testid="calendar-day-timeline">
    <div className="cal-day-hours" style={{ height: (DAY_MIN / 60) * HOUR_PX }}>
      {Array.from({ length: 24 }, (_, hour) => <div key={hour} className="cal-day-hour" style={{ height: HOUR_PX }} data-best={isBestHour(hour) ? '' : undefined} data-hour={hour}>
        <span className="cal-day-hour-label">{pad(hour)}:00</span>
        {isBestStart(hour) ? <span className="cal-day-best">{nowInHour(nowMin, hour) ? null : <span aria-hidden="true">{t('cal.day.best.short')}</span>}<span className="cal-sr">{t('cal.day.best')}</span></span> : null}
      </div>)}
      <div className="cal-day-lanes">
        {lanes.blocks.map(block)}
        {placing ? <div className="cal-day-block cal-day-placing" data-dragging="" data-refused={!placing.verdict.ok ? '' : undefined} data-testid="calendar-day-placing" style={{ top: topOf(placing.minutes), height: BLOCK_PX, left: 0, width: 'calc(100% - 4px)' }}>
          <span className="cal-day-placing-title">{placing.entry.title}</span>
          <span className="cal-day-drag-time" data-refused={!placing.verdict.ok ? '' : undefined}>{`${clock(placing.minutes)}${placing.verdict.ok ? '' : ` · ${t(verdictKey(placing.verdict.reason))}`}`}</span>
        </div> : null}
        {lanes.more.map((item) => <button key={item.id} type="button" className="cal-day-more" style={{ top: topOf(item.minutes), height: BLOCK_PX, width: MORE_PX }}
          aria-label={t('cal.day.more.aria', { n: item.keys.length })} aria-expanded={openMore === item.id} onClick={() => setOpenMore(item.id)}>{t('cal.day.more', { n: item.keys.length })}</button>)}
        {opened ? <div className="cal-day-hour-open" role="group" aria-label={t('cal.day.hour.title', { time: clock(openedFrom) })} style={{ top: topOf(openedFrom) }}
          onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpenMore(null); } }}>
          <div className="cal-day-hour-open-head"><strong>{t('cal.day.hour.title', { time: clock(openedFrom) })}</strong><button type="button" className="cal-btn" onClick={() => setOpenMore(null)}>{t('cal.day.hour.close')}</button></div>
          <ul className="cal-day-hour-open-list">{opened.all.map((key) => { const entry = byKey.get(key); return entry ? <li key={key}>
            <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant="row" locale={locale} zone={zone} day={day}
              handlers={{ onClick: (event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); onSelect(entry, event.currentTarget); } }}/>
          </li> : null; })}</ul>
        </div> : null}
      </div>
      {nowMin !== null ? <div className="cal-day-now" style={{ top: topOf(nowMin) }}><span className="cal-day-now-label" aria-hidden="true">{clock(nowMin)}</span><span className="cal-sr">{t('cal.day.now', { time: clock(nowMin) })}</span></div> : null}
    </div>
    <p className="cal-sr" role="status" aria-live="polite">{say}</p>
  </div>;
}
