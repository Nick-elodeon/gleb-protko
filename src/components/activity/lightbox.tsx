"use client";
/** Lightbox (SPEC §2.3): swipe / ← →, caption, tag, «Скачать», «Удалить» (toast «Вернуть»). */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Icon } from "../ui";
import { useToast } from "../ui/toast";
import { api } from "@/lib/api-client";
import type { AttachmentDTO } from "@/lib/activity/types";
import { FileIcon, bytes, fullTime } from "./shared";

export type LightboxProps = {
  items: AttachmentDTO[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  tags?: string[];
  /** Called after a change on the server (tag, caption, delete, restore). */
  onChanged?: () => void;
  readOnly?: boolean;
  /** «Показать клиенту» (заказ и КП, 4A): переключатель видимости файла на публичной странице. */
  clientToggle?: boolean;
};

export function Lightbox({ items, index, onIndex, onClose, tags = [], onChanged, readOnly, clientToggle }: LightboxProps) {
  const toast = useToast();
  const a = items[index];
  const [label, setLabel] = useState(a?.label ?? "");
  const touch = useRef<{ x: number; y: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const prev = useCallback(() => items.length > 1 && onIndex((index - 1 + items.length) % items.length), [index, items.length, onIndex]);
  const next = useCallback(() => items.length > 1 && onIndex((index + 1) % items.length), [index, items.length, onIndex]);

  useEffect(() => { setLabel(a?.label ?? ""); }, [a?.id, a?.label]);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") { if (e.key === "Escape") (e.target as HTMLElement).blur(); return; }
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", h, true);
    const ov = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h, true); document.body.style.overflow = ov; back?.focus?.(); };
  }, [onClose, prev, next]);

  if (!a || typeof document === "undefined") return null;

  async function save(p: { tag?: string | null; label?: string | null; clientVisible?: boolean }) {
    try { await api(`/api/attachments/${a.id}`, { method: "PATCH", body: p }); onChanged?.(); toast.ok("Сохранено"); } catch (e) { toast.error(e); }
  }
  async function remove() {
    const id = a.id;
    try {
      await api(`/api/attachments/${id}`, { method: "DELETE" });
      if (items.length <= 1) onClose(); else onIndex(Math.min(index, items.length - 2));
      onChanged?.();
      toast.show({ text: "Файл удалён", tone: "ok", ms: 8000, action: { label: "Вернуть", onClick: () => { void api(`/api/attachments/${id}/restore`, { method: "POST" }).then(() => onChanged?.(), (e) => toast.error(e)); } } });
    } catch (e) { toast.error(e); }
  }
  const isImg = /^image\/(jpeg|png|webp|gif)/.test(a.mime);

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Просмотр: ${a.name}`} className="fixed inset-0 z-dialog flex flex-col bg-ink-950/95 text-white"
      onTouchStart={(e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchEnd={(e) => {
        const t = touch.current; touch.current = null;
        if (!t) return;
        const dx = e.changedTouches[0].clientX - t.x, dy = e.changedTouches[0].clientY - t.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? next : prev)();
        else if (dy > 120 && Math.abs(dy) > Math.abs(dx)) onClose();
      }}>
      <div className="flex items-center gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate">{a.name} <span className="text-white/60">· {index + 1} из {items.length}</span></span>
        <a className="btn-quiet !text-white hover:!bg-white/10" href={`${a.url}?download=1`} download>Скачать</a>
        {!readOnly && a.canDelete && <button type="button" className="btn-quiet !text-white hover:!bg-white/10" onClick={remove}>Удалить</button>}
        <button ref={closeRef} type="button" className="btn-quiet !text-white hover:!bg-white/10" onClick={onClose} aria-label="Закрыть просмотр"><Icon name="x" className="h-5 w-5" /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        {items.length > 1 && <button type="button" onClick={prev} aria-label="Предыдущий файл" className="absolute left-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/10 p-3 hover:bg-white/20 sm:block"><Icon name="back" className="h-5 w-5" /></button>}
        {isImg
          // eslint-disable-next-line @next/next/no-img-element
          ? <img key={a.id} src={a.url} alt={a.label || a.name} className="max-h-full max-w-full select-none object-contain" draggable={false} />
          : /^video\/(mp4|quicktime)/.test(a.mime)
            ? <video key={a.id} src={a.url} controls className="max-h-full max-w-full" />
            : <div className="w-56 overflow-hidden rounded-xl"><div className="h-40"><FileIcon mime={a.mime} /></div><a className="btn-primary mt-3 w-full justify-center" href={`${a.url}?download=1`} download>Скачать · {bytes(a.bytes)}</a></div>}
        {items.length > 1 && <button type="button" onClick={next} aria-label="Следующий файл" className="absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/10 p-3 hover:bg-white/20 sm:block"><Icon name="chevron" className="h-5 w-5" /></button>}
      </div>
      <div className="space-y-2 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2 text-sm">
        {!readOnly && (
          <>
            <input className="w-full rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-white placeholder:text-white/50 focus:border-white/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              value={label} placeholder="Подпись…" aria-label="Подпись к файлу" maxLength={200}
              onChange={(e) => setLabel(e.target.value)}
              onBlur={() => { if ((a.label ?? "") !== label.trim()) void save({ label: label.trim() || null }); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
            {clientToggle && isImg && (
              <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-white/20 px-3 py-2">
                <input type="checkbox" className="h-5 w-5" checked={!!a.clientVisible} onChange={(e) => void save({ clientVisible: e.target.checked })} />
                <span><span className="font-semibold">Показать клиенту</span><span className="block text-xs text-white/60">Фото увидит клиент на странице статуса заказа по его ссылке.</span></span>
              </label>
            )}
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Тег">
                {tags.map((t) => (
                  <button key={t} type="button" aria-pressed={a.tag === t} onClick={() => save({ tag: a.tag === t ? null : t })}
                    className={clsx("rounded-md border px-2.5 py-1 text-xs", a.tag === t ? "border-white bg-white text-ink" : "border-white/30 text-white hover:bg-white/10")}>{t}</button>
                ))}
              </div>
            )}
          </>
        )}
        {readOnly && a.label && <p>{a.label}</p>}
        <p className="text-xs text-white/60">{a.createdBy?.name ?? "—"} · {fullTime(a.createdAt)} · {bytes(a.bytes)}{a.origin !== "files" ? ` · ${a.origin === "comment" ? "из комментария" : "из чек-листа"}` : ""}</p>
      </div>
    </div>,
    document.body,
  );
}
