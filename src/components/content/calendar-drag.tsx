"use client";
/**
 * Drag-and-drop for the content calendar and the plan board: mouse and finger (pointer events, no HTML5 drag — that one does not
 * work on phones). A mouse drag starts after a 6 px move; a finger/pen drag after a 300 ms press without moving (a swipe stays
 * a scroll). Drop targets are plain elements with `data-drop-day` (YYYY-MM-DD or "" for «без даты») and optionally
 * `data-drop-hour` (an hour row: the upper half = :00, the lower = :30). Esc cancels; the page scrolls near the edges.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { snapTime, type DropTarget } from "@/lib/content/d/calendar-move";

export type DragPayload = { key: string; label: string; meta?: string };
export type DragState = { payload: DragPayload; x: number; y: number; target: DropTarget | null };

const LONG_PRESS_MS = 300;
const MOUSE_SLOP = 6, TOUCH_SLOP = 10, EDGE = 64, STEP = 14;

function targetAt(x: number, y: number): DropTarget | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-day]");
  if (!el) return null;
  const day = el.dataset.dropDay ?? "";
  const hour = el.dataset.dropHour;
  let time: string | null = null;
  if (hour !== undefined && hour !== "") {
    const r = el.getBoundingClientRect();
    time = snapTime(Number(hour), r.height ? (y - r.top) / r.height : 0);
  }
  return { day: day === "" ? null : day, time };
}

/** Scroll the page and the nearest horizontal strip (`data-drag-scroll`) when the pointer is near an edge. */
function edgeScroll(x: number, y: number) {
  if (y < EDGE) window.scrollBy(0, -STEP); else if (y > window.innerHeight - EDGE) window.scrollBy(0, STEP);
  const strip = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drag-scroll]");
  if (strip) {
    const r = strip.getBoundingClientRect();
    if (x < r.left + EDGE / 2) strip.scrollLeft -= STEP; else if (x > r.right - EDGE / 2) strip.scrollLeft += STEP;
  }
}

export function useCalendarDrag(o: { onDrop: (key: string, target: DropTarget) => void; isAllowed?: (key: string, target: DropTarget) => boolean }) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const live = useRef<DragState | null>(null);
  const pending = useRef<{ payload: DragPayload; x: number; y: number; type: string; timer: ReturnType<typeof setTimeout> | null } | null>(null);
  const suppressClick = useRef(false);
  const cb = useRef(o);
  useEffect(() => { cb.current = o; });

  const stop = useCallback(() => {
    if (pending.current?.timer) clearTimeout(pending.current.timer);
    pending.current = null;
    live.current = null;
    setDrag(null);
    document.body.classList.remove("select-none");
  }, []);

  const begin = useCallback((x: number, y: number) => {
    const p = pending.current;
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    pending.current = null;
    const st: DragState = { payload: p.payload, x, y, target: targetAt(x, y) };
    live.current = st;
    setDrag(st);
    document.body.classList.add("select-none");
    if (p.type !== "mouse") navigator.vibrate?.(12);
  }, []);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (p) {
        const d = Math.hypot(e.clientX - p.x, e.clientY - p.y);
        if (p.type === "mouse") { if (d > MOUSE_SLOP) begin(e.clientX, e.clientY); }
        else if (d > TOUCH_SLOP) stop(); // a swipe before the long press: the page scrolls, no drag
        return;
      }
      if (!live.current) return;
      const st = { ...live.current, x: e.clientX, y: e.clientY, target: targetAt(e.clientX, e.clientY) };
      live.current = st;
      setDrag(st);
      edgeScroll(e.clientX, e.clientY);
    };
    const up = () => {
      const st = live.current;
      if (pending.current) { stop(); return; }
      if (!st) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 50);
      stop();
      if (st.target && (cb.current.isAllowed?.(st.payload.key, st.target) ?? true)) cb.current.onDrop(st.payload.key, st.target);
    };
    const cancel = () => stop();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && (live.current || pending.current)) stop(); };
    // while a finger drags, the page must not scroll under it
    const touch = (e: TouchEvent) => { if (live.current) e.preventDefault(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    window.addEventListener("touchmove", touch, { passive: false });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("touchmove", touch);
    };
  }, [begin, stop]);

  /** Props for a draggable card; `enabled: false` = an ordinary card (click still works). */
  const bind = useCallback((payload: DragPayload, enabled: boolean) => {
    if (!enabled) return { "data-drag": "off" } as const;
    return {
      "data-drag": "on",
      style: { WebkitTouchCallout: "none", touchAction: "manipulation" } as CSSProperties,
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.button !== 0 || live.current) return;
        const type = e.pointerType || "mouse";
        const x = e.clientX, y = e.clientY;
        pending.current = { payload, x, y, type, timer: type === "mouse" ? null : setTimeout(() => begin(x, y), LONG_PRESS_MS) };
      },
      onClickCapture: (e: ReactMouseEvent) => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); } },
      onContextMenu: (e: ReactMouseEvent) => { if (pending.current || live.current) e.preventDefault(); },
    };
  }, [begin]);

  const allowed = drag?.target ? (o.isAllowed?.(drag.payload.key, drag.target) ?? true) : false;
  return { drag, bind, allowed, cancel: stop };
}

/** Highlight of a drop cell while a card is over it. */
export function dropClass(drag: DragState | null, day: string | null, allowed: boolean, hour?: number): string | undefined {
  if (!drag?.target || drag.target.day !== day) return undefined;
  if (hour !== undefined && drag.target.time?.slice(0, 2) !== String(hour).padStart(2, "0")) return undefined;
  return allowed ? "bg-primary/10 ring-2 ring-inset ring-primary" : "bg-bad/5 ring-2 ring-inset ring-bad/60";
}

/** The card under the finger: its title and where it will land. */
export function DragGhost({ drag, allowed, where }: { drag: DragState | null; allowed: boolean; where?: string }) {
  if (!drag || typeof document === "undefined") return null;
  return createPortal(
    <div aria-hidden className={clsx("pointer-events-none fixed z-toast max-w-56 -translate-x-1/2 -translate-y-[120%] rounded-lg border bg-white px-2.5 py-1.5 text-xs shadow-pop", allowed ? "border-primary" : "border-bad/60")}
      style={{ left: drag.x, top: drag.y }}>
      <span className="block truncate font-semibold text-ink">{drag.payload.label}</span>
      {where && <span className={clsx("num block", allowed ? "text-primary" : "text-bad-text")}>{where}</span>}
    </div>,
    document.body,
  );
}
