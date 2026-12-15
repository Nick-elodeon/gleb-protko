"use client";
/**
 * The ONE grid of material photos, split by day (newest first; the day is the capture date, else the upload date — the same as «Фото и видео»): used by the plan «Реализовать» screen (multi-pick, numbered) and by the
 * carousel slide photo picker (single pick). Lazy thumbnails; the caller decides what «picked» means and what badge a photo gets.
 * `preview` (owner 15.12, «Реализовать»): a tap on the photo opens it large (media-preview.tsx, ← → through the grid, «Выбрать» /
 * «Убрать из выбора»); the round mark in the corner is the separate pick button (with the number in the order) and never opens it.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { DateSections } from "@/components/ui/date-sections";
import { groupByDay } from "@/lib/ui/date-groups";
import { MediaPreview, type PreviewItem } from "@/components/content/media-preview";
import type { MaterialPhoto } from "@/lib/pool/business-photos";

const photoAt = (p: MaterialPhoto) => p.at ?? p.createdAt;
/** A photo as the preview shows it. Pure. */
export const photoPreviewItem = (p: MaterialPhoto): PreviewItem => ({
  key: p.assetId, kind: "photo", name: p.name || p.description?.slice(0, 60) || t("montage.preview.photo"), poster: p.thumb, src: p.src, createdAt: p.capturedAt ?? p.at ?? p.createdAt, description: p.description,
});

/**
 * A photo tile with a preview: [the photo → preview] and, over its corner, [○ / ① → pick] — siblings, never nested. No hooks: the tests call
 * it directly.
 */
export function PhotoTile({ p, on, badge, mark, testid, onPreview, onPick, onPointerDown }: {
  p: MaterialPhoto; on: boolean; badge: ReactNode; mark: ReactNode; testid: string; onPreview: (e: ReactMouseEvent) => void; onPick: (e: ReactMouseEvent) => void;
  /** the grid's «was it a real click» tracking (a scroll or a drag ending on a photo is not a click) */ onPointerDown?: (e: ReactPointerEvent) => void;
}) {
  const label = p.name || p.description || t("montage.preview.photo");
  return (
    <div className={clsx("relative aspect-[4/5] w-full overflow-hidden rounded-lg bg-stone-2 ring-offset-2 transition", on && "ring-2 ring-primary")} onPointerDown={onPointerDown}>
      <button type="button" onClick={onPreview} title={p.description ?? ""} aria-label={t("montage.preview.open", { name: label })} data-testid={`${testid}-open`}
        className="block h-full w-full hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.thumb} alt={p.description ?? ""} loading="lazy" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
      </button>
      <button type="button" onClick={onPick} aria-pressed={on} data-testid={testid} data-asset={p.assetId}
        aria-label={on ? t("montage.preview.deselect", { name: label }) : t("montage.preview.select", { name: label })}
        className={clsx("absolute right-1 top-1 flex h-9 min-w-9 items-center justify-center rounded-full border-2 px-1 text-xs font-bold shadow",
          on ? "border-white bg-primary text-white" : "border-white bg-ink/30 text-white hover:bg-ink/50")}>
        {on ? (badge != null && badge !== false ? badge : "✓") : <span className="sr-only">{t("montage.preview.pick")}</span>}
      </button>
      {mark != null && mark !== false && <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded-md bg-white/90 px-1.5 py-0.5 text-center text-micro font-semibold text-ink">{mark}</span>}
    </div>
  );
}

export function MaterialPhotoGrid({ photos, picked, onPick, badge, mark, gridClass = "grid grid-cols-3 gap-2 sm:grid-cols-5", testid = "realise-photo", showMonths = false, preview }: {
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
  /** a tap opens the photo large; the corner mark picks. `blocked`: why an unpicked photo cannot be picked now (the pick is full) */
  preview?: { pickedCount?: number; blocked?: (p: MaterialPhoto) => string | null };
}) {
  const [at, setAt] = useState<number | null>(null);
  // the preview's ← → go in the order the grid shows (by day)
  const withPreview = !!preview;
  const ordered = useMemo(() => (withPreview ? groupByDay(photos, photoAt).flatMap((g) => g.items) : []), [photos, withPreview]);
  const items = useMemo(() => ordered.map(photoPreviewItem), [ordered]);
  const byKey = useMemo(() => new Map(ordered.map((p) => [p.assetId, p])), [ordered]);
  // round 4: a photo is picked by an explicit click only — never by a wheel / trackpad scroll or a drag that ends on it
  const down = useRef<{ x: number; y: number } | null>(null);
  const scrolledAt = useRef(0);
  useEffect(() => {
    const mark = () => { scrolledAt.current = Date.now(); };
    window.addEventListener("wheel", mark, { passive: true }); window.addEventListener("scroll", mark, { passive: true, capture: true });
    return () => { window.removeEventListener("wheel", mark); window.removeEventListener("scroll", mark, { capture: true }); };
  }, []);
  const onDown = (e: ReactPointerEvent) => { down.current = { x: e.clientX, y: e.clientY }; };
  const intended = (e: ReactMouseEvent) => {
    if (e.detail === 0) return true; // keyboard (Enter / Space)
    const d = down.current; down.current = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) return false;
    return Date.now() - scrolledAt.current > 250;
  };
  const grid = (
    <DateSections items={photos} at={(p) => p.at ?? p.createdAt} keyOf={(p) => p.assetId} showMonths={showMonths} gridClass={gridClass}
      render={(p) => {
        const on = picked(p), b = badge?.(p), m = mark?.(p);
        if (preview) {
          return <PhotoTile p={p} on={on} badge={b} mark={m} testid={testid} onPointerDown={onDown} onPreview={(e) => { if (intended(e)) setAt(ordered.indexOf(p)); }} onPick={(e) => { if (intended(e)) onPick(p); }} />;
        }
        return (
          <button type="button" onPointerDown={onDown} onClick={(e) => { if (intended(e)) onPick(p); }} aria-pressed={on} title={p.description ?? ""} data-testid={testid} data-asset={p.assetId}
            className={clsx("relative block aspect-[4/5] w-full overflow-hidden rounded-lg bg-stone-2 ring-offset-2 transition", on ? "ring-2 ring-primary" : "hover:opacity-90")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.thumb} alt={p.description ?? ""} loading="lazy" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
            {b != null && b !== false && <span className="absolute left-1.5 top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-white">{b}</span>}
            {m != null && m !== false && <span className="absolute inset-x-1 bottom-1 truncate rounded-md bg-white/90 px-1.5 py-0.5 text-center text-micro font-semibold text-ink">{m}</span>}
          </button>
        );
      }} />
  );
  if (!preview) return grid;
  return (
    <>
      {grid}
      <MediaPreview items={items} at={at} onAt={setAt} pickedCount={preview.pickedCount}
        picked={(it) => { const p = byKey.get(it.key); return !!p && picked(p); }}
        order={(it) => { const p = byKey.get(it.key); const b = p ? badge?.(p) : null; return typeof b === "number" ? b : null; }}
        blocked={(it) => { const p = byKey.get(it.key); return p ? preview.blocked?.(p) ?? null : null; }}
        onToggle={(it) => { const p = byKey.get(it.key); if (p) onPick(p); }} />
    </>
  );
}
