"use client";
import { useId, useRef, useState } from "react";
import clsx from "clsx";
import { Icon } from "../ui";
import { t } from "@/i18n";

const pad = (n: number) => String(n).padStart(2, "0");
const toRu = (ymd: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };
function fromRu(s: string): string | null {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const [d, mo, y] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}
function mask(raw: string) {
  const d = raw.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}.${d.slice(2)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 4)}.${d.slice(4)}`;
}

/**
 * Дата без времени вместо `<input type="date">`: «ДД.ММ.ГГГГ» текстом на любом устройстве (родное поле показывало «11/22/2026»).
 * Значение наружу — «ГГГГ-ММ-ДД» (как у родного поля), пустая строка, пока дата неполная. Те же `value` / `defaultValue` / `name`.
 */
export function DateInput({ value, defaultValue, onChange, id, name, min, max, required, disabled, className, "aria-label": ariaLabel }: {
  value?: string; defaultValue?: string; onChange?: (e: { target: { value: string } }) => void;
  id?: string; name?: string; min?: string; max?: string; required?: boolean; disabled?: boolean; className?: string; "aria-label"?: string;
}) {
  const uid = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [inner, setInner] = useState(defaultValue ?? "");
  const [text, setText] = useState(toRu(value ?? defaultValue ?? ""));
  const [lastValue, setLastValue] = useState(value);
  const ymd = value ?? inner;
  // значение пришло извне и не совпадает с тем, что набрано: показываем его
  if (value !== lastValue) { setLastValue(value); if ((value ?? "") !== (fromRu(text) ?? "")) setText(toRu(value ?? "")); }
  const ok = !text || !!fromRu(text);
  const set = (v: string) => {
    setText(v);
    const y = fromRu(v) ?? "";
    setInner(y);
    onChange?.({ target: { value: y } });
  };
  return (
    <span className="relative block">
      <input id={id ?? uid} type="text" inputMode="numeric" autoComplete="off" placeholder="ДД.ММ.ГГГГ" maxLength={10} required={required} disabled={disabled}
        aria-label={ariaLabel} aria-invalid={!ok} pattern="\d{1,2}\.\d{1,2}\.\d{4}" title={t("shell.dateInput.hint")}
        className={clsx("input num pr-10", !ok && "border-bad", className)} value={text} onChange={(e) => set(mask(e.target.value))} />
      <button type="button" disabled={disabled} aria-label={t("shell.dateInput.pick")} onClick={() => picker.current?.showPicker?.()}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted hover:text-ink"><Icon name="calendar" className="h-4 w-4" /></button>
      <input ref={picker} type="date" tabIndex={-1} aria-hidden min={min} max={max} className="pointer-events-none absolute inset-0 opacity-0" value={ymd} onChange={(e) => set(toRu(e.target.value))} />
      {name && <input type="hidden" name={name} value={ymd} />}
    </span>
  );
}
