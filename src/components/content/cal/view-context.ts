'use client';
import { useCallback, type KeyboardEvent } from 'react';
import type { MakeAs } from '@/lib/content/cal/links';
import { addDays, mondayOfDay } from '@/lib/content/cal/range';
import type { CalendarEntry, CalendarOccasion, CalendarSlot } from '@/lib/content/cal/types';
import type { EntryLanguage } from '@/lib/content/cal/text';
import type { Translate } from './calendar-chip';
import type { useEntryMover } from './calendar-dnd';

/** What every view (month, week, list) shares: one object, so the three views behave the same way. */
export type ViewCtx = {
  locale: EntryLanguage;
  zone: string;
  t: Translate;
  today: string;
  /** The day that holds the tab stop of the grid (roving tabindex). */
  focusDay: string;
  setFocusDay: (day: string) => void;
  hrefFor: (entry: CalendarEntry) => string;
  /** «Сделать как»: the idea of this entry opened as another format. */
  makeHref: (entry: CalendarEntry, format: MakeAs) => string;
  /** The person may create in this entry's brand (so «Сделать как» is offered). */
  canMake: (entry: CalendarEntry) => boolean;
  mover: ReturnType<typeof useEntryMover>;
  canDrag: (entry: CalendarEntry) => boolean;
  /** The person may change this entry (its brand is writable, the page is not read-only): copy / delete in «⋯». */
  canWrite?: (entry: CalendarEntry) => boolean;
  /** False for a viewer and for a day in the past: there is no «+» to show. */
  canAdd: (day: string) => boolean;
  /** `minutes`: the idea is put on that time of the day at once (the «+» of an hour); left out, it goes on the day only */
  addOn: (day: string, trigger: HTMLElement | null, minutes?: number) => void;
  openDay: (day: string, trigger: HTMLElement | null) => void;
  /** The number of a day opens that day in the «День» view. */
  openDayView: (day: string) => void;
  /** Where «Открыть в Плане» goes for an entry made from a plan idea; null for one that has no idea behind it. */
  planHref: (entry: CalendarEntry) => string | null;
  /** The server's clock in ms (the device's clock plus the offset the last answer showed). */
  nowMs: () => number;
  previewEnter: (entry: CalendarEntry, el: HTMLElement) => void;
  previewLeave: () => void;
  /** Panel: the holidays of a day. */
  occasionsOn: (day: string) => readonly CalendarOccasion[];
  /** Panel: the free posting slots of the businesses on a day. */
  slotsOn: (day: string) => readonly CalendarSlot[];
  /** Stage 2: Alt / Option + drag on the hours puts a copy at that time (the entry stays). */
  copyAt?: (entry: CalendarEntry, day: string, minutes: number) => void;
  /** Panel: read the calendar again (an idea was analysed). */
  reload: () => void;
};

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Arrow keys move the focus between days of a grid (roving tabindex); Home and End go to the ends of the week. Enter opens the day (the button's own click). */
export function useGridKeys(days: readonly string[], setFocusDay: (day: string) => void) {
  return useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const day = target.getAttribute?.('data-cal-focus');
    if (!day) return;
    let next: string | undefined;
    if (event.key in STEPS) next = addDays(day, STEPS[event.key]);
    else if (event.key === 'Home') next = mondayOfDay(day);
    else if (event.key === 'End') next = addDays(mondayOfDay(day), 6);
    if (!next) return;
    event.preventDefault();
    if (!days.includes(next)) return;
    setFocusDay(next);
    const grid = event.currentTarget;
    grid.querySelector<HTMLElement>(`[data-cal-focus="${next}"]`)?.focus();
  }, [days, setFocusDay]);
}
