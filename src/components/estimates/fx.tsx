"use client";
/**
 * Formulas in the estimate editor, like a spreadsheet. Every automatic number knows the formula it came from (calc.ts `f`). The
 * cell shows only the number (a computed one with a dotted underline); pointing at it, clicking or moving to it with the keyboard opens
 * a small dark card: the formula in plain words, the formula with its numbers, why the number is what it is, and «Изменить правило для
 * всех смет…»: a coefficient edited there recalculates this cell; «по умолчанию для новых смет» also saves it as the default (owner /
 * manager). The PDF never shows formulas.
 */
import { createContext, useContext, useState } from "react";
import { evalFormula, fnum, renderFx, withValues, type Fx } from "@/lib/estimates/formula";
import type { CellFormula } from "@/lib/estimates/calc";
import { t } from "@/i18n";

export type FxCtx = { canDefault: boolean; saveDefault: (key: string, value: number) => Promise<boolean> };
export const FxContext = createContext<FxCtx>({ canDefault: false, saveDefault: async () => false });
export const useFx = () => useContext(FxContext);

/** Label of a coefficient: by where it is stored (its key), else by its letter in the formula. */
export function fxLabel(name: string, key: string | undefined, line = ""): string {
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
  // 15.12 owner: «p · закупка» showed in the sewing formula — letters mean different things per line: in «Darbs» p = passes, L = tape, e = side edges
  const sewing = line === "work" || line === "tape" || line === "roman_work" || line === "deco_work";
  if (sewing && name === "p") return t("estimates.fx.passes");
  if (sewing && name === "L") return t("estimates.fx.tapeLen");
  if (line === "tape" && name === "e") return t("estimates.fx.tapeExtra");
  return byName[name] ?? name;
}

/** Sizes of the window / of the line (named only); every other letter is a number with its name («2 края»). */
const SIZES = new Set(["W", "H", "B", "L", "M", "A", "C"]);
/** The word of a letter in the plain line, by where the coefficient is stored, else by the letter (and the line: L is the tape in «Работа»). */
function plainWord(name: string, key: string | undefined, line: string): string {
  const last = key ? key.split(/[.:]/).pop()! : "";
  const byKey: Record<string, string> = {
    allowance: t("estimates.fx.p.allowance"), dropAllowance: t("estimates.fx.p.allowance"), topAllowance: t("estimates.fx.p.top"), ratio: t("estimates.fx.p.ratio"), fold: t("estimates.fx.p.ratio"),
    passes: t("estimates.fx.p.passes"), hooksPerM: t("estimates.fx.p.hooksPerM"), hooksPerMeter: t("estimates.fx.p.hooksPerM"), tapeExtraPerPiece: t("estimates.fx.p.tapeExtra"), tapeExtra: t("estimates.fx.p.tapeExtra"),
    dropWidth: t("estimates.fx.p.roll"), bracketsPerM: t("estimates.fx.p.bracketsPerM"), workHeight: t("estimates.fx.p.edges"), workMeters: t("estimates.fx.p.passes"),
    rail_m: t("estimates.fx.p.perM"), existing_m: t("estimates.fx.p.perM"), blind: t("estimates.fx.p.perBlind"), base: t("estimates.fx.p.base"),
  };
  if (key && byKey[last]) return byKey[last];
  if (key?.startsWith("price:delivery:")) return t("estimates.fx.p.delivery");
  const tape = line === "tape" || line === "work";
  const byName: Record<string, string> = {
    W: t("estimates.fx.p.width"), H: t("estimates.fx.p.height"), B: t("estimates.fx.p.cornice"), L: tape ? t("estimates.fx.p.tape") : t("estimates.fx.p.length"), M: t("estimates.fx.p.meters"),
    A: t("estimates.fx.p.fabric"), C: t("estimates.fx.p.curtainsWidth"), n: t("estimates.fx.p.drops"), N: line === "hooks" ? t("estimates.fx.p.drops") : t("estimates.fx.p.pieces"), e: tape && line === "tape" ? t("estimates.fx.p.tapeExtra") : t("estimates.fx.p.edges"),
    p: t("estimates.fx.p.passes"), r: line === "rail" ? t("estimates.fx.p.rows") : t("estimates.fx.p.perM"), k: t("estimates.fx.p.ratio"), f: t("estimates.fx.p.ratio"), a: t("estimates.fx.p.allowance"),
    d: t("estimates.fx.p.allowance"), t: t("estimates.fx.p.top"), x: t("estimates.fx.p.hem"), rw: t("estimates.fx.p.roll"), h: line === "work" ? t("estimates.fx.p.edges") : t("estimates.fx.p.hooksPerM"),
    b: t("estimates.fx.p.perBlind"), c: t("estimates.fx.p.add"), add: t("estimates.fx.p.add"),
  };
  return byName[name] ?? fxLabel(name, key);
}

