"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";

/** Small dropdown for «Отложить ▾» / «Передать ▾»: closes on outside click and Esc. */
export function Drop({ label, children, className, big, onOpen }: { label: string; children: (close: () => void) => ReactNode; className?: string; big?: boolean; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", key, true); };
  }, [open]);
  return (
    <div ref={ref} className={clsx("relative", className)}>
      <button type="button" className={clsx("btn-quiet", big ? "min-h-[52px] w-full" : "min-h-[44px]")} aria-haspopup="menu" aria-expanded={open} onClick={() => { if (!open) onOpen?.(); setOpen((v) => !v); }}>{label} <span aria-hidden>▾</span></button>
      {open && <div role="menu" className="absolute bottom-full left-0 z-menu mb-1 min-w-[220px] rounded-xl border border-line bg-white p-1 shadow-pop sm:bottom-auto sm:top-full sm:mb-0 sm:mt-1">{children(() => setOpen(false))}</div>}
    </div>
  );
}

export const MenuItem = ({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) => (
  <button type="button" role="menuitem" disabled={disabled} className="flex min-h-[44px] w-full items-center rounded-lg px-3 text-left text-sm hover:bg-stone disabled:opacity-50" onClick={onClick}>{children}</button>
);
