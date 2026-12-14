'use client';
import '@/app/cal.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createPortal } from 'react-dom';
import { BrandProgress } from './cal-progress';
import { useEntryLanguage } from '@/components/content/cal/use-locale';
import { entryHref, makeAsHref, planHref as planLink, type MakeAs } from '@/lib/content/cal/links';
import { ConfirmDialog } from '@/components/ui/confirm';
import { t as tl } from '@/i18n';
import { addDays, canMove, mondayOfDay, wallTimeOnDay, type CalendarView } from '@/lib/content/cal/range';
import { calText, type CalKey, type CalVars } from '@/lib/content/cal/text';
import { activeFilterCount, countMatching, legendCounts, toggleIn } from '@/lib/content/cal/filters';
import { STATUSES } from '@/lib/content/cal/status';
import type { CalendarEntry, CalendarOccasion, CalendarResponse, CalendarSlot } from '@/lib/content/cal/types';
import { dayKeyInZone, zoneCityName } from '@/lib/content/cal/zone';
import { CalendarHeader } from './calendar-header';
import { BrandMarks } from './calendar-chip';
import { useEntryMover } from './calendar-dnd';
import { fullDay, fullDayOn, groupByDay, longDay, monthOf, monthTitle, shortDay, verdictKey, weekRange } from './calendar-format';
import { ChipPreview, useChipPreview } from './chip-preview';
import { DayPanel } from './day-panel';
import { EntryPanel } from './entry-card';
import { clock } from '@/lib/content/cal/day-layout';
import { DayView } from './day-view';
import { ActiveFilters, FilterControl, type FilterValue } from './filter-sheet';
import { LegendFilter } from './legend-filter';
import { MonthGrid } from './month-grid';
import { MoveSheet } from './move-sheet';
import { MoveToast } from './move-toast';
import { QuickAdd } from './quick-add';
import { ReadyToast } from './ready-toast';
import { periodCounts } from './summary-line';
import { freeSlotsOf } from '@/lib/content/cal/free-slots';
import type { HeldSlot } from '@/lib/content/plan-proposals-view';
import { withReturnTo } from '@/lib/ui/return-to';
/** The posting slots of a brand are wall-clock times of the business (Riga), whatever zone the calendar shows. */
const BUSINESS_ZONE = 'Europe/Riga';
import { useCalendar } from './use-calendar';
import { ProgressContext, useGenerationProgress } from './use-generation-progress';
import { useCalendarMoves, type MoveNotice } from './use-calendar-moves';
import type { ViewCtx } from './view-context';
import { WeekView } from './week-view';
import { stripOf } from './week-strip';
import { AgendaList } from './agenda-list';

type Brand = { slug: string; name?: string };
type Shown = { entries: CalendarEntry[]; days: string[]; view: CalendarView; anchor: string; data: CalendarResponse };
export const LOADING_DELAY_MS = 300;

/** True once `active` has lasted `ms`: a fast answer never flashes the loading window. */
function useDelayed(active: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => { clearTimeout(timer); setLate(false); };
  }, [active, ms]);
  return active && late;
}

