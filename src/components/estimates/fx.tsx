"use client";
/**
 * Formulas in the estimate editor, like a spreadsheet. Every automatic number knows the formula it came from (calc.ts `f`):
 * «ƒ» next to the cell opens it with its coefficients; «ƒ Показать формулы» writes them under the cells. A coefficient edited
 * here recalculates this cell; «по умолчанию для новых смет» also saves it as the default (owner / manager). The PDF never
 * shows formulas.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { evalFormula, fnum, renderFx, withValues, type Fx } from "@/lib/estimates/formula";
import type { CellFormula } from "@/lib/estimates/calc";
import { t } from "@/i18n";

export type FxCtx = { show: boolean; canDefault: boolean; saveDefault: (key: string, value: number) => Promise<boolean> };
export const FxContext = createContext<FxCtx>({ show: false, canDefault: false, saveDefault: async () => false });
export const useFx = () => useContext(FxContext);

/** Label of a coefficient: by where it is stored (its key), else by its letter in the formula. */
export function fxLabel(name: string, key: string | undefined): string {
  const last = key ? key.split(/[.:]/).pop()! : "";
  const byKey: Record<string, string> = {
    allowance: t("estimates.fx.allowance"), ratio: t("estimates.fx.ratio"), fold: t("estimates.fx.ratio"), passes: t("estimates.fx.passes"),
    hooksPerM: t("estimates.fx.hooksPerM"), hooksPerMeter: t("estimates.fx.hooksPerM"), tapeExtraPerPiece: t("estimates.fx.tapeExtra"), tapeExtra: t("estimates.fx.tapeExtra"),
    dropAllowance: t("estimates.fx.dropAllowance"), topAllowance: t("estimates.fx.topAllowance"), dropWidth: t("estimates.fx.dropWidth"), bracketsPerM: t("estimates.fx.bracketsPerM"),
    workHeight: t("estimates.fx.workHeight"), workMeters: t("estimates.fx.workMeters"), romanAdd: t("estimates.fx.allowance"),
    rail_m: t("estimates.fx.montageM"), existing_m: t("estimates.fx.montageExisting"), blind: t("estimates.fx.montageBlind"), base: t("estimates.fx.montageBase"),
    riga: t("estimates.fx.delivery"), near: t("estimates.fx.delivery"),
    vat: t("estimates.fx.vat"), markup: t("estimates.fx.markup"), transport: t("estimates.fx.transport"),
  };
  if (key && byKey[last]) return byKey[last];
  if (key?.startsWith("price:delivery:")) return t("estimates.fx.delivery");
  const byName: Record<string, string> = {
    W: t("estimates.fx.width"), H: t("estimates.fx.height"), B: t("estimates.fx.cornice"), C: t("estimates.fx.width"), M: t("estimates.fx.meters"), L: t("estimates.fx.length"),
    A: t("estimates.fx.meters"), k: t("estimates.fx.ratio"), f: t("estimates.fx.ratio"), n: t("estimates.fx.count"), N: t("estimates.fx.count"), e: t("estimates.fx.edges"),
    r: t("estimates.fx.rows"), x: t("estimates.fx.hem"), c: t("estimates.fx.add"), add: t("estimates.fx.add"), p: t("estimates.fx.purchase"),
  };
  return byName[name] ?? name;
}

