"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Icon } from "../ui";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';

function focusables(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/** Общая механика модальных окон: фокус внутрь, Tab по кругу, Esc, возврат фокуса, блокировка прокрутки фона. */
function useModal(open: boolean, onClose: () => void, panel: React.RefObject<HTMLDivElement | null>, initialFocus?: React.RefObject<HTMLElement | null>) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const raf = requestAnimationFrame(() => {
      const el = panel.current;
      if (!el) return;
      const target = initialFocus?.current ?? el.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el).find((f) => f.dataset.dialogClose === undefined) ?? el;
      target.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      const el = panel.current;
      if (!el) return;
      // Только верхнее окно реагирует на клавиши (вложенные диалоги).
      const layers = document.querySelectorAll("[data-modal-layer]");
      if (layers[layers.length - 1] !== el.closest("[data-modal-layer]")) return;
      // round 4: an open «⋯» menu (inside the window or floating over it) takes Escape first — it closes itself, the window stays
      if (e.key === "Escape" && document.querySelector('[role="menu"]')) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeRef.current(); return; }
      if (e.key !== "Tab") return;
      const items = focusables(el);
      if (items.length === 0) { e.preventDefault(); el.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || active === el || !el.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !el.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open, panel, initialFocus]);
}

export type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** Скрыть заголовок визуально (он остаётся для скринридера), например у палитры. */
  hideTitle?: boolean;
  /** Не закрывать по клику на фон (формы с несохранённым вводом). */
  persistent?: boolean;
  align?: "center" | "top";
  initialFocus?: React.RefObject<HTMLElement | null>;
  /** Round 4: the focus lands on the title (the screen reader reads what opened), not in the first field. */
  focusTitle?: boolean;
  className?: string;
};

const SIZE = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-2xl" } as const;

function Layer({ children, onBackdrop, align = "center" }: { children: ReactNode; onBackdrop: () => void; align?: "center" | "top" | "bottom" }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div data-modal-layer className={clsx("fixed inset-0 z-dialog flex justify-center bg-ink/30 backdrop-blur-[1px]",
      align === "center" && "items-center p-4", align === "top" && "items-start px-4 pt-[12vh]", align === "bottom" && "items-end")}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onBackdrop(); }}>
      {children}
    </div>,
    document.body,
  );
}

/** Диалог: role=dialog, aria-modal, фокус-ловушка, Esc, возврат фокуса на кнопку-открывалку. */
export function Dialog({ open, onClose, title, description, children, footer, size = "md", hideTitle, persistent, align = "center", initialFocus, focusTitle, className }: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descId = useId();
  useModal(open, onClose, panel, focusTitle ? heading : initialFocus);
  if (!open) return null;
  return (
    <Layer onBackdrop={persistent ? () => {} : onClose} align={align}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descId : undefined} tabIndex={-1}
        className={clsx("flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-pop outline-none", SIZE[size], className)}>
        <div className={clsx("flex items-start gap-3", hideTitle ? "sr-only" : "px-5 pb-2 pt-5")}>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} ref={heading} tabIndex={focusTitle ? -1 : undefined} className="rounded-md text-h font-semibold text-ink outline-none focus-visible:ring-2 focus-visible:ring-primary/40">{title}</h2>
            {description && <p id={descId} className="sub mt-1">{description}</p>}
          </div>
          {!hideTitle && <button type="button" data-dialog-close onClick={onClose} className="btn-quiet -mr-2 -mt-1" aria-label="Закрыть"><Icon name="x" className="h-4 w-4" /></button>}
        </div>
        {children !== undefined && <div className={clsx("min-h-0 flex-1 overflow-y-auto", !hideTitle && "px-5 pb-4 pt-1")}>{children}</div>}
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-stone/60 px-5 py-3">{footer}</div>}
      </div>
    </Layer>
  );
}

/** Модальная шторка (выбор из списка, оплата): на телефоне выезжает снизу на всю ширину, на десктопе — панель справа. Та же фокус-ловушка. */
export function ModalSheet({ open, onClose, title, children, footer, side = "bottom", className }: {
  open: boolean; onClose: () => void; title: string; children?: ReactNode; footer?: ReactNode; side?: "bottom" | "right"; className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useModal(open, onClose, panel);
  if (!open) return null;
  const right = side === "right";
  return (
    <Layer onBackdrop={onClose} align="bottom">
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={clsx("flex flex-col overflow-hidden border border-line bg-white shadow-pop outline-none",
          right ? "fixed inset-y-0 right-0 w-full max-w-md rounded-none sm:rounded-l-2xl" : "max-h-[88dvh] w-full max-w-lg rounded-t-2xl pb-[env(safe-area-inset-bottom)] sm:mb-4 sm:rounded-2xl", className)}>
        {!right && <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-stone-3" aria-hidden />}
        <div className="flex items-center gap-3 px-5 pb-2 pt-3">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-h font-semibold text-ink">{title}</h2>
          <button type="button" data-dialog-close onClick={onClose} className="btn-quiet -mr-2 min-h-[40px] min-w-[40px]" aria-label="Закрыть"><Icon name="x" className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-stone/60 px-5 py-3">{footer}</div>}
      </div>
    </Layer>
  );
}

/** @deprecated Старое имя модальной шторки; панель карточки — `Sheet` из `./sheet`. */
export const Sheet = ModalSheet;
