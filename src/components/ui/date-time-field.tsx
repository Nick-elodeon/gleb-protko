"use client";
import { useId, useRef, useState, type ChangeEvent } from "react";
import { Icon } from "../ui";
import { fmtDateTime, rigaLocalToIso, toRigaLocalInput } from "./datetime";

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
function maskDate(raw: string) {
  const d = raw.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}.${d.slice(2)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 4)}.${d.slice(4)}`;
}
function maskTime(raw: string) {
  const d = raw.replace(/\D/g, "").slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
}

/**
 * Round 4: a real input mask. Typing into a full «14.12.2026» (or «18:00») overwrites the digit after the caret — no select-all needed —
 * and the caret stays where the person types (it no longer jumps to the end). Pure: the new text and caret from what the browser holds.
 */
export function maskedEdit(raw: string, caret: number, maxDigits: number, mask: (s: string) => string, inserted: boolean): { value: string; caret: number } {
  let text = raw;
  if (inserted && text.replace(/\D/g, "").length > maxDigits) {
    for (let i = caret; i < text.length; i++) if (/\d/.test(text[i]!)) { text = text.slice(0, i) + text.slice(i + 1); break; }
  }
  const before = text.slice(0, caret).replace(/\D/g, "").length;
  const value = mask(text);
  let pos = 0, seen = 0;
  while (pos < value.length && seen < before) { if (/\d/.test(value[pos]!)) seen++; pos++; }
  if (inserted && (value[pos] === "." || value[pos] === ":")) pos++;
  return { value, caret: Math.min(pos, value.length) };
}
export const maskDateText = (raw: string) => maskDate(raw);
export const maskTimeText = (raw: string) => maskTime(raw);
/** Reads an input event through `maskedEdit` and puts the caret back after React writes the value. */
function onMasked(e: ChangeEvent<HTMLInputElement>, maxDigits: number, mask: (s: string) => string): string {
  const el = e.target;
  const inserted = ((e.nativeEvent as InputEvent).inputType ?? "insertText").startsWith("insert");
  const r = maskedEdit(el.value, el.selectionStart ?? el.value.length, maxDigits, mask, inserted);
  requestAnimationFrame(() => { if (document.activeElement === el) el.setSelectionRange(r.caret, r.caret); });
  return r.value;
}

/**
 * Поле даты и времени по Риге, 24 ч: «ДД.ММ.ГГГГ» и «ЧЧ:ММ» текстом (никакого mm/dd/yyyy и AM/PM,
 * независимо от языка браузера), плюс кнопка календаря. `value`/`onChange` — ISO в UTC (или null),
 * поэтому значение не зависит от часового пояса телефона.
 */
export function DateTimeField({ value, onChange, label, required, disabled, name, className, hint = true, dateOnly }: {
  value: string | Date | null | undefined;
  onChange: (iso: string | null) => void;
  label?: string; required?: boolean; disabled?: boolean; name?: string; className?: string; hint?: boolean;
  /** Без времени (время = 00:00). */
  dateOnly?: boolean;
}) {
  const id = useId();
  const local = toRigaLocalInput(value);
  const [d0, t0] = local ? local.split("T") : ["", ""];
  const [date, setDate] = useState(toRu(d0));
  const [time, setTime] = useState(t0);
  const [lastLocal, setLastLocal] = useState(local);
  const picker = useRef<HTMLInputElement>(null);
  // Значение, которое поле само только что отдало наверх: когда оно вернётся пропсом, поля не перезаписываем
  // (иначе неполное время превращалось в «00:00», и ввести другое время было нельзя).
  const emitted = useRef<string | null>(null);
  if (local !== lastLocal) { setLastLocal(local); if (local !== emitted.current) { setDate(toRu(d0)); setTime(t0); } }

  const dateOk = !date || !!fromRu(date);
  const timeOk = !time || /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  const commit = (d: string, t: string) => {
    const ymd = fromRu(d);
    if (!ymd) { emitted.current = ""; onChange(null); return; }
    const full = /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : "00:00";
    const iso = rigaLocalToIso(`${ymd}T${full}`);
    emitted.current = toRigaLocalInput(iso);
    onChange(iso);
  };
  const iso = value ? new Date(value).toISOString() : "";
  return (
    <div className={className}>
      {label && <label htmlFor={id} className="label">{label}{required && <span aria-hidden className="text-bad-text"> *</span>}</label>}
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-[3]">
          <input id={id} type="text" inputMode="numeric" autoComplete="off" placeholder="ДД.ММ.ГГГГ" maxLength={11} required={required} disabled={disabled}
            aria-invalid={!dateOk} aria-describedby={`${id}-h`} className="input num pr-10" value={date}
            onChange={(e) => { const v = onMasked(e, 8, maskDate); setDate(v); commit(v, time); }} />
          <button type="button" disabled={disabled} aria-label="Выбрать дату в календаре" onClick={() => picker.current?.showPicker?.()}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted hover:text-ink"><Icon name="calendar" className="h-4 w-4" /></button>
          <input ref={picker} type="date" tabIndex={-1} aria-hidden className="pointer-events-none absolute inset-0 opacity-0" value={fromRu(date) ?? ""}
            onChange={(e) => { const v = toRu(e.target.value); setDate(v); commit(v, time); }} />
        </div>
        {!dateOnly && (
          <input type="text" inputMode="numeric" autoComplete="off" placeholder="ЧЧ:ММ" maxLength={6} disabled={disabled} aria-invalid={!timeOk}
            aria-label={label ? `${label}: время, 24 часа` : "Время, 24 часа"} className="input num min-w-0 flex-[2] text-center" value={time}
            onChange={(e) => { const v = onMasked(e, 4, maskTime); setTime(v); commit(date, v); }} />
        )}
      </div>
      {name && <input type="hidden" name={name} value={iso} />}
      {hint && (
        <p id={`${id}-h`} className={"mt-1 text-small " + (!dateOk || !timeOk ? "text-bad-text" : "text-muted")}>
          {!dateOk ? "Дата в формате ДД.ММ.ГГГГ, например 20.11.2026" : !timeOk ? "Время в формате ЧЧ:ММ, 24 часа, например 14:30" : iso ? `${fmtDateTime(iso, { year: true })} по Риге` : "Время по Риге, 24 часа"}
        </p>
      )}
    </div>
  );
}

/**
 * Одна дата «ДД.ММ.ГГГГ» с кнопкой календаря — то же поле, что в «Один раз» (никаких браузерных mm/dd/yyyy).
 * `value`/`onChange` — «YYYY-MM-DD» (стенная дата Риги); пустое или неполное поле наверх не уходит.
 */
export function DateField({ value, onChange, label, disabled, className, ariaLabel }: {
  value: string; onChange: (ymd: string) => void; label?: string; disabled?: boolean; className?: string; ariaLabel?: string;
}) {
  const id = useId();
  const [text, setText] = useState(toRu(value));
  const [last, setLast] = useState(value);
  const picker = useRef<HTMLInputElement>(null);
  if (value !== last) { setLast(value); if (fromRu(text) !== value) setText(toRu(value)); }
  const ok = !text || !!fromRu(text);
  const put = (v: string) => { setText(v); const ymd = fromRu(v); if (ymd && ymd !== value) onChange(ymd); };
  return (
    <div className={className}>
      {label && <label htmlFor={id} className="label">{label}</label>}
      <div className="relative">
        <input id={id} type="text" inputMode="numeric" autoComplete="off" placeholder="ДД.ММ.ГГГГ" maxLength={11} disabled={disabled} aria-label={label ? undefined : ariaLabel}
          aria-invalid={!ok} className="input num pr-10" value={text} onChange={(e) => put(onMasked(e, 8, maskDate))} />
        <button type="button" disabled={disabled} aria-label="Выбрать дату в календаре" onClick={() => picker.current?.showPicker?.()}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted hover:text-ink"><Icon name="calendar" className="h-4 w-4" /></button>
        <input ref={picker} type="date" tabIndex={-1} aria-hidden className="pointer-events-none absolute inset-0 opacity-0" value={fromRu(text) ?? ""}
          onChange={(e) => e.target.value && put(toRu(e.target.value))} />
      </div>
    </div>
  );
}

/** Время «ЧЧ:ММ», 24 часа, текстом (без AM/PM браузера). `onChange` получает только полное верное время. */
export function TimeField({ value, onChange, label, disabled, className, ariaLabel }: {
  value: string; onChange: (hm: string) => void; label?: string; disabled?: boolean; className?: string; ariaLabel?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) { setLast(value); setText(value); }
  const ok = /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
  return (
    <div className={className}>
      {label && <label htmlFor={id} className="label">{label}</label>}
      <input id={id} type="text" inputMode="numeric" autoComplete="off" placeholder="ЧЧ:ММ" maxLength={6} disabled={disabled} aria-invalid={!!text && !ok}
        aria-label={label ? undefined : ariaLabel ?? "Время, 24 часа"} className="input num text-center" value={text}
        onChange={(e) => { const v = onMasked(e, 4, maskTime); setText(v); if (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) && v !== value) onChange(v); }} />
    </div>
  );
}
