"use client";
/**
 * The formula bar of the estimate editor, like in Excel (owner 16.12: the cells are small, a corrected formula could not be seen whole).
 * Pinned under the page's top bar while the estimate scrolls (also on a phone). A click / Tab into a quantity or price cell of a line
 * (product lines, «Карниз и монтаж», montage, delivery) selects it; the bar shows:
 *   «Logs 1 · Aizkari IKS 968A · Darbs · Skaits»
 *   fx [ =(2,7 × 4 + 9,4 × 7) × 1,5                                   ]  = 92,07 м   [вернуть расчёт]
 *   Пояснение ▾ (the cell's explanation, several lines)
 * The input holds the whole formula: the hand formula (`qf`) if the line has one, else the system formula with its numbers (editing it
 * makes it a hand formula), else the number. Typing previews the result here and in the cell; Enter applies (the cell's own commit:
 * one code path with typing «=…» in the cell, saved by the editor's autosave), Esc cancels; a formula that does not read says why
 * in plain words and nothing is saved. Clicking the bar keeps the selected cell; Tab between cells moves the bar with them.
 *
 * Cells talk to the bar through a small store (one cell re-renders when it becomes / stops being the selected one, not all of them).
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import clsx from "clsx";
import { t } from "@/i18n";

/** What the bar shows of the selected cell (plain data, compared to skip needless renders). */
export type BarSnap = {
  id: string;
  /** «Logs 1 · Aizkari IKS 968A · Darbs · Skaits». */
  name: string;
  /** The whole formula as edited: «=(2,7 × 4 + 9,4 × 7) × 1,5», «=высота × 12 + 0,3» or the number. */
  formula: string;
  /** The cell's value with its unit: «92,07 м», «120,96 €». */
  result: string;
  /** The formula in plain words (fx.tsx plainFormula) and the explanation (why-hint). */
  plain: string | null;
  why: string | null;
  /** A hand formula / a hand-typed value: «вернуть расчёт» is offered. */
  hand: boolean;
  canReset: boolean;
  disabled: boolean;
  /** The cell is being typed in («=…»): the bar mirrors it. */
  typing: string | null;
};
export type BarPreview = { ok: true; text: string } | { ok: false; error: string } | null;
/** The selected cell's actions: the same code the cell uses when «=…» is typed into it. */
export type BarApi = {
  preview: (raw: string) => BarPreview;
  /** Show (or stop showing: null) the live value in the cell while the bar is typed in. */
  setPreview: (raw: string | null) => void;
  /** Apply typed text (formula or number); an error text when it does not read (nothing saved), else null. */
  apply: (raw: string) => string | null;
  reset: () => void;
  focus: () => void;
};

const same = (a: BarSnap | null, b: BarSnap | null) => JSON.stringify(a) === JSON.stringify(b);

export class BarStore {
  snap: BarSnap | null = null;
  api: { current: BarApi } | null = null;
  private subs = new Set<() => void>();
  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  private emit() { for (const fn of this.subs) fn(); }
  getSnap = () => this.snap;
  isSel = (id: string) => this.snap?.id === id;
  /** A cell got the focus / a click. */
  select(snap: BarSnap, api: { current: BarApi }) { const moved = this.snap?.id !== snap.id; this.api = api; if (moved || !same(this.snap, snap)) { this.snap = snap; this.emit(); } }
  /** The selected cell re-rendered (its value / formula changed). */
  sync(snap: BarSnap) { if (this.snap?.id === snap.id && !same(this.snap, snap)) { this.snap = snap; this.emit(); } }
  /** A click on an empty place: nothing selected, the bar shows its hint again. */
  clear() { if (this.snap) { this.snap = null; this.api = null; this.emit(); } }
  /** The cell is gone (row removed, window collapsed). */
  drop(id: string) { if (this.snap?.id === id) { this.snap = null; this.api = null; this.emit(); } }
}

export const BarContext = createContext<BarStore | null>(null);
export const useBar = () => useContext(BarContext);
/** Is this cell the bar's one (only this cell re-renders on a change of selection). */
export function useBarSelected(store: BarStore | null, id: string): boolean {
  return useSyncExternalStore(store?.subscribe ?? noSub, () => (store ? store.isSel(id) : false), () => false);
}
const noSub = () => () => {};

