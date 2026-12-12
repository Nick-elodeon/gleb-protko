"use client";
/**
 * The ONE grid of material photos, split by day (newest first): used by the plan «Реализовать» screen (multi-pick, numbered) and by the
 * carousel slide photo picker (single pick). Lazy thumbnails; the caller decides what «picked» means and what badge a photo gets.
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import { DateSections } from "@/components/ui/date-sections";
import type { MaterialPhoto } from "@/lib/pool/business-photos";

export function MaterialPhotoGrid({ photos, picked, onPick, badge, mark, gridClass = "grid grid-cols-3 gap-2 sm:grid-cols-5", testid = "realise-photo", showMonths = false }: {
  photos: MaterialPhoto[];
  /** the photo has the «picked» ring */
  picked: (p: MaterialPhoto) => boolean;
  onPick: (p: MaterialPhoto) => void;
  /** top-left round badge (e.g. the number in the order) */
  badge?: (p: MaterialPhoto) => ReactNode;
  /** bottom caption chip (e.g. «уже в карусели») */
  mark?: (p: MaterialPhoto) => ReactNode;
  gridClass?: string;
  testid?: string;
  showMonths?: boolean;
}) {
  return (
    <DateSections items={photos} at={(p) => p.createdAt} keyOf={(p) => p.assetId} showMonths={showMonths} gridClass={gridClass}
      render={(p) => {
        const on = picked(p), b = badge?.(p), m = mark?.(p);
        return (
          <button type="button" onClick={() => onPick(p)} aria-pressed={on} title={p.description ?? ""} data-testid={testid} data-asset={p.assetId}
            className={clsx("relative block aspect-[4/5] w-full overflow-hidden rounded-lg bg-stone-2 ring-offset-2 transition", on ? "ring-2 ring-primary" : "hover:opacity-90")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.thumb} alt={p.description ?? ""} loading="lazy" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
            {b != null && b !== false && <span className="absolute left-1.5 top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-white">{b}</span>}
            {m != null && m !== false && <span className="absolute inset-x-1 bottom-1 truncate rounded-md bg-white/90 px-1.5 py-0.5 text-center text-micro font-semibold text-ink">{m}</span>}
          </button>
        );
      }} />
  );
}
