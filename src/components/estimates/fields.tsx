"use client";
/**
 * Cells of the estimate editor. A number / money cell shows the automatic value greyed as a placeholder, takes a hand override (then
 * a small amber corner mark in the cell says so, the way back — «изменено · вернуть расчёт» — is in the formula bar; a cell outside the bar keeps the line under it); a computed number has a dotted underline. Comma or dot, «1 240,50»; a formula can be typed like in a spreadsheet («=2,4*2+0,3»), in
 * any number cell: «=» turns the cell into a formula editor (the result live under it, errors in words, word chips — высота, лента…,
 * Enter / Tab take it, Esc cancels). In a quantity / montage cell the formula is kept — with words it is live (recalculated when the
 * sizes change); in a price / discount cell its value is taken. The cell shows only the number; pointing at it or
 * moving to it opens the dark card with the formula and why (fx.tsx). `grid` puts the cell into the keyboard grid of the editor
 * (Tab / Enter / arrows, editor.tsx); `look="sheet"` is the borderless table cell, «box» the bordered field.
 * A phone opens the number keyboard in a number cell (inputMode «decimal»); a formula with words is typed in the formula bar, which keeps
 * the full keyboard.
 */
import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { parseMoney } from "@/lib/money";
import { t } from "@/i18n";
import { editText, evalFormula, fxToWords, isFormula, prettyFormula, type Fx, type FxVars, type RefName } from "@/lib/estimates/formula";
import type { CellFormula } from "@/lib/estimates/calc";
import { qtyText } from "@/lib/estimates/ui";
import { FormulaHelp, FxCard, formulaErrorText, formulaText, plainFormula } from "./fx";
import { useBar, useBarSelected, type BarApi, type BarSnap } from "./formula-bar";
import { barFormulaText } from "@/lib/estimates/formula-bar";
import { Floating } from "./popover";

const numText = (n: number | null | undefined, digits = 3) => (n === null || n === undefined ? "" : String(Math.round(n * 10 ** digits) / 10 ** digits).replace(".", ","));
/** «20,79» for metres, «56,7» / «8» for pieces (the document keeps the exact number; the card shows it). */
const shownText = (n: number | null | undefined, show: "m" | "pcs" | undefined) => (show ? qtyText(n, show === "m") : numText(n));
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
  /** How a quantity is shown: «m» — 2 decimals (20,79), «pcs» — up to 2 (56,7). Default — up to 3 (window sizes 2,494). */
  show?: "m" | "pcs";
  /** The unit after the number, in the cell (м, м строчки, шт., gab.). */
  unit?: React.ReactNode;
  /** Words of the plain formula line (fabric / work / tape / hooks / rail / montage). */
  line?: string;
  /** No «изменено · вернуть расчёт» (a discount: typing it is the point). */
  plain?: boolean;
  /** Just recalculated: highlighted for a moment. */
  flash?: boolean;
  /** The sizes the words of a formula read in this row (высота, лента…); none — numbers only. The row's own word is left out. */
  vars?: FxVars;
  /** The row's own word («лента» in the tape row): said as «это сама эта строка». */
  self?: RefName | null;
  /** The unit after the live result («м строчки», «шт.», «€»). */
  unitText?: string;
  /** The cell's full name in the formula bar («Logs 1 · Aizkari IKS 968A · Darbs · Skaits»): the cell takes part in the bar. */
  bar?: string;
};

/** Typed text read the one way (the cell's own commit and the formula bar): a value with its formula, «empty» (back to auto) or why not. */
type Typed = { ok: true; empty: true } | { ok: true; empty?: false; v: number; qf: string | null } | { ok: false; error: string };