/**
 * The formula in plain words, first line of the card: «Работа: высота × 2 края + лента × 2 строчки». Sizes are named, coefficients
 * are their number and name; rounding is said in words. `line` — fabric / work / tape / hooks / rail / montage… (L, e, h, r differ).
 */
export function plainFormula(fx: Fx, line = ""): string {
  let src = fx.t;
  const notes: string[] = [];
  const m = /^max\((\d+); round\((.*)\)\)$/.exec(src);
  if (m) { src = m[2]; notes.push(t("estimates.fx.p.roundMin", { n: m[1] })); }
  if (/⌈/.test(src)) { const step = /⌉([₀-₉.]+)/.exec(src)?.[1]; notes.push(step ? t("estimates.fx.p.roundUp", { step: step.replace(/[₀-₉]/g, (c) => String("₀₁₂₃₄₅₆₇₈₉".indexOf(c))).replace(".", ",") }) : t("estimates.fx.p.roundUpWhole")); src = src.replace(/⌈/g, "").replace(/⌉[₀-₉.]*/g, ""); }
  const text = src.replace(/\{(\w+)\}/g, (_, name: string) => {
    const word = plainWord(name, fx.k?.[name], line);
    return SIZES.has(name) ? word : `${fnum(fx.v[name] ?? 0).replace(".", ",")} ${word}`;
  });
  return notes.length ? `${text} (${notes.join(", ")})` : text;
}

