"use client";
import { forwardRef, useId, useState, type ChangeEvent, type InputHTMLAttributes } from "react";

/** Выбор файла без системного английского «Choose File / No file chosen»: своя кнопка «Выбрать файл» и имя выбранного файла. */
export const FILE_PICK_TEXT = { pick: "Выбрать файл", none: "Файл не выбран" } as const;

export const FilePick = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className">>(function FilePick({ onChange, id, ...rest }, ref) {
  const uid = useId();
  const fid = id ?? uid;
  const [name, setName] = useState<string | null>(null);
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <input ref={ref} id={fid} type="file" className="sr-only" {...rest} onChange={(e: ChangeEvent<HTMLInputElement>) => { setName(e.target.files?.[0]?.name ?? null); onChange?.(e); }} />
      <label htmlFor={fid} className="btn-ghost min-h-11 cursor-pointer">{FILE_PICK_TEXT.pick}</label>
      <span className="min-w-0 truncate text-small text-muted" aria-live="polite">{name ?? FILE_PICK_TEXT.none}</span>
    </span>
  );
});