export function NumCell({ value, auto, onChange, money, className, label, disabled, min = 0, max = 1e7, required, suffix, onReset, f, onFormula, onFx, shown, why, note, title, grid, look = "sheet", strong, show, unit, line, plain, flash, vars, self, unitText, bar }: CellProps) {
  const fmt = (v: number | null | undefined) => (money ? moneyText(v) : shownText(v, show));
  const [text, setText] = useState(fmt(value));
  const [bad, setBad] = useState<string | false>(false);
  const focused = useRef(false);
  const [focus, setFocus] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  const cancel = useRef(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const descId = useId();
  useEffect(() => { if (!focused.current || !edited.current) setText(fmt(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (v: number | null, qf: string | null) => (onFormula ? onFormula(v, qf) : onChange(v));
  /** Typed text → value: a formula (kept in a quantity / montage cell, live with words; a price / discount takes its value) or a number. */
  const typed = (raw0: string): Typed => {
    const raw = raw0.trim();
    if (!raw) return { ok: true, empty: true };
    if (isFormula(raw)) {
      let x: number;
      try { x = evalFormula(raw, vars); } catch (e) { return { ok: false, error: formulaErrorText(e, self) }; }
      if (x < min || x > max) return { ok: false, error: t("estimates.ui.badNumber") };
      return { ok: true, v: money ? Math.round(x * 100) : x, qf: onFormula ? prettyFormula(raw) : null };
    }
    const v = money ? parseMoney(raw) : parseNum(raw);
    if (v === null || Number.isNaN(v) || (money ? v / 100 : v) < min || (money ? v / 100 : v) > max) return { ok: false, error: t("estimates.ui.badNumber") };
    return { ok: true, v, qf: null };
  };
  /** Take a value that reads (the cell and the bar). */
  const take = (r: Typed) => {
    if (!r.ok) return;
    setBad(false);
    if (r.empty) { set(required ?? null, null); setText(required !== undefined ? fmt(required) : ""); return; }
    setText(fmt(r.v));
    if (r.qf !== null && onFormula) onFormula(r.v, r.qf); else set(r.v, null);
  };
  const commit = () => {
    if (!edited.current) return;
    edited.current = false;
    const r = typed(text);
    if (!r.ok) { setBad(r.error); return; }
    take(r);
  };
  const cur = shown ?? value ?? auto ?? 0;
  // «вручную» only when the typed value really differs from the automatic / suggested one
  const manual = !plain && value !== null && auto !== undefined && auto !== null && Math.abs(value - auto) > 1e-9;
  // a computed number (it has a formula or an explanation): dotted underline, the card tells how
  const computed = !manual && !!(f || why);

  // ---- the formula bar (formula-bar.tsx): this cell's formula whole, edited with the same `typed` / `take` as the cell
  const store = useBar();
  const barId = useId();
  const inBar = !!store && !!bar;
  const barSel = useBarSelected(inBar ? store : null, barId);
  const [preview, setPreview] = useState<number | null>(null);
  const valueText = (v: number) => (money ? `${moneyText(v)} €` : `${shownText(v, show)}${unitText ? ` ${unitText}` : ""}`);
  const snap = (): BarSnap => ({
    id: barId, name: bar ?? label, formula: barFormulaText(f, fmt(shown ?? value ?? auto ?? null)), result: valueText(cur),
    plain: f?.fx ? `${title ? `${title}: ` : ""}${plainFormula(f.fx, line)}` : null, why: why ?? note ?? null,
    hand: !!f?.hand || manual, canReset: !plain && (manual || !!f?.hand), disabled: !!disabled,
    typing: focus && edited.current && /^\s*=/.test(text) ? text : null,
  });
  const barApi = useRef<BarApi>(null as unknown as BarApi);
  barApi.current = {
    preview: (raw) => { const r = typed(raw); return !r.ok ? { ok: false, error: r.error } : r.empty ? { ok: true, text: auto === undefined || auto === null ? "—" : valueText(auto) } : { ok: true, text: valueText(r.v) }; },
    setPreview: (raw) => { if (raw === null) { setPreview(null); return; } const r = typed(raw); setPreview(r.ok && !r.empty ? r.v : null); },
    apply: (raw) => { const r = typed(raw); if (!r.ok) return r.error; edited.current = false; take(r); setPreview(null); return null; },
    reset: () => { setPreview(null); if (onReset) onReset(); else set(null, null); },
    focus: () => input.current?.focus(),
  };
  const toBar = () => { if (inBar) store!.select(snap(), barApi); };
  useEffect(() => { if (inBar && barSel) store!.sync(snap()); });
  useEffect(() => { if (!barSel) setPreview(null); }, [barSel]);
  useEffect(() => () => { store?.drop(barId); }, [store, barId]);

  // ---- the dark card: on pointing (after a short pause), on keyboard focus; stays while its coefficients are edited
  // «=…» while typing: the cell is a formula editor, its card shows the result and the word chips
  const formulaMode = focus && /^\s*=/.test(text) && !disabled;
  const hasCard = !!(f || why || note || bad) || formulaMode;
  const insert = (word: string) => {
    const el = input.current;
    if (!el) return;
    const a = el.selectionStart ?? text.length, b = el.selectionEnd ?? a;
    const next = text.slice(0, a) + word + text.slice(b);
    edited.current = true; el.dataset.dirty = "1"; setText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + word.length, a + word.length); });
  };
  /** «Поправить здесь»: the formula in words, in the cell, caret at the end. */
  const editHere = () => {
    const src = f?.hand ? editText(f.text) : f?.fx ? fxToWords(f.fx, vars ?? {}, line) : null;
    const el = input.current;
    if (!src || !el) return;
    el.focus();
    setText(src); edited.current = true; el.dataset.dirty = "1"; setBad(false);
    requestAnimationFrame(() => el.setSelectionRange(src.length, src.length));
  };
  const [card, setCard] = useState(false);
  const [pinned, setPinned] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const later = (fn: () => void, ms: number) => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(fn, ms); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const hide = () => { if (!pinned && !focused.current) later(() => setCard(false), 160); };

  return (
    <span className={clsx("relative flex w-full flex-col items-stretch", className)}>
    <span ref={wrap} className="relative inline-flex w-full items-center gap-1" data-fx={f ? (f.hand ? "hand" : "auto") : undefined} data-flash={flash ? "" : undefined}
      onPointerDown={disabled ? toBar : undefined}
      onPointerEnter={(e) => { if (e.pointerType === "mouse" && hasCard) later(() => setCard(true), 350); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") { if (timer.current) clearTimeout(timer.current); hide(); } }}>
      <input
        {...gridAttrs(grid)}
        aria-label={label} aria-invalid={bad ? true : undefined} aria-describedby={hasCard ? descId : undefined} disabled={disabled} inputMode="decimal" autoComplete="off"
        data-formula={f ? formulaText(f, cur, money) : undefined} data-hand-formula={f?.hand ? "" : undefined}
        className={clsx("w-full scroll-mb-28 scroll-mt-24 rounded-md border px-2 py-1 text-right tabular-nums outline-none transition-colors focus:ring-2 focus:ring-ink/15 disabled:text-muted",
          strong ? "text-body font-semibold" : "text-small", LOOK[look],
          computed && "underline decoration-muted decoration-dotted decoration-1 underline-offset-4", hasCard && "cursor-help focus:cursor-text",
          bad ? "!border-bad" : manual && "!bg-warn/5", note && !bad && "!bg-warn/10", flash && "!bg-warn/20", suffix && "pr-7", f?.hand && "font-medium",
          barSel && !focus && "!border-ink/40 ring-2 ring-ink/15", preview !== null && "!bg-stone italic")}
        value={preview !== null && !focus ? fmt(preview) : text} placeholder={auto === undefined || auto === null ? "" : fmt(auto)}
        data-bar-sel={barSel ? "" : undefined} data-preview={preview !== null ? "" : undefined}
        ref={input}
        onFocus={(e) => { focused.current = true; setFocus(true); edited.current = false; e.currentTarget.select(); toBar(); if (hasCard && !inBar) { if (timer.current) clearTimeout(timer.current); setCard(true); } }}
        onChange={(e) => { edited.current = true; e.currentTarget.dataset.dirty = "1"; setText(e.target.value); if (/^\s*=/.test(e.target.value)) { if (timer.current) clearTimeout(timer.current); setCard(true); } }}
        onBlur={(e) => {
          focused.current = false; setFocus(false); delete e.currentTarget.dataset.dirty;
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
      {manual && !disabled && inBar && <span aria-hidden data-hand-mark="" className="pointer-events-none absolute right-px top-px h-0 w-0 border-l-[8px] border-t-[8px] border-l-transparent border-t-warn" />}
      {suffix && <span className="pointer-events-none absolute right-2 text-micro text-muted">{suffix}</span>}
      {unit && <span className="shrink-0 whitespace-nowrap text-micro text-muted">{unit}</span>}
      {hasCard && (
        <span id={descId} hidden>
          {f && <span data-fx-text="">{formulaText(f, cur, money)}</span>}
          {why && <span data-why-text="">{why}</span>}
          {note && <span>{note}</span>}
        </span>
      )}
      <Floating anchor={wrap} open={card && hasCard} onClose={() => { setCard(false); setPinned(false); }} dark prefer={formulaMode ? "below" : "above"} width={320} label={title ?? label}>
        <div data-fx-card="" onPointerEnter={() => { if (timer.current) clearTimeout(timer.current); }} onPointerLeave={(e) => { if (e.pointerType === "mouse") hide(); }}>
          {formulaMode
            ? <FormulaHelp text={text} vars={vars} self={self} money={money} unit={unitText ?? (money ? "€" : undefined)} onInsert={insert} />
            : <FxCard title={title} line={line} f={f} value={cur} eur={money} why={why} note={bad || note} disabled={disabled} editing={focused.current && edited.current}
                onApply={onFx ? (fx, v) => { onFx(fx, v); setCard(false); setPinned(false); } : undefined} onHere={onFormula || onFx ? editHere : undefined} onPin={setPinned} />}
        </div>
      </Floating>
    </span>
      {/* a hand-typed number says so, with the way back (one pattern for every cell) */}
      {manual && !disabled && !inBar && (
        <button type="button" tabIndex={-1} title={t("estimates.ui.backToAuto")} data-reset=""
          className="mt-0.5 self-end whitespace-nowrap rounded px-1 text-micro leading-tight text-warn-text hover:bg-stone hover:text-ink" onClick={() => (onReset ? onReset() : set(null, null))}>
          {t("estimates.ui.changed")} · <span className="underline underline-offset-2">{t("estimates.ui.backToCalc")}</span>
        </button>
      )}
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
  const [focus, setFocus] = useState(false);
  const input = useRef<HTMLInputElement>(null);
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
