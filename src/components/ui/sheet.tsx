"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Icon } from "../ui";

/** Что делает клавиша в открытой панели. Вынесено, чтобы проверять без браузера. */
export type SheetKeyAction = "close" | "prev" | "next" | null;
export function sheetKeyAction(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }, typing: boolean, modalOpen: boolean): SheetKeyAction {
  if (modalOpen || e.metaKey || e.ctrlKey || e.altKey) return null;
  if (e.key === "Escape") return typing ? null : "close"; // из поля Esc сначала отменяет правку (InlineEdit), панель закрывается следующим Esc
  if (typing) return null;
  if (e.key === "j" || e.key === "J") return "next";
  if (e.key === "k" || e.key === "K") return "prev";
  return null;
}

const isTyping = (el: EventTarget | null) => !!(el as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=true], [role=menu], [role=listbox]");

export type SheetProps = {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** Строка под заголовком: номер, бизнес, статус. */
  meta?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Кнопки в шапке справа (например «⋯»). */
  actions?: ReactNode;
  /** md = 560 px, lg = 720 px (по умолчанию). На телефоне всегда весь экран. */
  size?: "md" | "lg";
  /** Ссылка «Открыть на странице». */
  expandHref?: string;
  /** J/K: предыдущий и следующий элемент списка. */
  onPrev?: () => void;
  onNext?: () => void;
  className?: string;
};

/**
 * Боковая панель карточки: 720 px справа, на телефоне весь экран. Немодальная: список слева остаётся живым.
 * Esc закрывает (из поля — после отмены правки), J/K листают, фокус возвращается на элемент, открывший панель.
 */
export function Sheet({ open, onClose, title, meta, children, footer, actions, size = "lg", expandHref, onPrev, onNext, className }: SheetProps) {
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const cbs = useRef({ onClose, onPrev, onNext });
  cbs.current = { onClose, onPrev, onNext };
  // Портал есть только на клиенте: открытая по ссылке панель (`?open=`) рисуется после гидратации, иначе «Hydration failed».
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open || !mounted) return;
    const opener = document.activeElement as HTMLElement | null;
    const phone = window.matchMedia("(max-width: 639px)").matches;
    const prev = document.body.style.overflow;
    if (phone) document.body.style.overflow = "hidden";
    const raf = requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current)?.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      const a = sheetKeyAction(e, isTyping(e.target), !!document.querySelector("[data-modal-layer]"));
      if (!a) return;
      if (a === "close") { e.preventDefault(); cbs.current.onClose(); }
      else if (a === "next" && cbs.current.onNext) { e.preventDefault(); cbs.current.onNext(); }
      else if (a === "prev" && cbs.current.onPrev) { e.preventDefault(); cbs.current.onPrev(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [open, mounted]);

  if (!open || !mounted) return null;
  return createPortal(
    <section ref={panel} role="dialog" aria-modal="false" aria-labelledby={titleId} tabIndex={-1} data-sheet
      className={clsx("sheet-enter fixed inset-0 z-sheet-phone flex flex-col bg-white outline-none sm:inset-y-0 sm:top-14 sm:z-sheet sm:left-auto sm:right-0 sm:w-full sm:rounded-l-panel sm:border-l sm:border-line sm:shadow-sheet",
        size === "lg" ? "sm:max-w-sheet" : "sm:max-w-[560px]", className)}>
      <header className="flex items-start gap-2 border-b border-line px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6 sm:pt-4">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-panel font-semibold text-ink">{title}</h2>
          {meta && <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-muted">{meta}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {(onPrev || onNext) && (
            <>
              <button type="button" className="btn-quiet hidden min-h-[40px] min-w-[40px] sm:inline-flex" disabled={!onPrev} onClick={onPrev} aria-label="Предыдущий (K)" title="Предыдущий · K"><Icon name="up" className="h-4 w-4" /></button>
              <button type="button" className="btn-quiet hidden min-h-[40px] min-w-[40px] sm:inline-flex" disabled={!onNext} onClick={onNext} aria-label="Следующий (J)" title="Следующий · J"><Icon name="down" className="h-4 w-4" /></button>
            </>
          )}
          {expandHref && <Link href={expandHref} className="btn-quiet min-h-[40px] min-w-[40px]" aria-label="Открыть на странице" title="Открыть на странице"><Icon name="expand" className="h-4 w-4" /></Link>}
          {actions}
          <button type="button" className="btn-quiet -mr-2 min-h-[40px] min-w-[40px]" onClick={onClose} aria-label="Закрыть (Esc)" title="Закрыть · Esc"><Icon name="x" className="h-4 w-4" /></button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">{children}</div>
      {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">{footer}</footer>}
    </section>,
    document.body,
  );
}

/**
 * Состояние панели в URL: `?open=<id>`. Ссылка на открытую карточку работает, «назад» закрывает панель.
 * `const [id, open, close] = useSheetParam()`; остальные параметры адреса не трогаются.
 */
export function useSheetParam(key = "open"): [string | null, (id: string) => void, () => void] {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const value = sp.get(key);
  const set = useCallback((id: string | null) => {
    const q = new URLSearchParams(sp.toString());
    if (id === null) q.delete(key); else q.set(key, id);
    const s = q.toString();
    router.push(s ? `${path}?${s}` : path, { scroll: false });
  }, [router, path, sp, key]);
  return [value, useCallback((id: string) => set(id), [set]), useCallback(() => set(null), [set])];
}
