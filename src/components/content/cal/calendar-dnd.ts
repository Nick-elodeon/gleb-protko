'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { addDays, type MoveVerdict } from '@/lib/content/cal/range';
import type { CalendarEntry } from '@/lib/content/cal/types';

/*
 * Moving an entry to another day without a library and without HTML5 drag and drop (no sensor, the OS draws the ghost, Safari is unstable,
 * and a link would drag its URL). Two ways, one callback:
 *  - pointer: a mouse or a pen moves more than 6 px, a clone of the chip follows the pointer, the day under it is found with elementFromPoint;
 *  - keyboard: Space takes the chip, arrows change the day (±1, ±7), Enter puts it down, Escape or Tab cancels, every step is announced.
 * A touch never starts a drag: the phone has «⋯ → Перенести». The ghost is cloneNode(true) of the chip, never a string of HTML (CAL M8.2).
 */
export const DRAG_THRESHOLD_PX = 6;
export type DragView = { key: string; overDay: string | null; verdict: MoveVerdict | null; x: number; y: number };
export type GrabView = { key: string; origin: string; day: string; verdict: MoveVerdict };

export type MoverOptions = {
  /** False for a viewer: nothing can be taken. */
  enabled: boolean;
  /** The day an entry stands on now. */
  dayOf: (entry: CalendarEntry) => string;
  /** The days on screen: a keyboard step never leaves them. */
  days: readonly string[];
  verdict: (entry: CalendarEntry, day: string) => MoveVerdict;
  canDrag: (entry: CalendarEntry) => boolean;
  onMove: (entry: CalendarEntry, day: string) => void;
  /** Alt / Option held when the pointer lets go: a copy goes to that day, the entry stays (stage 2). */
  onCopy?: (entry: CalendarEntry, day: string) => void;
  say: {
    grab: (entry: CalendarEntry, day: string) => string;
    over: (entry: CalendarEntry, day: string, verdict: MoveVerdict) => string;
    drop: (entry: CalendarEntry, day: string) => string;
    cancel: (entry: CalendarEntry, day: string) => string;
  };
};

function ghostRoot(): HTMLElement { return document.getElementById('portal-root') ?? document.body; }
function dayUnder(x: number, y: number): string | null {
  const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
  return hit?.closest?.('[data-cal-day]')?.getAttribute('data-cal-day') ?? null;
}

