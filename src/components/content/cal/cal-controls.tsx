"use client";
import type { ReactNode } from "react";

type Option = { value: string; label: ReactNode };
/** A native select in the calendar's style (the panel keeps native controls: they work with every keyboard and screen reader). */
export function AppSelect({ value, options, onValueChange, ...rest }: { value: string; options: readonly Option[]; onValueChange: (value: string) => void; "aria-label"?: string; "aria-labelledby"?: string; name?: string }) {
  return <select className="cal-select" value={value} onChange={(event) => onValueChange(event.target.value)} {...rest}>
    {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>;
}
/** A native date field: «YYYY-MM-DD» in, «YYYY-MM-DD» out. */
export function AppDateField({ value, min, onChange, required, ...rest }: { value: string; min?: string; required?: boolean; locale?: string; onChange: (value: string) => void; "aria-label"?: string }) {
  const { locale: _locale, ...inputProps } = rest;
  return <input type="date" className="cal-date" value={value} min={min} required={required} onChange={(event) => onChange(event.target.value)} {...inputProps}/>;
}