/** «ƒ» button with the popover: the formula with its result, the coefficients to edit, «по умолчанию для новых смет». */
export function FxButton({ f, value, eur, onApply, disabled }: { f: NonNullable<CellFormula>; value: number; eur?: boolean; onApply?: (fx: Fx, value: number) => void; disabled?: boolean }) {
  const ctx = useFx();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [def, setDef] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  const place = useCallback(() => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const w = Math.min(340, window.innerWidth - 16);
    const left = Math.max(8, Math.min(b.left + b.width / 2 - w / 2, window.innerWidth - w - 8));
    const above = b.bottom + 260 > window.innerHeight && b.top > 280;
    setPos({ left, top: above ? b.top - 6 : b.bottom + 6, above });
  }, []);
  const start = () => {
    setVals(Object.fromEntries(Object.entries(f.fx?.v ?? {}).map(([k, v]) => [k, fnum(v).replace(".", ",")])));
    setDef({});
    place();
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { const n = e.target as Node; if (btn.current?.contains(n) || pop.current?.contains(n)) return; setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open, place]);

  const fx = f.fx;
  const nums: Record<string, number> = {};
  let bad = false;
  if (fx) for (const [k, s] of Object.entries(vals)) { const n = Number(s.replace(/\s/g, "").replace(",", ".")); if (!s.trim() || !Number.isFinite(n) || n < 0) bad = true; else nums[k] = n; }
  let preview: number | null = null;
  if (fx && !bad) { try { preview = evalFormula(renderFx(fx, nums)); } catch { bad = true; } }
  const shown = (v: number) => (eur ? (v / 100).toFixed(2) : fnum(v)).replace(".", ",");
  const changed = !!fx && Object.entries(nums).some(([k, v]) => Math.abs(v - fx.v[k]) > 1e-9);

  const apply = async () => {
    if (!fx || bad || preview === null) return;
    setBusy(true);
    const next: Fx = withValues(fx, nums);
    let ok = true;
    for (const [k, on] of Object.entries(def)) if (on && fx.k?.[k]) ok = (await ctx.saveDefault(fx.k[k], nums[k])) && ok;
    setBusy(false);
    if (!ok) return;
    if (changed) onApply?.(next, eur ? Math.round(preview * 100) : preview);
    setOpen(false);
  };

  return (
    <>
      <button ref={btn} type="button" tabIndex={-1} data-fx={f.hand ? "hand" : "auto"} aria-expanded={open}
        title={`${f.text} = ${shown(value)}${f.hand ? ` · ${t("estimates.fx.hand")}` : ""}`} aria-label={t("estimates.fx.open")}
        className={clsx("absolute left-0.5 top-1/2 z-[1] -translate-y-1/2 rounded px-0.5 text-micro italic leading-none hover:text-ink", f.hand ? "font-semibold text-ink" : "text-muted")}
        onClick={(e) => { e.preventDefault(); if (open) setOpen(false); else start(); }}>ƒ</button>
      {open && (
        <div ref={pop} role="dialog" aria-label={t("estimates.fx.open")}
          style={pos ? { position: "fixed", left: pos.left, top: pos.top, transform: pos.above ? "translateY(-100%)" : undefined, width: "min(340px, calc(100vw - 16px))" } : undefined}
          className="z-menu space-y-2 rounded-lg border border-line bg-white p-3 text-left text-small font-normal leading-snug text-ink shadow-lg">
          <div className="font-mono text-small tabular-nums">{fx && !bad ? renderFx(fx, nums) : f.text} = <b>{preview !== null && fx ? (eur ? preview.toFixed(2).replace(".", ",") : fnum(preview).replace(".", ",")) : shown(value)}</b></div>
          {f.hand && <div className="text-micro text-muted">{t("estimates.fx.handHint")}</div>}
          {fx && Object.keys(fx.v).length > 0 && (
            <table className="w-full text-small">
              <tbody>
                {Object.keys(fx.v).map((k) => (
                  <tr key={k}>
                    <td className="py-0.5 pr-2 text-muted"><span className="font-mono">{k}</span> · {fxLabel(k, fx.k?.[k])}</td>
                    <td className="w-20 py-0.5">
                      <input aria-label={fxLabel(k, fx.k?.[k])} inputMode="decimal" disabled={disabled} value={vals[k] ?? ""}
                        onChange={(e) => setVals((s) => ({ ...s, [k]: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void apply(); } }}
                        className="w-full rounded-md border border-field-line px-1.5 py-0.5 text-right tabular-nums outline-none focus:border-ink" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {fx && ctx.canDefault && !disabled && Object.keys(fx.k ?? {}).length > 0 && (
            <div className="space-y-1 border-t border-line pt-2">
              {Object.keys(fx.k ?? {}).map((k) => (
                <label key={k} className="flex items-start gap-1.5 text-micro">
                  <input type="checkbox" className="mt-0.5" checked={!!def[k]} onChange={(e) => setDef((d) => ({ ...d, [k]: e.target.checked }))} />
                  <span>{t("estimates.fx.asDefault", { name: fxLabel(k, fx.k![k]) })}</span>
                </label>
              ))}
            </div>
          )}
          {fx && !disabled && (
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-quiet" onClick={() => setOpen(false)}>{t("estimates.fx.cancel")}</button>
              <button type="button" className="btn-ghost" disabled={bad || busy || (!changed && !Object.values(def).some(Boolean))} onClick={() => void apply()}>{t("estimates.fx.apply")}</button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The formula under a cell while «Показать формулы» is on. */
export function FxLine({ f, value, eur }: { f: CellFormula | undefined; value: number; eur?: boolean }) {
  const { show } = useFx();
  // a bare number (a price from the list) needs no line of its own: «ƒ» still opens it
  if (!show || !f || !/[-+×÷⌈(]/.test(f.text)) return null;
  const v = (eur ? (value / 100).toFixed(2) : fnum(value)).replace(".", ",");
  return <span data-fx-line="" className={clsx("block whitespace-nowrap pt-0.5 text-right font-mono text-micro", f.hand ? "text-ink" : "text-muted")}>{f.text} = {v}</span>;
}
