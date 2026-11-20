"use client";
import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Icon } from "../ui";
import { createInline, type InlineOpts } from "./inline-edit-core";

export type InlineEditProps = {
  value: string;
  onSave: (next: string) => void | Promise<void>;
  /** Название поля для скринридера: «Название задачи». */
  label: string;
  type?: "text" | "textarea" | "number" | "email" | "tel" | "url";
  placeholder?: string;
  /** Как показывать значение вне правки. */
  display?: (v: string) => ReactNode;
  validate?: (next: string) => string | null;
  required?: boolean;
  /** Заблокировано: серым, с замком и пояснением. */
  locked?: boolean;
  lockedReason?: string;
  className?: string;
  inputClassName?: string;
  /** Показывать «Сохранено ✓» рядом (по умолчанию да). */
  showSaved?: boolean;
};

/**
 * Клик → поле → Enter или уход из поля сохраняет, Esc отменяет. «Сохранено ✓» в aria-live на 2 с.
 * Ошибка — красная рамка и текст под полем, введённое не теряется. В textarea Enter — перенос, ⌘/Ctrl+Enter — сохранить.
 */
export function InlineEdit({ value, onSave, label, type = "text", placeholder = "Добавить", display, validate, required, locked, lockedReason, className, inputClassName, showSaved = true }: InlineEditProps) {
  const [, force] = useReducer((n: number) => n + 1, 0);
  const opts = useRef<InlineOpts>({ value, onSave, validate, required });
  opts.current.onSave = onSave; opts.current.validate = validate; opts.current.required = required; // колбэки всегда свежие
  const ctl = useRef<ReturnType<typeof createInline> | null>(null);
  if (!ctl.current) ctl.current = createInline(opts.current, () => force());
  const c = ctl.current;
  const el = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const errId = useId();
  const [flash, setFlash] = useState(false);

  // свежее значение извне (другой человек поменял, router.refresh) — подхватываем и подсвечиваем на 2 с
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current !== value) { c.setValue(value); if (c.state.phase === "idle") { setFlash(true); const t = setTimeout(() => setFlash(false), 2000); prev.current = value; return () => clearTimeout(t); } prev.current = value; }
  }, [value, c]);

  const s = c.state;
  const [savedVisible, setSavedVisible] = useState(false);
  useEffect(() => {
    if (!s.savedAt) return;
    setSavedVisible(true);
    const t = setTimeout(() => setSavedVisible(false), 2000);
    return () => clearTimeout(t);
  }, [s.savedAt]);
  useEffect(() => { if (s.phase === "editing") { el.current?.focus(); el.current?.select?.(); } }, [s.phase === "editing"]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = value.trim() === "" ? <span className="text-muted/70">{placeholder}</span> : display ? display(value) : value;
  const live = <span role="status" aria-live="polite" className={savedVisible && showSaved ? "ml-2 inline-flex items-center gap-0.5 text-small font-medium text-ok-text" : "sr-only"}>
    {savedVisible && <><Icon name="check" className="h-3 w-3" />Сохранено</>}
  </span>;

  if (locked) {
    return (
      <span className={clsx("inline-flex items-center gap-1.5 text-muted", className)} title={lockedReason}>
        <span>{value.trim() ? (display ? display(value) : value) : "—"}</span>
        <Icon name="pin" className="h-3.5 w-3.5 shrink-0" />
        <span className="sr-only">Заблокировано{lockedReason ? `: ${lockedReason}` : ""}</span>
      </span>
    );
  }

  if (s.phase === "idle") {
    return (
      <span className={clsx("-mx-1.5 inline-flex max-w-full items-center", className)}>
        <button type="button" onClick={() => c.start()} aria-label={`${label}: ${value.trim() || "не заполнено"}. Изменить`}
          className={clsx("min-w-0 max-w-full rounded-chip px-1.5 py-0.5 text-left transition-colors duration-fast hover:bg-surface-sunken", flash && "saved-flash")}>
          <span className={clsx("block min-w-0 break-words", type === "textarea" && "whitespace-pre-wrap")}>{shown}</span>
        </button>
        {live}
      </span>
    );
  }

  const busy = s.phase === "saving";
  const common = {
    ref: el as never, value: s.draft, disabled: busy, placeholder: placeholder === "Добавить" ? "" : placeholder,
    "aria-label": label, "aria-invalid": !!s.error, "aria-describedby": s.error ? errId : undefined,
    className: clsx("input", s.error && "border-bad focus:border-bad focus:ring-bad/15", inputClassName),
    onChange: (e: { target: { value: string } }) => c.change(e.target.value),
    onBlur: () => { void c.commit(); },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); c.cancel(); }
      else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (type !== "textarea" || e.metaKey || e.ctrlKey)) { e.preventDefault(); void c.commit(); }
    },
  };
  return (
    <span className={clsx("block w-full", className)}>
      {type === "textarea" ? <textarea rows={3} {...common} /> : <input type={type} inputMode={type === "number" ? "decimal" : undefined} {...common} />}
      {s.error && <span id={errId} role="alert" className="mt-1 block text-small text-bad-text">{s.error}</span>}
      {live}
    </span>
  );
}