export function FormulaBar({ store }: { store: BarStore }) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnap, store.getSnap);
  const [draft, setDraft] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = snap?.id ?? null;
  // another cell: drop what was typed for the previous one
  useEffect(() => { setDraft(null); setErr(null); }, [id]);
  const api = () => store.api?.current ?? null;
  const editing = draft !== null;
  const shown = editing ? draft : snap?.typing ?? snap?.formula ?? "";
  const pv: BarPreview = editing && snap ? api()?.preview(draft) ?? null : null;
  const cancel = (refocus: boolean) => { setDraft(null); setErr(null); api()?.setPreview(null); if (refocus) api()?.focus(); };
  const apply = () => {
    const a = api();
    if (!a || draft === null) return;
    const e = a.apply(draft);
    if (e) { setErr(e); return; }
    setDraft(null); setErr(null); a.setPreview(null); a.focus();
  };
  const explain = [snap?.plain, snap?.why].filter(Boolean).join("\n");

  return (
    <div className="sticky top-14 z-sticky -mx-1 rounded-2xl border border-line bg-white/95 px-3 py-2 shadow-[0_4px_16px_rgba(0,0,0,.06)] backdrop-blur print:hidden" data-fx-bar="" role="group" aria-label={t("fxbar.label")}>
      {!snap ? (
        <div className="flex min-h-9 items-center gap-2 text-small text-muted" data-fx-bar-empty="">
          <span aria-hidden className="font-mono italic">fx</span>{t("fxbar.empty")}
        </div>
      ) : (
        <>
          <div className="truncate text-micro text-muted" data-fx-bar-name="" title={snap.name}>{snap.name}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:flex-nowrap">
            <label className="flex min-w-0 flex-1 basis-full items-center gap-2 sm:basis-auto">
              <span aria-hidden className="font-mono text-small italic text-muted">fx</span>
              <input ref={input} aria-label={t("fxbar.input", { name: snap.name })} value={shown} readOnly={snap.disabled} autoComplete="off" spellCheck={false} inputMode="text" data-fx-bar-input=""
                aria-invalid={err || (pv && !pv.ok) ? true : undefined}
                className={clsx("input min-h-9 w-full min-w-0 py-1 font-mono text-body tabular-nums", (err || (pv && !pv.ok)) && "!border-bad")}
                onChange={(e) => { if (snap.disabled) return; setDraft(e.target.value); setErr(null); api()?.setPreview(e.target.value); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (editing) apply(); else api()?.focus(); }
                  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(true); }
                }} />
            </label>
            <div className="flex min-w-0 shrink-0 items-center gap-3">
              <span className="min-w-[6rem] text-right font-mono text-body tabular-nums" aria-live="polite" data-fx-bar-result="">
                {err ? <span className="font-sans text-small text-bad-text" data-fx-bar-error="">{err}</span>
                  : pv ? (pv.ok ? <>= <b>{pv.text}</b></> : <span className="font-sans text-small text-bad-text" data-fx-bar-error="">{pv.error}</span>)
                  : <>= <b>{snap.result}</b></>}
              </span>
              {editing && !snap.disabled && (
                <span className="hidden whitespace-nowrap text-micro text-muted md:inline">{t("fxbar.keys")}</span>
              )}
              {editing && !snap.disabled && (
                <>
                  <button type="button" className="btn-quiet min-h-9 px-2 text-small" onMouseDown={(e) => e.preventDefault()} onClick={() => cancel(true)} data-fx-bar-cancel="">{t("fxbar.cancel")}</button>
                  <button type="button" className="btn-primary min-h-9 px-3 text-small" onMouseDown={(e) => e.preventDefault()} onClick={apply} data-fx-bar-apply="">{t("fxbar.apply")}</button>
                </>
              )}
              {!editing && snap.canReset && !snap.disabled && (
                <button type="button" className="whitespace-nowrap rounded px-1 text-small text-warn-text hover:bg-stone hover:text-ink" data-fx-bar-reset=""
                  onClick={() => { api()?.reset(); }}>
                  {t("estimates.ui.changed")} · <span className="underline underline-offset-2">{t("estimates.ui.backToCalc")}</span>
                </button>
              )}
            </div>
          </div>
          {explain && (
            <div className="mt-1">
              <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="rounded px-1 text-micro text-ink-2 hover:bg-stone hover:text-ink" data-fx-bar-why-toggle="">
                {t("fxbar.why")} <span aria-hidden>{open ? "▴" : "▾"}</span>
              </button>
              {open && <div className="mt-0.5 max-h-40 overflow-y-auto whitespace-pre-line px-1 text-small leading-snug text-ink-2" data-fx-bar-why="">{explain}</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