export function useEntryMover(options: MoverOptions) {
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; }, [options]);
  const [drag, setDrag] = useState<DragView | null>(null);
  const [grab, setGrab] = useState<GrabView | null>(null);
  const [live, setLive] = useState('');
  const suppress = useRef(false);
  /** The «why not» hint follows the pointer through the DOM, like the ghost: a pointer move never re-renders the page (200 chips). */
  const hintRef = useRef<HTMLDivElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>, entry: CalendarEntry) => {
    const o = optionsRef.current;
    if (!o.enabled || !o.canDrag(entry) || event.button !== 0 || event.pointerType === 'touch') return;
    stopRef.current?.();
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    const state = { x0: event.clientX, y0: event.clientY, id: event.pointerId, started: false, ghost: null as HTMLElement | null, offX: event.clientX - rect.left, offY: event.clientY - rect.top, over: undefined as string | null | undefined };

    const stop = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlurWindow);
      state.ghost?.remove();
      state.ghost = null;
      try { if (state.started) el.releasePointerCapture?.(state.id); } catch { /* the pointer is already gone */ }
      stopRef.current = null;
      setDrag(null);
    };
    const swallowClick = () => { suppress.current = true; setTimeout(() => { suppress.current = false; }, 80); };

    function onMove(move: PointerEvent) {
      if (move.pointerId !== state.id) return;
      if (!state.started) {
        if (Math.hypot(move.clientX - state.x0, move.clientY - state.y0) <= DRAG_THRESHOLD_PX) return;
        state.started = true;
        try { el.setPointerCapture?.(state.id); } catch { /* capture is a nicety, the document listeners carry the drag */ }
        const ghost = el.cloneNode(true) as HTMLElement;
        ghost.removeAttribute('href');
        ghost.removeAttribute('id');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.tabIndex = -1;
        ghost.classList.add('cal-ghost');
        ghost.style.width = `${rect.width}px`;
        ghost.style.pointerEvents = 'none';
        ghostRoot().appendChild(ghost);
        state.ghost = ghost;
      }
      if (state.ghost) state.ghost.style.transform = `translate(${move.clientX - state.offX}px, ${move.clientY - state.offY}px) scale(1.03)`;
      if (hintRef.current) { hintRef.current.style.left = `${move.clientX + 14}px`; hintRef.current.style.top = `${move.clientY + 18}px`; }
      const day = dayUnder(move.clientX, move.clientY);
      // React state changes only when the day under the pointer changes, not on every pixel
      if (day === state.over) return;
      state.over = day;
      setDrag({ key: entry.key, overDay: day, verdict: day ? optionsRef.current.verdict(entry, day) : null, x: move.clientX, y: move.clientY });
    }
    function onUp(up: PointerEvent) {
      if (up.pointerId !== state.id) return;
      const wasDrag = state.started;
      const day = wasDrag ? dayUnder(up.clientX, up.clientY) : null;
      if (wasDrag) swallowClick();
      stop();
      if (day && up.altKey && optionsRef.current.onCopy) { optionsRef.current.onCopy(entry, day); return; }
      // A refused day still goes to onMove: the move hook says why (the past, 10 minutes, the Threads week) instead of staying silent.
      if (day && day !== optionsRef.current.dayOf(entry)) optionsRef.current.onMove(entry, day);
    }
    function onCancel(cancel: PointerEvent) {
      if (cancel.pointerId !== state.id) return;
      if (state.started) swallowClick();
      stop();
    }
    // the window lost focus mid-drag (Alt+Tab, a system dialog): the release may never come, so nothing is moved
    function onBlurWindow() {
      if (state.started) swallowClick();
      stop();
    }
    function onKey(key: KeyboardEvent) {
      if (key.key !== 'Escape') return;
      if (state.started) swallowClick();
      stop();
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlurWindow);
    stopRef.current = stop;
  }, []);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>, entry: CalendarEntry) => {
    const o = optionsRef.current;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const holding = grab?.key === entry.key ? grab : null;
    if (!holding) {
      if ((event.key === ' ' || event.key === 'Spacebar') && o.enabled && o.canDrag(entry)) {
        event.preventDefault();
        const origin = o.dayOf(entry);
        setGrab({ key: entry.key, origin, day: origin, verdict: { ok: true } });
        setLive(o.say.grab(entry, origin));
      }
      return;
    }
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -7 : event.key === 'ArrowDown' ? 7 : 0;
    if (step) {
      event.preventDefault();
      const next = addDays(holding.day, step);
      if (!o.days.includes(next)) return;
      const verdict = o.verdict(entry, next);
      setGrab({ ...holding, day: next, verdict });
      setLive(o.say.over(entry, next, verdict));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      setGrab(null);
      if (holding.day === holding.origin) { setLive(o.say.cancel(entry, holding.origin)); return; }
      setLive(o.say.drop(entry, holding.day));
      o.onMove(entry, holding.day);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setGrab(null);
      setLive(o.say.cancel(entry, holding.origin));
    } else if (event.key === 'Tab') {
      setGrab(null);
      setLive(o.say.cancel(entry, holding.origin));
    }
  }, [grab]);

  const cancelGrab = useCallback((entry: CalendarEntry) => {
    setGrab((current) => {
      if (!current || current.key !== entry.key) return current;
      setLive(optionsRef.current.say.cancel(entry, current.origin));
      return null;
    });
  }, []);

  /** Handlers to spread on a chip. A refused drag swallows the click that follows, so letting go never opens the entry. */
  const bind = useCallback((entry: CalendarEntry) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => begin(event, entry),
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => onKeyDown(event, entry),
    onBlur: () => cancelGrab(entry),
    onClick: (event: ReactMouseEvent<HTMLElement>) => { if (suppress.current) { event.preventDefault(); event.stopPropagation(); } },
    onDragStart: (event: ReactDragEvent<HTMLElement>) => { event.preventDefault(); },
  }), [begin, onKeyDown, cancelGrab]);

  /** 'ok' or 'no' while a drag or a keyboard hold is over this day. */
  const dropState = (day: string): 'ok' | 'no' | undefined => {
    if (drag && drag.overDay === day && drag.verdict) return drag.verdict.ok ? 'ok' : 'no';
    if (grab && grab.day === day && grab.day !== grab.origin) return grab.verdict.ok ? 'ok' : 'no';
    return undefined;
  };
  /** Callback ref for the hint element (a ref object in the result would make the whole result a ref to the React compiler). */
  const hintEl = useCallback((el: HTMLDivElement | null) => { hintRef.current = el; }, []);
  /** True right after a drag let go: the click that follows belongs to the drag, not to «open». */
  const suppressed = useCallback(() => suppress.current, []);
  return { drag, grab, live, bind, dropState, hintEl, suppressed, dragging: drag?.key ?? grab?.key ?? null };
}
