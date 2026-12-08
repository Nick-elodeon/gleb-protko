"use client";
/**
 * Small inputs of the estimate editor: a number / money cell that shows the automatic value greyed as a placeholder, takes a
 * hand override, and returns to «auto» with one click (↺). Comma or dot, «1 240,50», Enter / Tab commit, Escape cancels.
 */
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { parseMoney } from "@/lib/money";
import { t } from "@/i18n";

const numText = (n: number | null | undefined, digits = 3) => (n === null || n === undefined ? "" : String(Math.round(n * 10 ** digits) / 10 ** digits).replace(".", ","));
const moneyText = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2).replace(".", ","));
const parseNum = (s: string): number | null => {
  const v = s.replace(/[\s  ]/g, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

type CellProps = {
  value: number | null;
  /** Automatic value: shown as the placeholder; clearing the cell returns to it. */
  auto?: number | null;
  onChange: (v: number | null) => void;
  money?: boolean;
  className?: string;
  label: string;
  disabled?: boolean;
  min?: number;
  max?: number;
  /** null is not allowed (plain number, e.g. windows): an empty cell gives `fallback`. */
  required?: number;
  suffix?: string;
  /** ↺ for a smart line: back to the suggested value (instead of «automatic» = null). */
  onReset?: () => void;
};

export function NumCell({ value, auto, onChange, money, className, label, disabled, min = 0, max = 1e7, required, suffix, onReset }: CellProps) {
  const fmt = (v: number | null | undefined) => (money ? moneyText(v) : numText(v));
  const [text, setText] = useState(fmt(value));
  const [bad, setBad] = useState(false);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(fmt(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => {
    const raw = text.trim();
    if (!raw) { setBad(false); onChange(required ?? null); if (required !== undefined) setText(fmt(required)); return; }
    const v = money ? parseMoney(raw) : parseNum(raw);
    if (v === null || Number.isNaN(v) || (money ? v / 100 : v) < min || (money ? v / 100 : v) > max) { setBad(true); return; }
    setBad(false);
    onChange(v);
  };
  // «вручную» only when the typed value really differs from the automatic / suggested one
  const manual = value !== null && auto !== undefined && auto !== null && Math.abs(value - auto) > 1e-9;
  return (
    <span className={clsx("relative inline-flex w-full items-center", className)}>
      <input
        aria-label={label} title={bad ? t("estimates.ui.badNumber") : label} disabled={disabled} inputMode="decimal" autoComplete="off"
        className={clsx("w-full rounded-md border bg-white px-2 py-1 text-right text-small tabular-nums outline-none focus:border-ink focus:ring-2 focus:ring-ink/20 disabled:bg-stone disabled:text-muted",
          bad ? "border-bad" : manual ? "border-warn/60 bg-warn/5" : "border-field-line", suffix && "pr-7")}
        value={text} placeholder={auto === undefined || auto === null ? "" : fmt(auto)}
        onFocus={(e) => { focused.current = true; e.currentTarget.select(); }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { focused.current = false; commit(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); commit(); (e.currentTarget as HTMLInputElement).blur(); }
          if (e.key === "Escape") { setText(fmt(value)); setBad(false); (e.currentTarget as HTMLInputElement).blur(); }
        }}
      />
      {suffix && <span className="pointer-events-none absolute right-2 text-micro text-muted">{suffix}</span>}
      {manual && !disabled && (
        <button type="button" tabIndex={-1} title={t("estimates.ui.backToAuto")} aria-label={t("estimates.ui.backToAuto")}
          className="absolute -right-1 -top-2 rounded-full bg-white px-1 text-micro leading-none text-warn-text shadow-sm hover:text-ink" onClick={() => (onReset ? onReset() : onChange(null))}>↺</button>
      )}
    </span>
  );
}

export function TextCell({ value, onChange, label, list, className, disabled, placeholder }: { value: string; onChange: (v: string) => void; label: string; list?: string; className?: string; disabled?: boolean; placeholder?: string }) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(value); }, [value]);
  return (
    <input aria-label={label} title={label} list={list} disabled={disabled} placeholder={placeholder} autoComplete="off"
      className={clsx("w-full rounded-md border border-field-line bg-white px-2 py-1 text-small outline-none focus:border-ink focus:ring-2 focus:ring-ink/20 disabled:bg-stone", className)}
      value={text} onFocus={() => { focused.current = true; }} onChange={(e) => { setText(e.target.value); if (list) onChange(e.target.value); }}
      onBlur={() => { focused.current = false; if (text !== value) onChange(text); }}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); } }} />
  );
}
