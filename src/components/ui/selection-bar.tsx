"use client";
/**
 * Plaque at the bottom centre that appears after the first pick in any grid with multi-select:
 * how many are picked, «Выбрать все», «Снять выбор» and the screen's own actions. On phones it sits above the bottom menu.
 */
import type { ReactNode } from "react";
import { useEffect } from "react";

export function SelectionBar({ count, total, onAll, onClear, children, label = "Выбрано" }: {
  count: number; total?: number; onAll?: () => void; onClear: () => void; children?: ReactNode; label?: string;
}) {
  // Esc clears the selection, as in file managers
  useEffect(() => {
    if (!count) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("input,textarea,[role=dialog]")) onClear(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [count, onClear]);
  // room under the page so the plaque never covers the last row of the grid
  useEffect(() => {
    if (!count) return;
    const prev = document.body.style.paddingBottom;
    document.body.style.paddingBottom = "96px";
    return () => { document.body.style.paddingBottom = prev; };
  }, [count]);
  if (!count) return null;
  return (
    <>
      <div role="region" aria-label={label}
        className="fixed left-1/2 z-fab flex w-[min(calc(100vw-24px),720px)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border border-line bg-white/95 px-3 py-2 text-sm shadow-pop backdrop-blur bottom-[calc(80px+env(safe-area-inset-bottom))] sm:bottom-6 lg:ml-[116px]">
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-primary px-2 text-xs font-bold text-white" aria-live="polite">{count}</span>
        <span className="font-semibold">{label}{total ? ` из ${total}` : ""}</span>
        {onAll && total !== undefined && count < total && <button type="button" className="btn-quiet" onClick={onAll}>Выбрать все</button>}
        <button type="button" className="btn-quiet" onClick={onClear}>Снять выбор</button>
        {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
      </div>
    </>
  );
}