const NO_OCCASIONS: readonly CalendarOccasion[] = [];
const NO_SLOTS: readonly CalendarSlot[] = [];
function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) { const key = keyOf(item); map.set(key, [...(map.get(key) ?? []), item]); }
  return map;
}
function shiftMonth(key: string, delta: number): string {
  const [year, month] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`;
}
/** «Why not» next to the pointer while a drag is over a refused day; after the first frame the drag hook moves it through `place`. */
function DragHint({ place, x, y, text }: { place: (el: HTMLDivElement | null) => void; x: number; y: number; text: string }) {
  return createPortal(<div ref={place} className="cal-drag-hint" style={{ left: x + 14, top: y + 18 }} role="status" data-cal-layer>{text}</div>, document.body);
}
function SkeletonFrame({ view }: { view: CalendarView }) {
  const count = view === 'month' ? 42 : view === 'week' ? 7 : view === 'day' ? 1 : 5;
  return <div className="cal-card cal-skel" data-view={view} data-testid="calendar-loading" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => <span key={index} className="cal-skel-cell"/>)}
  </div>;
}

/**
 * The calendar page: the views (month, week, list), the day panel, quick add, the move by drag, keyboard or sheet, and every state.
 * The data, the address and the moves come from the D2 hooks; this file only draws them and wires the actions.
 */
/** Round 8: the period on screen, for the block under the calendar («Предложения ИИ на неделю …»). Day keys, both ends included. */
export type CalendarPeriod = { from: string; to: string; view: CalendarView; brand: string; reload: () => void; goTo: (day: string) => void;
  /** Round 9: the times the calendar already holds (posts and accepted ideas, the business's wall clock): a proposal on one is flagged. */
  held: HeldSlot[] };

const RIGA_CLOCK = new Intl.DateTimeFormat('sv-SE', { timeZone: BUSINESS_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Round 9: every entry that is not a failure holds its day and time in the business's zone. */
export function heldSlotsOf(entries: readonly CalendarEntry[]): HeldSlot[] {
  return entries.filter((entry) => entry.status !== 'failed').map((entry) => {
    const [date, time] = RIGA_CLOCK.format(new Date(entry.at)).split(' ');
    return { business: entry.brand, date: date!, time: (time ?? '').slice(0, 5), threads: entry.format === 'threads' };
  });
}

export function CalendarPage({ brands, canCreate, below, plan = false }: {
  brands: readonly Brand[]; canCreate?: boolean;
  /** Round 8: drawn under the calendar with the period on screen (the plan page puts «Предложения ИИ» there). */
  below?: (period: CalendarPeriod) => ReactNode;
  /** Round 8: the plan page — «Предложить идеи на неделю» lives in the proposals block, the undated ideas are listed on the page. */
  plan?: boolean;
}) {
  const { locale } = useEntryLanguage();
  const router = useRouter();
  const brandSlugs = useMemo(() => brands.map((brand) => brand.slug), [brands]);
  const calendar = useCalendar({ brandSlugs });
  const moves = useCalendarMoves(calendar);
  const t = useCallback((key: CalKey, vars?: CalVars) => calText(locale, key, vars), [locale]);
  const { hydrated, today, zone, data, query, view } = calendar;
  const zoneName = zone.zone;


  // The grid that was on screen stays while the next range loads: no white flash, no jump (a different range is never drawn with old entries).
  const consistent = !!data && (!data.range.from || data.range.from === calendar.range.from.toISOString());
  const live: Shown | null = consistent && data ? { entries: calendar.entries, days: calendar.days, view, anchor: calendar.anchor, data } : null;
  const [kept, setKept] = useState<Shown | null>(null);
  if (live && (kept?.entries !== live.entries || kept?.days !== live.days || kept?.view !== live.view)) setKept(live);
  const shown = live ?? kept;

  const dayOf = useCallback((entry: CalendarEntry) => dayKeyInZone(new Date(entry.at), zoneName), [zoneName]);
  const byDay = useMemo(() => groupByDay(shown?.entries ?? [], dayOf), [shown?.entries, dayOf]);
  const occasionsByDay = useMemo(() => groupBy(data?.occasions ?? [], (item) => item.date), [data?.occasions]);
  // round 3: a slot is free only after every idea and post is placed (the server's rule, again over the entries on screen after a move)
  const slotsByDay = useMemo(() => groupBy(freeSlotsOf(data?.slots ?? [], data?.entries ?? [], BUSINESS_ZONE), (item) => item.date), [data?.slots, data?.entries]);
  const writable = useMemo(() => new Set((data?.brands ?? []).filter((brand) => brand.writable && canCreate !== false).map((brand) => brand.slug)), [data?.brands, canCreate]);
  const readOnly = !!data && writable.size === 0;
  const writableBrands = useMemo(() => brands.filter((brand) => writable.has(brand.slug)).map((brand) => ({ slug: brand.slug, name: brand.name ?? brand.slug })), [brands, writable]);
  const brandList = useMemo(() => brands.map((brand) => ({ slug: brand.slug, name: brand.name ?? brand.slug })), [brands]);

  const [focusState, setFocusState] = useState<string | null>(null);
  const days = shown?.days ?? [];
  const focusDay = focusState && days.includes(focusState) ? focusState : days.includes(today) ? today : days.find((day) => monthOf(day) === (shown?.anchor ?? '').slice(0, 7)) ?? days[0] ?? today;

  const [panel, setPanel] = useState<{ day: string; trigger: HTMLElement | null } | null>(null);
  const [quick, setQuick] = useState<{ day: string; trigger: HTMLElement | null; minutes?: number } | null>(null);
  const [sheet, setSheet] = useState<{ entry: CalendarEntry; trigger: HTMLElement | null } | null>(null);
  const [saved, setSaved] = useState<MoveNotice | null>(null);
  // stage 2: a press on a card opens the post in a side panel; the calendar stays in view
  const [entryPanel, setEntryPanel] = useState<{ key: string; trigger: HTMLElement | null } | null>(null);

  const canDrag = useCallback((entry: CalendarEntry) => !!entry.move && writable.has(entry.brand) && !moves.pending.has(entry.key), [writable, moves.pending]);
  const canAdd = useCallback((day: string) => writable.size > 0 && day >= today, [writable, today]);

  // a post that stands in the schedule is taken off it and put back: the person says yes first
  const [confirm, setConfirm] = useState<{ entry: CalendarEntry; day: string; minutes?: number } | null>(null);
  const moveTo = useCallback(async (entry: CalendarEntry, day: string, confirmed = false) => {
    if (entry.live && !confirmed) {
      const verdict = canMove(entry, day, { now: new Date(calendar.nowMs()), zone: zoneName });
      if (verdict.ok) { setConfirm({ entry, day }); return; }
    }
    await moves.move(entry.key, day);
    setFocusState(day);
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) document.querySelector<HTMLElement>(`[data-cal-focus="${day}"]`)?.focus();
    });
  }, [moves, calendar, zoneName]);

  const [liveCopy, setLive] = useState('');
  // Alt / Option + drag: a copy at the same time on the dropped day (an idea → a new idea; a post → its own post that waits for approval)
  const copyTo = useCallback(async (entry: CalendarEntry, day: string, minutes?: number) => {
    const target = entry.kind === 'idea' && entry.ideaId ? { ideaId: entry.ideaId } : entry.contentId ? { postId: entry.contentId } : null;
    if (!target) return;
    const time = minutes !== undefined ? clock(minutes) : new Intl.DateTimeFormat('en-GB', { timeZone: zoneName, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(entry.at));
    try {
      const r = await fetch('/api/content/calendar/copy', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, action: 'copy', dates: [day], time }) });
      if (!r.ok) { setSaved({ tone: 'error', key: 'cal.move.fail', day }); return; }
      setLive(tl("series.dnd.copy", { date: fullDay(locale, day) }));
      void calendar.reload();
    } catch { /* the toast of the next load says it */ }
  }, [zoneName, calendar, locale]);

  const mover = useEntryMover({
    enabled: !readOnly && hydrated, dayOf, days, canDrag,
    verdict: (entry, day) => canMove(entry, day, { now: new Date(calendar.nowMs()), zone: zoneName }),
    onMove: (entry, day) => { void moveTo(entry, day); },
    onCopy: (entry, day) => { void copyTo(entry, day); },
    say: {
      grab: (entry, day) => t('cal.kb.grab', { title: entry.title, date: fullDay(locale, day) }),
      over: (entry, day, verdict) => `${t('cal.kb.over', { title: entry.title, date: fullDay(locale, day) })}${verdict.ok ? '' : `. ${t(verdictKey(verdict.reason))}`}`,
      drop: (entry, day) => t('cal.kb.drop', { title: entry.title, date: fullDayOn(locale, day) }),
      cancel: (entry, day) => t('cal.kb.cancel', { title: entry.title, date: fullDay(locale, day) }),
    },
  });
  const preview = useChipPreview(!!mover.dragging || !!panel || !!quick || !!sheet || !!entryPanel);
  const { hide: hidePreview } = preview;
  useEffect(() => { if (mover.dragging) hidePreview(); }, [mover.dragging, hidePreview]);

  // round 3: «Новый пост» and a post page opened from here come back to THIS calendar view (week, view, filters) — `returnTo`
  const here = () => (typeof window === 'undefined' ? null : `${window.location.pathname}${window.location.search}`);
  const hrefFor = useCallback((entry: CalendarEntry) => withReturnTo(entryHref(entry, { canCreate: writable.has(entry.brand) }), here()), [writable]);
  const makeHref = useCallback((entry: CalendarEntry, format: MakeAs) => withReturnTo(makeAsHref(entry, format, { canCreate: writable.has(entry.brand) }), here()), [writable]);
  const canMake = useCallback((entry: CalendarEntry) => writable.has(entry.brand), [writable]);
  const planHref = useCallback((entry: CalendarEntry) => planLink(entry), []);
  const openDayView = useCallback((day: string) => { setPanel(null); setFocusState(day); calendar.setQuery({ view: 'day', date: day }); }, [calendar]);
  // the day view drops an entry on a time: the day and the minutes of the display zone make the exact moment
  const moveAt = useCallback(async (entry: CalendarEntry, day: string, minutes: number, confirmed = false) => {
    if (entry.live && !confirmed) {
      const at = wallTimeOnDay(day, minutes, zoneName);
      if (canMove(entry, day, { now: new Date(calendar.nowMs()), zone: zoneName, at }).ok) { setConfirm({ entry, day, minutes }); return; }
    }
    await moves.move(entry.key, day, { exactAt: wallTimeOnDay(day, minutes, zoneName).toISOString(), timed: entry.timed, ...(entry.move === 'idea' && !entry.threads ? { timeSet: true } : {}) });
    setFocusState(day);
  }, [moves, zoneName, calendar]);
  const openQuick = useCallback((day: string, trigger: HTMLElement | null, minutes?: number) => { setQuick({ day, trigger: panel?.trigger ?? trigger, ...(minutes !== undefined ? { minutes } : {}) }); setPanel(null); }, [panel]);
  const ctx: ViewCtx = {
    locale, zone: zoneName, t, today, focusDay, setFocusDay: setFocusState, hrefFor, makeHref, canMake, mover, canDrag, canWrite: (entry: CalendarEntry) => !readOnly && writable.has(entry.brand), canAdd, addOn: openQuick,
    openDay: (day, trigger) => setPanel({ day, trigger }), openDayView, planHref, nowMs: calendar.nowMs, previewEnter: preview.enter, previewLeave: preview.leave,
    copyAt: (entry, day, minutes) => { void copyTo(entry, day, minutes); }, occasionsOn: (day) => occasionsByDay.get(day) ?? NO_OCCASIONS, slotsOn: (day) => slotsByDay.get(day) ?? NO_SLOTS, reload: () => { void calendar.reload(); },
  };

  // Navigation: the period moves by a month, a week; «Сегодня» drops the date from the address.
  const step = (direction: 1 | -1) => calendar.setQuery({ date: view === 'month' ? shiftMonth(calendar.anchor, direction) : addDays(calendar.anchor, (view === 'day' ? 1 : 7) * direction) });
  const goToday = () => { calendar.setQuery({ date: undefined }); setFocusState(null); };
  const setView = (next: CalendarView) => calendar.setQuery({ view: next });
  const keys = useRef({ step, goToday, setView, blocked: false });
  useEffect(() => { keys.current = { step, goToday, setView, blocked: !!panel || !!quick || !!sheet || !!entryPanel || !!mover.dragging }; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || keys.current.blocked) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
      const lower = event.key.toLowerCase();
      if (lower === 't') { keys.current.goToday(); return; }
      const wanted = lower === 'd' ? 'day' : lower === 'w' ? 'week' : lower === 'm' ? 'month' : null;
      if (wanted) { keys.current.setView(wanted); return; }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (target?.closest?.('[data-cal-focus], [data-cal-entry]')) return;
      keys.current.step(event.key === 'ArrowRight' ? 1 : -1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const loading = !hydrated || calendar.loading || !shown;
  const late = useDelayed(loading, LOADING_DELAY_MS);
  // the carousels that are being made: their percent runs on the chips, and when one is finished the calendar is read again (K7)
  const generating = useMemo(() => (data?.entries ?? []).flatMap((entry) => (entry.status === 'generating' && entry.contentId ? [{ key: entry.key, contentId: entry.contentId }] : [])), [data?.entries]);
  const making = useGenerationProgress({ targets: generating, onSettled: () => { void calendar.reload(); } });

  if (calendar.error && !data) {
    return <section className="empty-surface" role="alert" data-testid="calendar-error">
      <h2>{t('cal.err.title')}</h2>
      <p>{t('cal.err.body')}</p>
      <button type="button" className="main-action" onClick={() => { void calendar.refresh(); }}>{t('cal.err.retry')}</button>
    </section>;
  }
  if (!shown) {
    return <section className="cal-page cal-page-loading" data-testid="calendar-page-loading" aria-busy="true">
      <SkeletonFrame view={hydrated ? view : 'month'}/>
      {late ? <div className="cal-progress"><BrandProgress phase={t('cal.load.title')} hint={t('cal.load.steps')} testId="calendar-progress"/></div> : null}
    </section>;
  }

  const anchorMonth = shown.anchor.slice(0, 7);
  const periodDays = shown.view === 'month' ? shown.days.filter((day) => monthOf(day) === anchorMonth) : shown.days;
  const counts = periodCounts(shown.entries, periodDays, dayOf, today);
  // round 3: «Ждут одобрения» of the summary is the period's number — the same as the legend chip next to it; the to-do of all dates
  // (the Library, the Queue and «Ждут меня» number, chosen brand) is named «всего N» beside it when it is larger
  const awaiting = shown.data.awaitingApproval;
  if (awaiting) counts.reviewAll = Object.entries(awaiting).reduce((sum, [brand, n]) => sum + (query.brand === 'all' || query.brand === brand ? n : 0), 0);
  const rawInRange = shown.data.entries.length;
  // a phone has no brand select in the header: the brand is a part of the choice of the sheet
  const chosen: FilterValue = { status: query.status, type: query.type, net: query.net, ...(calendar.phone ? { brand: query.brand } : {}) };
  const choiceOn = query.status.length > 0 || query.type.length > 0 || query.net.length > 0;
  const filtersOn = query.brand !== 'all' || choiceOn;
  const nothing = shown.entries.length === 0;
  const pastPeriod = periodDays.length > 0 && periodDays[periodDays.length - 1]! < today;
  // the day view says by itself that its day is empty (with the hours still in view); only «filters hide everything» is the page's block
  // round 8: on the plan page an empty (not past, not filtered) period has no block of its own: «Предложения ИИ» right under the grid
  // says it and carries the one main button («Предложить идеи на неделю») — the screen never says «пусто» twice
  const emptyBlock = nothing && !loading && (shown.view !== 'day' || (filtersOn && rawInRange > 0)) && (!plan || (filtersOn && rawInRange > 0) || pastPeriod);
  // a phone has room for the short form of the date only (390 px, one line)
  const title = shown.view === 'day' ? (calendar.phone ? shortDay(locale, shown.anchor) : fullDay(locale, shown.anchor))
    : shown.view === 'week' ? (calendar.phone ? weekRange(locale, shown.days[0], shown.days[6]) : t('cal.weekOf', { date: longDay(locale, shown.days[0]) })) : monthTitle(locale, shown.anchor);
  const zoneNote = zoneName === 'Europe/Riga' ? t('cal.tz.riga') : t('cal.tz.other', { city: zoneCityName(zoneName, locale) });
  const addDayDefault = focusDay >= today ? focusDay : today;
  const strip = stripOf(mondayOfDay(shown.anchor));
  const firstWritable = query.brand !== 'all' && writable.has(query.brand) ? query.brand : writableBrands[0]?.slug ?? '';
  const panelEntries = panel ? byDay.get(panel.day) ?? [] : [];
  const sheetDay = sheet ? dayOf(sheet.entry) : '';

  // The legend counts the period the header sums up (the days of the month, not the grey days around it), before the status filter: K9.
  const periodSet = new Set(periodDays);
  const inPeriod = (entry: CalendarEntry) => periodSet.has(dayOf(entry));
  const scope = { brand: query.brand, net: query.net, type: query.type };
  const legend = legendCounts(shown.data.entries, { ...scope, status: [] }, inPeriod);
  const inView = countMatching(shown.data.entries, { ...scope, status: query.status }, inPeriod);
  const applyChoice = (patch: Partial<FilterValue>) => calendar.setQuery(patch);
  const resetChoice = () => calendar.setQuery({ status: [], type: [], net: [] });
  const resetAll = () => calendar.setQuery({ brand: 'all', status: [], type: [], net: [] });

  const progress = loading && late ? <div className="cal-head-progress"><BrandProgress compact phase={t('cal.load.month', { month: monthTitle(locale, calendar.anchor) })} hint={t('cal.load.steps')} testId="calendar-progress"/></div> : null;
  const moveEntry = (entry: CalendarEntry, trigger: HTMLElement | null) => setSheet({ entry, trigger });
  const dayEntries = shown.view === 'day' ? byDay.get(shown.anchor) ?? [] : [];
  const body = shown.view === 'month' ? <MonthGrid ctx={ctx} days={shown.days} month={anchorMonth} byDay={byDay}/>
    : shown.view === 'week' ? <WeekView ctx={ctx} days={shown.days} byDay={byDay}/>
    : shown.view === 'agenda' ? <AgendaList ctx={ctx} days={shown.days} stripDays={strip} selected={shown.anchor} byDay={byDay}
      onPick={(day) => { setFocusState(day); calendar.setQuery({ date: day }); }} onShiftWeek={(weeks) => calendar.setQuery({ date: addDays(calendar.anchor, 7 * weeks) })} onMoveEntry={readOnly ? null : moveEntry}/>
    : <DayView ctx={ctx} day={shown.anchor} entries={dayEntries} phone={calendar.phone} readOnly={readOnly} stripDays={strip} byDay={byDay}
      onPickDay={(day) => { setFocusState(day); calendar.setQuery({ date: day }); }} onShiftWeek={(weeks) => calendar.setQuery({ date: addDays(calendar.anchor, 7 * weeks) })}
      onMoveEntry={readOnly ? null : moveEntry} onMoveAt={(entry, day, minutes) => { void moveAt(entry, day, minutes); }}/>;

  // round 9: with «Все» businesses on screen every card names its business (a small «Polar» / «HomeStory» mark)
  return <BrandMarks.Provider value={query.brand === 'all' && brands.length > 1}><ProgressContext.Provider value={making.percent}><section className="cal-page" data-testid="calendar-page" data-view={shown.view} data-readonly={readOnly ? '' : undefined} aria-busy={loading ? true : undefined}>
    <CalendarHeader t={t} title={title} view={shown.view} zoneNote={zoneNote} phone={calendar.phone}
      prevLabel={t(shown.view === 'month' ? 'cal.prev.month' : shown.view === 'day' ? 'cal.prev.day' : 'cal.prev.week')} nextLabel={t(shown.view === 'month' ? 'cal.next.month' : shown.view === 'day' ? 'cal.next.day' : 'cal.next.week')}
      onPrev={() => step(-1)} onNext={() => step(1)} onToday={goToday} onView={(next) => calendar.setQuery({ view: next })}
      counts={counts} progress={progress}
      brands={brandList} brand={query.brand} onBrand={(brand) => calendar.setQuery({ brand })}
      filterSlot={<FilterControl t={t} phone={calendar.phone} value={chosen} counts={legend} count={activeFilterCount(chosen, calendar.phone, query.brand)} brands={brandList}
        matchCount={(draft) => countMatching(shown.data.entries, { ...scope, brand: draft.brand ?? query.brand, net: draft.net, type: draft.type, status: draft.status }, inPeriod)} onChange={applyChoice} onReset={resetChoice}/>}
      canAdd={writable.size > 0} onAdd={(trigger) => openQuick(addDayDefault, trigger)} readOnly={readOnly}
      legend={<LegendFilter t={t} counts={legend} selected={query.status} phone={calendar.phone} total={inView} showReset={choiceOn}
        onToggle={(status) => calendar.setQuery({ status: toggleIn(query.status, status, STATUSES) })} onSet={(status) => calendar.setQuery({ status })} onReset={resetChoice}/>}/>
    <ActiveFilters t={t} value={chosen} phone={calendar.phone} onChange={applyChoice}/>

    {shown.data.partial ? <button type="button" className="cal-banner cal-banner-btn" data-tone="warn" data-testid="calendar-partial" onClick={() => { void calendar.refresh(); }}>{t('cal.part.posts')}</button> : null}
    {calendar.error && data ? <p className="cal-banner cal-banner-float" role="status" data-tone="warn" data-testid="calendar-stale">{t('cal.err.stale')} <button type="button" className="cal-link" onClick={() => { void calendar.refresh(); }}>{t('cal.err.refresh')}</button></p> : null}

    {emptyBlock ? <section className="cal-empty" data-testid="calendar-empty">
      <h3>{filtersOn && rawInRange ? t('cal.empty.filtered') : pastPeriod ? t(shown.view === 'month' ? 'cal.empty.pastMonth' : 'cal.empty.past') : shown.view === 'week' ? t('cal.empty.week') : t('cal.empty.title')}</h3>
      {filtersOn && rawInRange ? <button type="button" className="cal-btn" onClick={resetAll}>{t('cal.filter.reset')}</button>
        // round 7: a period that is over proposes nothing (no plan for days that passed): the way back to this week instead
        : pastPeriod ? <div className="cal-empty-actions"><button type="button" className="cal-btn" onClick={goToday} data-testid="calendar-to-today">{t('cal.empty.toToday')}</button></div>
        : <><p>{t('cal.empty.body')}</p>
          {writable.size > 0 ? <div className="cal-empty-actions">
            {/* round 8: on the plan page «Предложить идеи на неделю» is the block under the calendar (one primary, not two) */}
            {plan ? null : <Link className="cal-btn cal-btn-primary" href="/content/plan/studio" prefetch={false} data-testid="calendar-propose">{t('cal.empty.primary.noPlan')}</Link>}
            <button type="button" className="cal-btn" onClick={(event) => openQuick(addDayDefault, event.currentTarget)}>{t('cal.empty.secondary')}</button>
          </div> : null}</>}
    </section> : null}

    <div className="cal-body" data-loading={loading ? '' : undefined} onClickCapture={(event) => {
      // the day view has its own card beside the hours; elsewhere a plain press on a card opens the side panel instead of leaving the calendar
      if (shown.view === 'day' || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || mover.suppressed()) return;
      const link = (event.target as HTMLElement).closest?.('a[data-cal-entry]');
      const key = link?.getAttribute('data-cal-entry');
      if (!key || !shown.entries.some((entry) => entry.key === key)) return;
      event.preventDefault(); event.stopPropagation();
      setEntryPanel({ key, trigger: link as HTMLElement });
    }}>{body}</div>
    <p className="cal-sr" role="status" aria-live="polite">{liveCopy}</p>

    {/* round 9: the undated ideas are counted in ONE place — the list «Идеи без даты (N)» under the proposals of the plan page; the plan
        page itself has no line here, another calendar links to that list without repeating the number */}
    {!plan && shown.data.undatedCount > 0 ? <p className="cal-undated"><a className="cal-link" href="/content/plan#plan-undated">{t('cal.tip.undated')}</a></p> : null}
    {below ? below({
      from: shown.view === 'month' ? periodDays[0] ?? shown.anchor : mondayOfDay(shown.anchor),
      to: shown.view === 'month' ? periodDays[periodDays.length - 1] ?? shown.anchor : addDays(mondayOfDay(shown.anchor), 6),
      view: shown.view, brand: query.brand, reload: () => { void calendar.reload(); }, goTo: (day) => calendar.setQuery({ date: day }),
      held: heldSlotsOf(shown.data.entries),
    }) : null}
    {/* round 9: the keys are behind a small «?» (not a line of service text); the grid still points at them for a screen reader */}
    <details className="cal-keys" data-testid="calendar-keys">
      <summary className="cal-icon-btn cal-keys-btn" aria-label={t('cal.keys.button')} title={t('cal.keys.button')}><span aria-hidden="true">?</span></summary>
      <p id="cal-shortcuts" className="cal-keys-text">{t('cal.a11y.shortcuts')}</p>
    </details>
    <p className="cal-sr" role="status" aria-live="polite">{mover.live}</p>

    {entryPanel && (() => {
      const entry = (shown.data.entries.find((item) => item.key === entryPanel.key));
      return entry ? <EntryPanel ctx={ctx} entry={entry} day={dayOf(entry)} trigger={entryPanel.trigger} onClose={() => setEntryPanel(null)} onMove={readOnly ? null : moveEntry} canWrite={!readOnly && writable.has(entry.brand)}/> : null;
    })()}
    {panel ? <DayPanel ctx={ctx} day={panel.day} entries={panelEntries} trigger={panel.trigger} onClose={() => setPanel(null)} onAdd={canAdd(panel.day) ? (trigger) => openQuick(panel.day, trigger) : null} onMoveEntry={readOnly ? null : moveEntry}/> : null}
    {quick ? <QuickAdd t={t} locale={locale} zone={zoneName} day={quick.day} minutes={quick.minutes} brands={writableBrands} defaultBrand={firstWritable} trigger={quick.trigger}
      onClose={() => setQuick(null)} navigate={(href) => router.push(href)}
      onSaved={(entry) => {
        calendar.mutate((current) => ({ ...current, entries: [...current.entries.filter((item) => item.key !== entry.key), entry] }));
        setSaved({ tone: 'ok', key: 'cal.qa.saved', day: dayOf(entry) });
      }}/> : null}
    {sheet ? <MoveSheet t={t} locale={locale} zone={zoneName} entry={sheet.entry} day={sheetDay} today={today} trigger={sheet.trigger} onClose={() => setSheet(null)} onConfirm={(day) => { const entry = sheet.entry; setSheet(null); void moveTo(entry, day); }}/> : null}
    {preview.state ? <ChipPreview state={preview.state} href={hrefFor(preview.state.entry)} t={t} locale={locale} zone={zoneName} day={dayOf(preview.state.entry)} onKeep={preview.keep} onLeave={preview.leave}/> : null}
    {mover.drag?.verdict && !mover.drag.verdict.ok ? <DragHint place={mover.hintEl} x={mover.drag.x} y={mover.drag.y} text={t(verdictKey(mover.drag.verdict.reason))}/> : null}
    <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} title={tl("content.planCal.confirmTitle")}
      description={confirm ? tl("content.planCal.confirmText", { when: `${fullDay(locale, confirm.day)}${confirm.minutes !== undefined ? `, ${clock(confirm.minutes)}` : ''}` }) : undefined}
      confirmLabel={tl("content.planCal.confirmOk")} cancelLabel={tl("content.common.otmena")}
      onConfirm={() => { const picked = confirm; setConfirm(null); if (!picked) return; if (picked.minutes !== undefined) void moveAt(picked.entry, picked.day, picked.minutes, true); else void moveTo(picked.entry, picked.day, true); }}/>
    <MoveToast t={t} locale={locale} notice={moves.notice ?? saved} undo={moves.undo} onUndo={() => { void moves.runUndo(); }} onClear={() => { moves.clearNotice(); setSaved(null); }} onHold={moves.holdUndo}/>
    <ReadyToast t={t} notice={calendar.ready} href={calendar.ready ? hrefFor(calendar.ready.entry) : ''} onClear={calendar.clearReady}/>
  </section></ProgressContext.Provider></BrandMarks.Provider>;
}
