"use client";
import { errorMessage } from "@/lib/api-client";
import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { Icon } from "../ui";
import { STATUS_DOT_CLASS, STATUS_TONE_CLASS, type StatusOption, type StatusTone } from "./status-pill";

/**
 * Плашка, которая открывает меню статусов. Клавиши: стрелки, цифры 1–9 (выбор по номеру), Enter, Esc.
 * `onSelect` может бросить ошибку (меню остаётся, текст ошибки виден под плашкой).
 */
export function StatusMenu<V extends string>({ value, options, onSelect, disabled, label = "Статус" }: {
  value: V; options: StatusOption<V>[]; onSelect: (v: V) => void | Promise<void>; disabled?: boolean; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const cur = options.find((o) => o.value === value) ?? { value, label: value, tone: "neutral" as StatusTone };

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open]);

  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const pick = async (o: StatusOption<V>) => {
    if (o.value === value) return close();
    try { setErr(null); close(); await onSelect(o.value); } catch (e) { setErr(errorMessage(e, "Не удалось сменить статус")); }
  };

  return (
    <span className="relative inline-block">
      <button ref={btn} type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-controls={id} aria-label={`${label}: ${cur.label}. Изменить`}
        onClick={() => setOpen((v) => !v)}
        className={clsx("chip min-h-[28px] gap-1.5 transition-colors duration-fast hover:brightness-95 disabled:cursor-default", STATUS_TONE_CLASS[cur.tone])}>
        <span className={clsx("h-1.5 w-1.5 rounded-full", STATUS_DOT_CLASS[cur.tone])} aria-hidden />
        {cur.label}
        {!disabled && <Icon name="chevron" className={clsx("h-3 w-3 rotate-90 opacity-70")} />}
      </button>
      {err && <span role="alert" className="mt-1 block text-small text-bad-text">{err}</span>}
      {open && (
        <>
          <div className="fixed inset-0 z-menu" onClick={() => close(false)} />
          <div ref={list} id={id} role="menu" aria-label={label}
            className="absolute left-0 z-menu mt-1.5 w-56 overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-pop"
            onKeyDown={(e) => {
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
              const i = items.indexOf(document.activeElement as HTMLElement);
              if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
              else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
              else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
              else if (e.key === "Tab") close(false);
              else if (/^[1-9]$/.test(e.key) && options[Number(e.key) - 1]) { e.preventDefault(); void pick(options[Number(e.key) - 1]); }
            }}>
            {options.map((o, i) => (
              <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} onClick={() => void pick(o)}
                className="flex min-h-[40px] w-full items-center gap-2.5 px-3 text-left text-sm hover:bg-stone focus-visible:bg-stone">
                <span className={clsx("h-2 w-2 shrink-0 rounded-full", STATUS_DOT_CLASS[o.tone])} aria-hidden />
                <span className={clsx("flex-1", o.value === value && "font-semibold")}>{o.label}</span>
                {o.value === value ? <Icon name="check" className="h-4 w-4 text-primary" /> : <span className="kbd">{i + 1}</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </span>
  );
}
