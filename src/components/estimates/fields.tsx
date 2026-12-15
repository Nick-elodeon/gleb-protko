"use client";
/**
 * Cells of the estimate editor. A number / money cell shows the automatic value greyed as a placeholder, takes a hand override and
 * returns to «auto» with one click (↺). Comma or dot, «1 240,50»; a formula can be typed like in a spreadsheet («=2,4*2+0,3»): the
 * value is recalculated and the formula kept until a plain number is typed. The cell shows only the number; pointing at it or
 * moving to it opens the dark card with the formula and why (fx.tsx). `grid` puts the cell into the keyboard grid of the editor
 * (Tab / Enter / arrows, editor.tsx); `look="sheet"` is the borderless table cell, «box» the bordered field.
 */
import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { parseMoney } from "@/lib/money";
import { t } from "@/i18n";
import { evalFormula, FormulaError, isFormula, prettyFormula, type Fx } from "@/lib/estimates/formula";
import type { CellFormula } from "@/lib/estimates/calc";
import { FxCard, formulaText } from "./fx";
import { Floating } from "./popover";

const numText = (n: number | null | undefined, digits = 3) => (n === null || n === undefined ? "" : String(Math.round(n * 10 ** digits) / 10 ** digits).replace(".", ","));
const moneyText = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2).replace(".", ","));
const parseNum = (s: string): number | null => {
  const v = s.replace(/[\s  ]/g, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** Position of a cell in the editor's keyboard grid: rows in page order, columns left to right. */
export type GridPos = { row: string; col: number };
const gridAttrs = (g?: GridPos) => (g ? { "data-row": g.row, "data-col": g.col } : {});

const LOOK = {
  sheet: "border-transparent bg-transparent hover:border-line focus:border-ink focus:bg-white",
  box: "border-field-line bg-white focus:border-ink",
} as const;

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
  /** A coefficient edited in the formula card: the automatic formula with new numbers and its value. */
  onFx?: (fx: Fx, v: number) => void;
  /** Value the formula is shown with (default: value ?? auto). */
  shown?: number;
  /** Why the number is what it is (the smart fill's explanation), shown in the card. */
  why?: string | null;
  /** A warning in the card («Нет цены — впишите»). */
  note?: string | null;
  /** Card title: «Darbs», «Montāža»… */
  title?: string;
  grid?: GridPos;
  look?: keyof typeof LOOK;
  /** Bigger, bold text (window sizes). */
  strong?: boolean;
};

export function NumCell({ value, auto, onChange, money, className, label, disabled, min = 0, max = 1e7, required, suffix, onReset, f, onFormula, onFx, shown, why, note, title, grid, look = "sheet", strong }: CellProps) {
  const fmt = (v: number | null | undefined) => (money ? moneyText(v) : numText(v));
  const [text, setText] = useState(fmt(value));
  const [bad, setBad] = useState<string | false>(false);
  const focused = useRef(false);
  const edited = useRef(false);
  const cancel = useRef(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const descId = useId();
  useEffect(() => { if (!focused.current || !edited.current) setText(fmt(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (v: number | null, qf: string | null) => (onFormula ? onFormula(v, qf) : onChange(v));
  const commit = () => {
    if (!edited.current) return;
    edited.current = false;
    const raw = text.trim();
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
    setText(fmt(v));
    set(v, null);
  };
  const cur = shown ?? value ?? auto ?? 0;
  // «вручную» only when the typed value really differs from the automatic / suggested one
  const manual = value !== null && auto !== undefined && auto !== null && Math.abs(value - auto) > 1e-9;

  // ---- the dark card: on pointing (after a short pause), on keyboard focus; stays while its coefficients are edited
  const hasCard = !!(f || why || note || bad);
  const [card, setCard] = useState(false);
  const [pinned, setPinned] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const later = (fn: () => void, ms: number) => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(fn, ms); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const hide = () => { if (!pinned && !focused.current) later(() => setCard(false), 160); };

  return (
    <span ref={wrap} className={clsx("relative inline-flex w-full items-center", className)} data-fx={f ? (f.hand ? "hand" : "auto") : undefined}
      onPointerEnter={(e) => { if (e.pointerType === "mouse" && hasCard) later(() => setCard(true), 350); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") { if (timer.current) clearTimeout(timer.current); hide(); } }}>
      {f && <span aria-hidden className={clsx("pointer-events-none absolute left-1 top-0.5 text-micro italic leading-none", f.hand ? "font-semibold text-ink" : "text-muted/70")}>ƒ</span>}
      <input
        {...gridAttrs(grid)}
        aria-label={label} aria-invalid={bad ? true : undefined} aria-describedby={hasCard ? descId : undefined} disabled={disabled} inputMode={onFormula ? "text" : "decimal"} autoComplete="off"
        data-formula={f ? formulaText(f, cur, money) : undefined} data-hand-formula={f?.hand ? "" : undefined}
        className={clsx("w-full scroll-mb-28 scroll-mt-24 rounded-md border px-2 py-1 text-right tabular-nums outline-none transition-colors focus:ring-2 focus:ring-ink/15 disabled:text-muted",
          strong ? "text-body font-semibold" : "text-small", LOOK[look],
          bad ? "!border-bad" : manual && "!bg-warn/5 ring-1 ring-inset ring-warn/40", note && !bad && "!bg-warn/10", suffix && "pr-7", f?.hand && "font-medium")}
        value={text} placeholder={auto === undefined || auto === null ? "" : fmt(auto)}
        onFocus={(e) => { focused.current = true; edited.current = false; e.currentTarget.select(); if (hasCard) { if (timer.current) clearTimeout(timer.current); setCard(true); } }}
        onChange={(e) => { edited.current = true; e.currentTarget.dataset.dirty = "1"; setText(e.target.value); }}
        onBlur={(e) => {
          focused.current = false; delete e.currentTarget.dataset.dirty;
          const into = e.relatedTarget as HTMLElement | null;
          if (!into?.closest("[data-fx-card]")) hide();
          if (cancel.current) { cancel.current = false; return; }
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !grid) { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); }
          if (e.key === "Escape") { cancel.current = true; edited.current = false; setText(fmt(value)); setBad(false); setCard(false); (e.currentTarget as HTMLInputElement).blur(); }
        }}
      />
      {suffix && <span className="pointer-events-none absolute right-2 text-micro text-muted">{suffix}</span>}
      {manual && !disabled && (
        <button type="button" tabIndex={-1} title={t("estimates.ui.backToAuto")} aria-label={t("estimates.ui.backToAuto")}
          className="absolute -right-1 -top-2 rounded-full bg-white px-1 text-micro leading-none text-warn-text shadow-sm hover:text-ink" onClick={() => (onReset ? onReset() : set(null, null))}>↺</button>
      )}
      {hasCard && (
        <span id={descId} hidden>
          {f && <span data-fx-text="">{formulaText(f, cur, money)}</span>}
          {why && <span data-why-text="">{why}</span>}
          {note && <span>{note}</span>}
        </span>
      )}
      <Floating anchor={wrap} open={card && hasCard} onClose={() => { setCard(false); setPinned(false); }} dark prefer="above" width={320} label={title ?? label}>
        <div data-fx-card="" onPointerEnter={() => { if (timer.current) clearTimeout(timer.current); }} onPointerLeave={(e) => { if (e.pointerType === "mouse") hide(); }}>
          <FxCard title={title} f={f} value={cur} eur={money} why={why} note={bad || note} disabled={disabled} editing={focused.current}
            onApply={onFx ? (fx, v) => { onFx(fx, v); setCard(false); setPinned(false); } : undefined} onPin={setPinned} />
        </div>
      </Floating>
    </span>
  );
}

/**
 * A text cell. With a datalist (`list`): a value picked from the list is taken at once (the fabric's price follows); typing is
 * taken when the cell is left, so undo steps back by whole names, not by letters.
 */
export function TextCell({ value, onChange, label, list, className, disabled, placeholder, grid, look = "sheet", strong }: {
  value: string; onChange: (v: string) => void; label: string; list?: string; className?: string; disabled?: boolean; placeholder?: string;
  grid?: GridPos; look?: keyof typeof LOOK; strong?: boolean;
}) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  const edited = useRef(false);
  useEffect(() => { if (!focused.current || !edited.current) setText(value); }, [value]);
  const listed = (v: string) => {
    if (!list || typeof document === "undefined") return false;
    const el = document.getElementById(list);
    return !!el && [...el.querySelectorAll("option")].some((o) => o.value === v);
  };
  return (
    <input {...gridAttrs(grid)} aria-label={label} list={list} disabled={disabled} placeholder={placeholder} autoComplete="off"
      className={clsx("w-full min-w-0 scroll-mb-28 scroll-mt-24 rounded-md border px-2 py-1 outline-none transition-colors focus:ring-2 focus:ring-ink/15 disabled:text-muted", strong ? "text-body font-semibold" : "text-small", LOOK[look], className)}
      value={text}
      onFocus={() => { focused.current = true; edited.current = false; }}
      onChange={(e) => { edited.current = true; e.currentTarget.dataset.dirty = "1"; setText(e.target.value); if (listed(e.target.value) && e.target.value !== value) { edited.current = false; onChange(e.target.value); } }}
      onBlur={(e) => { focused.current = false; delete e.currentTarget.dataset.dirty; if (edited.current && text !== value) onChange(text); edited.current = false; }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !grid) { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); }
        if (e.key === "Escape") { edited.current = false; setText(value); }
      }} />
  );
}
