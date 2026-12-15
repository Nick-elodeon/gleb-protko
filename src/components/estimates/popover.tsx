"use client";
/**
 * Floating layers of the estimate editor: `Floating` — a box pinned to an anchor element (above or below it, kept inside the
 * window, follows scrolling), rendered into <body> so no table or sticky bar clips it and nothing under it moves when it opens;
 * `Menu` — the «…» menu on top of it (arrows, Enter, Esc). Both close on Escape and on a press outside.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";

type Place = { left: number; top: number; above: boolean; maxH: number };
/** Open layers, newest last: Escape closes only the top one (a formula card inside the delivery card closes first). */
const stack: object[] = [];

export function Floating({ anchor, open, onClose, children, width = 320, className, prefer = "below", label, role = "dialog", dark, keepOnOutside }: {
  anchor: React.RefObject<HTMLElement | null>; open: boolean; onClose: () => void; children: ReactNode; width?: number; className?: string;
  prefer?: "above" | "below"; label?: string; role?: "dialog" | "menu" | "tooltip"; dark?: boolean;
  /** Elements whose presses do not close it (the anchor always counts). */
  keepOnOutside?: React.RefObject<HTMLElement | null>[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Place | null>(null);
  const place = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect();
    if (!a) return;
    const w = Math.min(width, window.innerWidth - 16);
    const h = box.current?.offsetHeight ?? 160;
    const left = Math.max(8, Math.min(a.left + a.width / 2 - w / 2, window.innerWidth - w - 8));
    const roomBelow = window.innerHeight - a.bottom, roomAbove = a.top;
    const above = prefer === "above" ? roomAbove > h + 12 || roomAbove > roomBelow : !(roomBelow > h + 12) && roomAbove > roomBelow;
    // never clipped: the box scrolls inside the room it has (a card above the bottom bar, a long zone list)
    setPos({ left, top: above ? a.top - 6 : a.bottom + 6, above, maxH: Math.max(120, (above ? a.top : window.innerHeight - a.bottom) - 14) });
  }, [anchor, width, prefer]);
  useLayoutEffect(() => { if (open) place(); }, [open, place, children]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const me = {};
    stack.push(me);
    const down = (e: PointerEvent) => {
      const n = e.target as Node;
      if (box.current?.contains(n) || anchor.current?.contains(n) || keepOnOutside?.some((r) => r.current?.contains(n))) return;
      // a press inside a layer opened on top of this one (a formula card of a cell in this card) keeps it
      if (n instanceof Element && n.closest("[data-floating]") && stack[stack.length - 1] !== me) return;
      closeRef.current();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && stack[stack.length - 1] === me) { e.preventDefault(); closeRef.current(); } };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { stack.splice(stack.indexOf(me), 1); document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key, true); window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open, place, anchor, keepOnOutside]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div ref={box} role={role} aria-label={label} data-floating=""
      style={{ position: "fixed", left: pos?.left ?? -9999, top: pos?.top ?? -9999, width: `min(${width}px, calc(100vw - 16px))`, transform: pos?.above ? "translateY(-100%)" : undefined, maxHeight: pos?.maxH, overflowY: "auto" }}
      className={clsx("z-menu rounded-xl p-3 text-left text-small leading-snug shadow-pop", dark ? "bg-ink text-white" : "border border-line bg-white text-ink", className)}>
      {children}
    </div>,
    document.body,
  );
}

export type MenuItem = { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; hint?: string; /** Longer explanation on pointing. */ tip?: string };

/** «…» button with a menu: arrows move, Enter picks, Esc closes and returns focus to the button. */
export function Menu({ items, label, className, children }: { items: MenuItem[]; label: string; className?: string; children?: ReactNode }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) requestAnimationFrame(() => list.current?.querySelector<HTMLElement>("button:not([disabled])")?.focus()); }, [open]);
  const close = () => { setOpen(false); btn.current?.focus(); };
  const move = (e: React.KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
    if (e.key === "Tab") setOpen(false);
  };
  return (
    <>
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label}
        className={clsx("inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg text-muted hover:bg-stone hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink", className)}
        onClick={() => setOpen((v) => !v)}>{children ?? <span aria-hidden className="text-h leading-none">⋯</span>}</button>
      <Floating anchor={btn} open={open} onClose={close} width={240} role="menu" label={label} className="p-1">
        <div ref={list} onKeyDown={move} className="flex flex-col">
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" disabled={it.disabled} title={it.tip}
              className={clsx("flex min-h-9 items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-small hover:bg-stone focus:bg-stone focus:outline-none disabled:opacity-40", it.danger && "text-bad-text")}
              onClick={() => { setOpen(false); it.onClick(); }}>
              <span>{it.label}</span>{it.hint && <span className="text-micro text-muted">{it.hint}</span>}
            </button>
          ))}
        </div>
      </Floating>
    </>
  );
}
