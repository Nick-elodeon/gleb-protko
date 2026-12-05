"use client";
/**
 * Full view of a studio material (photo or video from the pool, Telegram included): ← → / swipe, Esc, «Выбрать» without leaving.
 * Pool files come through /api/pool/<material>/preview (photo) and /original (video), the same private routes as «Материалы».
 */
import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { fmtDateTime } from "@/components/ui/datetime";

export type ViewerItem = { id: string; kind: "image" | "video" | "audio"; thumb?: string | null; src?: string; local?: string; key?: string; description: string | null; source: string; createdAt: string; capturedAt?: string | null; durationSec: number | null };

const materialOf = (it: ViewerItem) => /\/api\/pool\/([^/]+)\/(thumb|preview)/.exec(it.thumb ?? it.src ?? "")?.[1] ?? null;

/** Where the full picture / the playable video is. */
export function fullSrc(it: ViewerItem): string {
  if (it.local) return it.local;
  const m = materialOf(it);
  if (m) return it.kind === "video" ? `/api/pool/${m}/original` : `/api/pool/${m}/preview`;
  return it.src || (it.key ? `/api/files/${it.key}` : "");
}

export function StudioViewer({ items, index, onIndex, onClose, selected, onToggle }: {
  items: ViewerItem[]; index: number; onIndex: (i: number) => void; onClose: () => void; selected: string[]; onToggle: (id: string) => void;
}) {
  const it = items[index];
  const touch = useRef<{ x: number; y: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const prev = useCallback(() => { if (items.length > 1) onIndex((index - 1 + items.length) % items.length); }, [index, items.length, onIndex]);
  const next = useCallback(() => { if (items.length > 1) onIndex((index + 1) % items.length); }, [index, items.length, onIndex]);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", h, true);
    const ov = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h, true); document.body.style.overflow = ov; back?.focus?.(); };
  }, [onClose, prev, next]);

  if (!it || typeof document === "undefined") return null;
  const src = fullSrc(it);
  const picked = selected.indexOf(it.id);
  const when = it.capturedAt ? `Снято ${fmtDateTime(it.capturedAt)}` : `Добавлено ${fmtDateTime(it.createdAt)}`;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Просмотр материала" className="fixed inset-0 z-dialog flex flex-col bg-ink-950/95 text-white"
      onTouchStart={(e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchEnd={(e) => {
        const t0 = touch.current; touch.current = null;
        if (!t0) return;
        const dx = e.changedTouches[0].clientX - t0.x, dy = e.changedTouches[0].clientY - t0.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? next : prev)();
        else if (dy > 120 && Math.abs(dy) > Math.abs(dx)) onClose();
      }}>
      <div className="flex items-center gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate">
          {it.source === "telegram" && <Icon name="telegram" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />}
          {when} <span className="text-white/60">· {index + 1} из {items.length}</span>
        </span>
        <button ref={closeRef} type="button" className="btn-quiet !text-white hover:!bg-white/10" onClick={onClose} aria-label="Закрыть просмотр"><Icon name="x" className="h-5 w-5" /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2">
        {it.kind === "video"
          ? <video key={it.id} src={src} controls playsInline autoPlay preload="metadata" className="max-h-full max-w-full rounded-lg bg-black" aria-label="Видео" />
          : it.kind === "audio"
            ? <audio key={it.id} src={src} controls className="w-full max-w-md" />
            : <img key={it.id} src={src} alt={it.description ?? ""} className="max-h-full max-w-full rounded-lg object-contain" />}
        {items.length > 1 && <>
          <button type="button" onClick={prev} aria-label="Предыдущий" className="absolute left-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/10 p-3 hover:bg-white/20 sm:block"><Icon name="back" className="h-5 w-5" /></button>
          <button type="button" onClick={next} aria-label="Следующий" className="absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/10 p-3 hover:bg-white/20 sm:block"><Icon name="chevron" className="h-5 w-5" /></button>
        </>}
      </div>
      <div className="flex items-center gap-3 px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <p className="min-w-0 flex-1 truncate text-sm text-white/80">{it.description ?? ""}</p>
        <button type="button" onClick={() => onToggle(it.id)} aria-pressed={picked >= 0}
          className={clsx("min-h-[44px] rounded-full px-4 text-sm font-bold", picked >= 0 ? "bg-primary text-white" : "bg-white text-ink")}>
          {picked >= 0 ? `Выбрано · ${picked + 1}` : "Выбрать"}
        </button>
      </div>
    </div>,
    document.body,
  );
}
