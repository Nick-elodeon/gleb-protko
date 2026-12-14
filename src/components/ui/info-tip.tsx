"use client";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import clsx from "clsx";
import { tipDictionary } from "@/lib/copy/terms";
import { currentLocale, t as tl, type Locale } from "@/i18n";

/** Словарь подсказок по `id` (`term.<ключ>`, `num.<ключ>`). Источник — `lib/copy/terms.ts` (П10); `registerTips()` дополняет. */
const EXTRA_TIPS: Record<string, string> = {};
const BASE_TIPS: Partial<Record<Locale, Record<string, string>>> = {};
/** Подсказки на языке запроса (RU или LV); `registerTips` перекрывает словарь. */
const tipFor = (id: string): string | undefined => EXTRA_TIPS[id] ?? (BASE_TIPS[currentLocale()] ??= tipDictionary(currentLocale()))[id];
export function registerTips(dict: Record<string, string>) { Object.assign(EXTRA_TIPS, dict); }

export const TIP_MAX = 240;
/** Подсказка ≤240 знаков: длиннее обрезаем по слову и ставим «…» (длинный текст — в «Подробнее»). */
export function clampTip(text: string, max = TIP_MAX): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:—-]+$/, "") + "…";
}
export function tipText(id?: string, text?: string): string | null {
  const t = text ?? (id ? tipFor(id) : undefined);
  return t ? clampTip(t) : null;
}
/** Сдвиг всплывашки по горизонтали, чтобы она не вылезла за экран (поля 8 px). */
export function popShift(left: number, right: number, vw: number, margin = 8): number {
  if (left < margin) return margin - left;
  if (right > vw - margin) return vw - margin - right;
  return 0;
}

export type InfoTipProps = { id?: string; text?: string; more?: string; label?: string; className?: string;
  /** Round 9: the label is also written next to the «?» («Как это работает»), so the circle is never a bare sign. */
  showLabel?: boolean };

/**
 * «?» (SPEC §6.3): кружок 20 px в зоне нажатия 44 px. Desktop: наведение и фокус; телефон: тап. Esc закрывает.
 * Всплывашка всегда в DOM (`aria-describedby`), скрыта атрибутом hidden.
 */
export function InfoTip({ id, text, more, label = tl("common.infoTip.label"), className, showLabel = false }: InfoTipProps) {
  const body = tipText(id, text);
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false); // открыто тапом/клавишей: наведение не закрывает
  const [dx, setDx] = useState(0);
  const root = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const r = pop.current?.getBoundingClientRect();
    if (r) setDx((d) => d + popShift(r.left, r.right, window.innerWidth));
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setPinned(false); } };
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) { setOpen(false); setPinned(false); } };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", away);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", away); };
  }, [open]);

  if (!body) return null;
  const popId = `${uid}-tip`;
  const style: CSSProperties = dx ? { transform: `translateX(${dx}px)` } : {};
  return (
    <span ref={root} className={clsx("relative inline-flex align-middle", className)}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") { setDx(0); setOpen(true); } }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse" && !pinned) setOpen(false); }}>
      <button type="button" aria-label={label} aria-describedby={popId} aria-expanded={open}
        onClick={() => { setDx(0); if (open && pinned) { setOpen(false); setPinned(false); } else { setOpen(true); setPinned(true); } }}
        onFocus={() => { setDx(0); setOpen(true); }}
        onBlur={() => { if (!pinned) setOpen(false); }}
        className={showLabel ? "-my-3 ml-1 inline-flex min-h-11 items-center gap-1 rounded-full text-small text-muted hover:text-ink" : "-m-3 inline-flex h-11 w-11 items-center justify-center rounded-full"}>
        <span aria-hidden className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-field-line bg-white text-micro font-semibold text-ink-2">?</span>
        {showLabel && <span aria-hidden className="underline decoration-dotted underline-offset-2">{label}</span>}
      </button>
      <span ref={pop} id={popId} role="tooltip" hidden={!open} style={style}
        className="absolute left-1/2 top-full z-menu mt-2 w-60 max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-xl border border-line bg-white p-3 text-left text-small font-normal text-ink shadow-pop">
        {body}
        {more && <> <a href={more} className="link">{tl("common.infoTip.more")}</a></>}
      </span>
    </span>
  );
}