/** A count of pieces rounded up to whole ones (⌈…⌉ without a step, round()): the card says «↑ округлено до целых». */
const WHOLE = /⌈[^⌉]*⌉(?![₀-₉.])|round\(/;

/** «2,4 × 2 + 0,18 = 5» as shown: numbers with a comma, the value in euros for money cells. */
export const shownValue = (v: number, eur?: boolean) => (eur ? (v / 100).toFixed(2) : fnum(v)).replace(".", ",");
export const formulaText = (f: NonNullable<CellFormula>, v: number, eur?: boolean) => `${f.text} = ${shownValue(v, eur)}`;

/**
 * The dark card of a number: the formula in plain words («Работа: высота × 2 края + лента × 2 строчки»), the formula with its numbers
 * (small), the explanation, a note (no price), «Изменить правило для всех смет…» (the coefficient editor) and «Esc — закрыть». `onPin(true)` while coefficients are edited, so the card stays open when the pointer leaves the cell.
 */
export function FxCard({ title, line, f, value, eur, why, note, disabled, editing, onApply, onPin }: {
  title?: string; /** fabric / work / tape / hooks / rail / montage: the words of the plain line. */ line?: string; f?: CellFormula; value: number; eur?: boolean; why?: string | null; note?: string | null; disabled?: boolean;
  /** The cell is being typed in: no «нажмите, чтобы поправить». */ editing?: boolean;
  onApply?: (fx: Fx, value: number) => void; onPin?: (on: boolean) => void;
}) {
  const ctx = useFx();
  const fx = f?.fx ?? null;
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [def, setDef] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const start = () => {
    setVals(Object.fromEntries(Object.entries(fx?.v ?? {}).map(([k, v]) => [k, fnum(v).replace(".", ",")])));
    setDef({}); setOpen(true); onPin?.(true);
  };
  const stop = () => { setOpen(false); onPin?.(false); };
  const nums: Record<string, number> = {};
  let bad = false;
  if (fx && open) for (const [k, s] of Object.entries(vals)) { const n = Number(s.replace(/\s/g, "").replace(",", ".")); if (!s.trim() || !Number.isFinite(n) || n < 0) bad = true; else nums[k] = n; }
  let preview: number | null = null;
  if (fx && open && !bad) { try { preview = evalFormula(renderFx(fx, nums)); } catch { bad = true; } }
  const changed = !!fx && Object.entries(nums).some(([k, v]) => Math.abs(v - fx.v[k]) > 1e-9);
  const apply = async () => {
    if (!fx || bad || preview === null) return;
    setBusy(true);
    let ok = true;
    for (const [k, on] of Object.entries(def)) if (on && fx.k?.[k]) ok = (await ctx.saveDefault(fx.k[k], nums[k])) && ok;
    setBusy(false);
    if (!ok) return;
    if (changed) onApply?.(withValues(fx, nums), eur ? Math.round(preview * 100) : preview);
    stop();
  };
  const canEdit = !!fx && !disabled && !!onApply && Object.keys(fx.v).length > 0;
  void editing;
  const plain = fx ? plainFormula(fx, line) : f?.hand ? t("estimates.fx.p.hand") : null;
  return (
    <div className="space-y-1.5">
      {plain && <div className="text-body font-medium" data-fx-plain="">{title ? `${title}: ` : ""}{plain}</div>}
      {!plain && title && <div className="text-micro text-white/70">{title}</div>}
      {f && (
        <div className="font-mono text-small tabular-nums text-white/80" data-fx-formula="">
          {open && fx && !bad ? renderFx(fx, nums) : f.text} = <b className="text-white">{open && preview !== null ? shownValue(eur ? Math.round(preview * 100) : preview, eur) : shownValue(value, eur)}</b>
        </div>
      )}
      {fx && WHOLE.test(fx.t) && <div className="text-micro text-white/75" data-fx-whole="">{t("estimates.fx.whole")}</div>}
      {f?.hand && <div className="text-micro text-white/75">{t("estimates.fx.handHint")}</div>}
      {why && <div className="text-white/85">{why}</div>}
      {note && <div className="text-[#F6C77A]">{note}</div>}
      {canEdit && !open && <button type="button" className="rounded-md px-1 py-0.5 text-micro text-white/85 underline underline-offset-2 hover:text-white" onClick={start}>{t("estimates.fx.edit")}</button>}
      {canEdit && open && fx && (
        <div className="space-y-2 border-t border-white/15 pt-2">
          <table className="w-full text-small">
            <tbody>
              {Object.keys(fx.v).map((k) => (
                <tr key={k}>
                  <td className="py-0.5 pr-2 text-white/70"><span className="font-mono">{k}</span> · {fxLabel(k, fx.k?.[k], line)}</td>
                  <td className="w-20 py-0.5">
                    <input aria-label={fxLabel(k, fx.k?.[k], line)} inputMode="decimal" value={vals[k] ?? ""} autoFocus={k === Object.keys(fx.v)[0]}
                      onChange={(e) => setVals((s) => ({ ...s, [k]: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void apply(); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(); } }}
                      className="w-full rounded-md border border-white/25 bg-white/10 px-1.5 py-0.5 text-right tabular-nums text-white outline-none focus:border-white" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {ctx.canDefault && Object.keys(fx.k ?? {}).length > 0 && (
            <div className="space-y-1">
              {Object.keys(fx.k ?? {}).map((k) => (
                <label key={k} className="flex items-start gap-1.5 text-micro text-white/85">
                  <input type="checkbox" className="mt-0.5" checked={!!def[k]} onChange={(e) => setDef((d) => ({ ...d, [k]: e.target.checked }))} />
                  <span>{t("estimates.fx.asDefault", { name: fxLabel(k, fx.k![k], line) })}</span>
                </label>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-lg px-2.5 py-1 text-small text-white/80 hover:text-white" onClick={stop}>{t("estimates.fx.cancel")}</button>
            <button type="button" className="rounded-lg bg-white px-3 py-1 text-small font-semibold text-ink disabled:opacity-40" disabled={bad || busy || (!changed && !Object.values(def).some(Boolean))} onClick={() => void apply()}>{t("estimates.fx.apply")}</button>
          </div>
        </div>
      )}
      {!open && <div className="text-micro text-white/70">{t("estimates.fx.escHint")}</div>}
    </div>
  );
}
