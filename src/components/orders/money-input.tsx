"use client";
import { useEffect, useState } from "react";
import { parseMoney } from "@/lib/money";

/** Поле суммы в евро: текст с цифровой клавиатурой, принимает «1 240,5» и «1240.50». Наружу отдаёт число или undefined. */
export function MoneyInput({ value, onValue, className, ...rest }: {
  value: number | undefined | null; onValue: (v: number | undefined) => void; className?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">) {
  const fromValue = (v: number | undefined | null) => (v === undefined || v === null ? "" : String(v).replace(".", ","));
  const [raw, setRaw] = useState(fromValue(value));
  useEffect(() => {
    const parsed = parseMoney(raw);
    if ((parsed === null ? undefined : parsed / 100) !== (value ?? undefined)) setRaw(fromValue(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const bad = raw.trim() !== "" && parseMoney(raw) === null;
  return (
    <input {...rest} type="text" inputMode="decimal" autoComplete="off" aria-invalid={bad || undefined} className={`input num ${bad ? "border-bad" : ""} ${className ?? ""}`}
      value={raw} onChange={(e) => {
        setRaw(e.target.value);
        const p = parseMoney(e.target.value);
        onValue(p === null || p < 0 ? undefined : p / 100);
      }} />
  );
}
