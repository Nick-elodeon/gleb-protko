"use client";
/**
 * «?» — why a number is what it is. A real popover (not the browser `title`): opens on hover (and stays open while the pointer
 * is on the button or on the popover), on click / tap (toggles; works on touch screens) and on keyboard focus; closes on
 * Escape, on leaving, on a tap outside. Positioned `fixed` from the button, so table containers with overflow never clip it.
 * The text is always in the page (hidden while closed) for screen readers and tests.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { t } from "@/i18n";

export function Why({ text }: { text: string | null | undefined }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const place = useCallback(() => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const w = Math.min(320, window.innerWidth - 16);
    const left = Math.max(8, Math.min(b.left + b.width / 2 - w / 2, window.innerWidth - w - 8));
    const above = b.bottom + 140 > window.innerHeight && b.top > 160;
    setPos({ left, top: above ? b.top - 6 : b.bottom + 6, above });
  }, []);
  const show = useCallback(() => { if (closeTimer.current) clearTimeout(closeTimer.current); place(); setOpen(true); }, [place]);
  const hideSoon = useCallback(() => {
    if (pinned) return;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  }, [pinned]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const n = e.target as Node;
      if (btn.current?.contains(n) || pop.current?.contains(n)) return;
      setOpen(false); setPinned(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setPinned(false); btn.current?.focus(); } };
    const onMove = () => place();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open, place]);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

  if (!text) return null;
  return (
    <span className="relative ml-1 inline-flex align-middle" data-why="">
      <button ref={btn} type="button" aria-label={t("estimates.ui.why")} aria-expanded={open} aria-describedby={id}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-line bg-white text-micro leading-none text-muted hover:border-ink hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink"
        onPointerEnter={(e) => { if (e.pointerType === "mouse") show(); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") hideSoon(); }}
        onFocus={show}
        onBlur={() => { if (!pinned) hideSoon(); }}
        onClick={(e) => { e.preventDefault(); if (open && pinned) { setOpen(false); setPinned(false); } else { setPinned(true); show(); } }}>?</button>
      <div ref={pop} id={id} role="tooltip" hidden={!open}
        onPointerEnter={() => { if (closeTimer.current) clearTimeout(closeTimer.current); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") hideSoon(); }}
        style={pos ? { position: "fixed", left: pos.left, top: pos.top, transform: pos.above ? "translateY(-100%)" : undefined, width: "min(320px, calc(100vw - 16px))" } : undefined}
        className="z-menu whitespace-normal rounded-lg border border-line bg-white p-2.5 text-left text-small font-normal leading-snug text-ink shadow-lg">
        {text}
      </div>
    </span>
  );
}
