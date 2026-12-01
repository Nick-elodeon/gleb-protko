"use client";
/**
 * A grid split by day with month headings (Riga time). The month heading sticks under the top bar while scrolling,
 * so it is always clear which period is on screen. Optional «Выбрать день» for grids with multi-select.
 */
import type { ReactNode } from "react";
import { dayLabel, groupByDay, monthLabel } from "@/lib/ui/date-groups";

export function DateSections<T>({ items, at, keyOf, render, gridClass, dayPicked, onPickDay, showMonths = true }: {
  items: T[];
  at: (x: T) => string | Date | null | undefined;
  keyOf: (x: T) => string;
  render: (x: T) => ReactNode;
  gridClass: string;
  /** all / some / none of the day is selected */
  dayPicked?: (xs: T[]) => "all" | "some" | "none";
  onPickDay?: (xs: T[], on: boolean) => void;
  showMonths?: boolean;
}) {
  const groups = groupByDay(items, at);
  return (
    <div className="space-y-5">
      {groups.map((g) => {
        const state = dayPicked?.(g.items) ?? "none";
        return (
          <section key={g.day} aria-label={g.day === "0000-00-00" ? "Без даты" : dayLabel(g.day)}>
            {showMonths && g.newMonth && g.day !== "0000-00-00" && (
              <h2 className="sticky top-14 z-sticky -mx-1 mb-2 bg-stone/95 px-1 py-1.5 text-base font-bold backdrop-blur">{monthLabel(g.month)}</h2>
            )}
            <div className="mb-2 flex items-center gap-2 text-sm">
              <span className="font-semibold">{g.day === "0000-00-00" ? "Без даты" : dayLabel(g.day)}</span>
              <span className="text-muted">{g.items.length}</span>
              {onPickDay && (
                <button type="button" className="btn-quiet ml-auto py-0.5 text-xs" onClick={() => onPickDay(g.items, state !== "all")}>
                  {state === "all" ? "Снять день" : "Выбрать день"}
                </button>
              )}
            </div>
            <ul className={gridClass}>{g.items.map((x) => <li key={keyOf(x)}>{render(x)}</li>)}</ul>
          </section>
        );
      })}
    </div>
  );
}
