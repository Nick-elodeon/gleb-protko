'use client';
import { useEffect, useRef } from 'react';

/** How long the page watches for a repeated press after a sheet or a panel closed: longer than a double click or tap. */
export const SHIELD_MS = 400;
/** A repeated press this close (px) to the one that closed the layer is the same finger or mouse, not a new decision. */
export const SHIELD_RADIUS = 32;

type Point = { x: number; y: number };
const PRESS_EVENTS = ['pointerdown', 'mousedown', 'touchstart'] as const;
const SWALLOWED = ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchend'] as const;

function pointOf(event: Event): Point | null {
  const touch = (event as TouchEvent).changedTouches?.[0] ?? (event as TouchEvent).touches?.[0];
  const source = touch ?? (event as MouseEvent);
  return typeof source.clientX === 'number' && typeof source.clientY === 'number' ? { x: source.clientX, y: source.clientY } : null;
}

/**
 * Swallows the second press of a double click or tap that lands right after a layer closed. A double click on the confirm button of a
 * sheet closes it on the first click; the second would fall through to the card below and open it. Only a repeated press is stopped:
 * a click count of two or more, or a press next to where the closing one was, within SHIELD_MS. Any other click goes through, and so do
 * the toast and the layers themselves.
 */
export function raiseLayerShield(closedAt: Point | null, ms = SHIELD_MS): () => void {
  const stop = (event: Event) => {
    const target = event.target as Element | null;
    if (target?.closest?.('[data-cal-layer], .cal-toast-live')) return;
    const point = pointOf(event);
    const near = !!closedAt && !!point && Math.hypot(point.x - closedAt.x, point.y - closedAt.y) <= SHIELD_RADIUS;
    if (!near && !((event as MouseEvent).detail >= 2)) return;
    event.stopPropagation();
    event.preventDefault();
  };
  for (const type of SWALLOWED) document.addEventListener(type, stop, true);
  const drop = () => { clearTimeout(timer); for (const type of SWALLOWED) document.removeEventListener(type, stop, true); };
  const timer = setTimeout(drop, ms);
  return drop;
}

/** A layer of the calendar (sheet, panel, form) calls this: when it leaves the screen, the repeated press of its closing click is absorbed. */
export function useLayerShield() {
  const alive = useRef(false);
  const lastPress = useRef<Point | null>(null);
  useEffect(() => {
    alive.current = true;
    const note = (event: Event) => { lastPress.current = pointOf(event); };
    // A layer closed with Escape was not closed by a press: the old press point must not swallow the next clicks around it (backlog 870)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') lastPress.current = null; };
    for (const type of PRESS_EVENTS) document.addEventListener(type, note, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      alive.current = false;
      for (const type of PRESS_EVENTS) document.removeEventListener(type, note, true);
      document.removeEventListener('keydown', onKey, true);
      // a development double mount runs the cleanup and the effect again at once: only a real unmount raises the shield; and only while
      // the calendar page itself stays (leaving the page takes its layers along, and nothing below them is left to protect)
      queueMicrotask(() => { if (!alive.current && document.querySelector('.cal-page')) raiseLayerShield(lastPress.current); });
    };
  }, []);
}
