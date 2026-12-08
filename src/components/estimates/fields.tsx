"use client";
/**
 * Small inputs of the estimate editor: a number / money cell that shows the automatic value greyed as a placeholder, takes a
 * hand override, and returns to «auto» with one click (↺). Comma or dot, «1 240,50», Enter / Tab commit, Escape cancels.
 * A cell with a formula (calc.ts `f`) shows it on focus («=⌈2.4 × 2 + 0.18⌉₀.₁») and takes a formula of its own like a
 * spreadsheet («=2,4*2+0,3»): the value is recalculated and the formula kept until a plain number is typed.
 */
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { parseMoney } from "@/lib/money";
import { t } from "@/i18n";
import { evalFormula, FormulaError, isFormula, prettyFormula, type Fx } from "@/lib/estimates/formula";
import type { CellFormula } from "@/lib/estimates/calc";
import { FxButton, FxLine } from "./fx";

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
  /** The formula of the value (calc.ts); with `onFormula` the cell takes typed formulas. */
  f?: CellFormula;
  /** A typed value: a number (qf = null) or a formula (qf = its text); null = back to automatic. */
  onFormula?: (v: number | null, qf: string | null) => void;
  /** A coefficient edited in the «ƒ» popover: the automatic formula with new numbers and its value. */
  onFx?: (fx: Fx, v: number) => void;
  /** Value the formula is shown with (default: value ?? auto). */
  shown?: number;
};

export function NumCell({ value, auto, onChange, money, className, label, disabled, min = 0, max = 1e7, required, suffix, onReset, f, onFormula, onFx, shown }: CellProps) {
  const fmt = (v: number | null | undefined) => (money ? moneyText(v) : numText(v));
  const [text, setText] = useState(fmt(value));
  const [bad, setBad] = useState<string | false>(false);
  const focused = useRef(false);
  const focusText = useRef("");
  const cancel = useRef(false);
  useEffect(() => { if (!focused.current) setText(fmt(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (v: number | null, qf: string | null) => (onFormula ? onFormula(v, qf) : onChange(v));
  const commit = () => {
    const raw = text.trim();
    // the formula shown on focus, not touched: nothing to change
    if (f && raw === focusText.current) { setText(fmt(value)); setBad(false); return; }
    if (!raw) { setBad(false); set(required ?? null, null); if (required !== undefined) setText(fmt(required)); return; }
    if (onFormula && isFormula(raw)) {
      let x: number;
      try { x = evalFormula(raw); } catch (e) { setBad(t("estimates.fx.badFormula", { issue: e instanceof FormulaError ? e.message : "" })); return; }
      const v = money ? Math.round(x * 100) : x;
      if (x < min || x > max) { setBad(t("estimates.ui.badNumber")); return; }
      setBad(false);
      setText(fmt(v));
      onFormula(v, prettyFormula(raw));
      return;
    }
    const v = money ? parseMoney(raw) : parseNum(raw);
    if (v === null || Number.isNaN(v) || (money ? v / 100 : v) < min || (money ? v / 100 : v) > max) { setBad(t("estimates.ui.badNumber")); return; }
    setBad(false);
    set(v, null);
  };
  const cur = shown ?? value ?? auto ?? 0;
  // «вручную» only when the typed value really differs from the automatic / suggested one
  const manual = value !== null && auto !== undefined && auto !== null && Math.abs(value - auto) > 1e-9;
  return (
    <span className={clsx("relative inline-flex w-full flex-col", className)}>
    <span className="relative inline-flex w-full items-center">
      {f && <FxButton f={f} value={cur} eur={money} disabled={disabled} onApply={onFx} />}
      <input
        aria-label={label} title={bad || (f ? `${f.text} = ${fmt(cur)}` : label)} disabled={disabled} inputMode={onFormula ? "text" : "decimal"} autoComplete="off"
        data-hand-formula={f?.hand ? "" : undefined}
        className={clsx("w-full rounded-md border bg-white px-2 py-1 text-right text-small tabular-nums outline-none focus:border-ink focus:ring-2 focus:ring-ink/20 disabled:bg-stone disabled:text-muted",
          bad ? "border-bad" : manual ? "border-warn/60 bg-warn/5" : "border-field-line", suffix && "pr-7", f && "pl-4", f?.hand && "font-medium")}
        value={text} placeholder={auto === undefined || auto === null ? "" : fmt(auto)}
        onFocus={(e) => {
          focused.current = true;
          // like a spreadsheet: the cell shows its formula while edited
          if (f && onFormula && !disabled) { const ft = `=${f.text}`; focusText.current = ft; setText(ft); const el = e.currentTarget; requestAnimationFrame(() => el.select()); }
          else e.currentTarget.select();
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { focused.current = false; if (cancel.current) { cancel.current = false; return; } commit(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); }
          if (e.key === "Escape") { cancel.current = true; setText(fmt(value)); setBad(false); (e.currentTarget as HTMLInputElement).blur(); }
        }}
      />
      {suffix && <span className="pointer-events-none absolute right-2 text-micro text-muted">{suffix}</span>}
      {manual && !disabled && (
        <button type="button" tabIndex={-1} title={t("estimates.ui.backToAuto")} aria-label={t("estimates.ui.backToAuto")}
          className="absolute -right-1 -top-2 rounded-full bg-white px-1 text-micro leading-none text-warn-text shadow-sm hover:text-ink" onClick={() => (onReset ? onReset() : set(null, null))}>↺</button>
      )}
    </span>
    <FxLine f={f} value={cur} eur={money} />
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
