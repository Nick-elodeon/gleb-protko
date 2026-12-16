"use client";
/**
 * Formulas in the estimate editor, like a spreadsheet. Every automatic number knows the formula it came from (calc.ts `f`). The
 * cell shows only the number (a computed one with a dotted underline); pointing at it, clicking or moving to it with the keyboard opens
 * a small dark card: the formula in plain words, the formula with its numbers, why the number is what it is, «Поправить здесь» (the
 * formula in words, edited in the cell, this estimate only) and «Правило для новых смет…» (only the coefficients that are rules, as
 * sentences; owner and estimators). Typing «=» in a cell opens the formula editor (`FormulaHelp`). The PDF never shows formulas.
 */
import { createContext, useContext, useState } from "react";
import { evalFormula, fnum, FormulaError, REF_WORDS, REFS, renderFx, withValues, type Fx, type FxVars, type RefName } from "@/lib/estimates/formula";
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
 * A coefficient of a rule as a plain sentence for «Правило для новых смет…» («Строчек у ленты», «Припуск на полотно», «Крючков на
 * метр»), with its unit. Only coefficients that live in the rules (`fx.k`) are rules: sizes (высота, ширина, лента, ткань) never are.
 */
export function ruleLabel(name: string, key: string, line = ""): { label: string; unit: string } {
  const k = key.toLowerCase();
  if (/doublehempasses/.test(k)) return { label: t("estimates.fx.r.hemPass"), unit: "" };
  if (/passes|workmeters/.test(k)) return { label: t("estimates.fx.r.passes"), unit: "" };
  if (/workheight/.test(k)) return { label: t("estimates.fx.r.edges"), unit: "" };
  if (/topallowance/.test(k)) return { label: t("estimates.fx.r.top"), unit: t("estimates.unit.m") };
  if (/allowance|romanadd/.test(k)) return { label: t("estimates.fx.r.allowance"), unit: t("estimates.unit.m") };
  if (/hooksperm/.test(k)) return { label: t("estimates.fx.r.hooks"), unit: "" };
  if (/bracketsperm/.test(k)) return { label: t("estimates.fx.r.brackets"), unit: "" };
  if (/ratio|fold/.test(k)) return { label: t("estimates.fx.r.ratio"), unit: "" };
  if (/tapeextra/.test(k)) return { label: t("estimates.fx.r.tapeExtra"), unit: t("estimates.unit.m") };
  if (/dropwidth/.test(k)) return { label: t("estimates.fx.r.roll"), unit: t("estimates.unit.m") };
  if (/rail_m|existing_m|permeter/.test(k)) return { label: t("estimates.fx.r.montageM"), unit: "€" };
  if (/montage\.base/.test(k)) return { label: t("estimates.fx.r.montageBase"), unit: "€" };
  if (/montage:blind/.test(k)) return { label: t("estimates.fx.r.montageBlind"), unit: "€" };
  if (/delivery/.test(k)) return { label: t("estimates.fx.r.delivery"), unit: "€" };
  return { label: fxLabel(name, key, line), unit: "" };
}
/**
 * «Сохранить для новых смет»: every changed coefficient becomes the default for new estimates (its key in the rules / price list);
 * with «Применить и к этой смете» the cell takes the formula with the new numbers too. False when a save failed (nothing applied).
 */
export async function saveRule(fx: Fx, nums: Record<string, number>, o: { here: boolean; eur?: boolean; saveDefault: (key: string, value: number) => Promise<boolean>; onApply?: (fx: Fx, value: number) => void }): Promise<boolean> {
  let ok = true;
  for (const k of ruleKeys(fx)) if (nums[k] !== undefined && Math.abs(nums[k] - fx.v[k]) > 1e-9) ok = (await o.saveDefault(fx.k![k], nums[k])) && ok;
  if (!ok) return false;
  if (o.here && o.onApply) {
    const next = withValues(fx, Object.fromEntries(ruleKeys(fx).filter((k) => nums[k] !== undefined).map((k) => [k, nums[k]])));
    const v = evalFormula(renderFx(next));
    o.onApply(next, o.eur ? Math.round(v * 100) : v);
  }
  return true;
}

/** The coefficients of a formula that are rules (stored in the rules / the price list), in template order. */
export const ruleKeys = (fx: Fx | null | undefined): string[] => (fx ? Object.keys(fx.k ?? {}).filter((n) => n in fx.v && !!fx.k![n]) : []);

/**
 * The dark card of a number: the formula in plain words («Работа: высота × 12 краёв + лента × 3 строчки»), the formula with its
 * numbers (small; a hand formula with words — with the row's current numbers), why the number is what it is, a note (no price), and
 * two clear actions (owner 15.12): «Поправить здесь» — the cell's formula opens in the cell in words («=высота*12+лента*3»), only
 * this estimate; «Правило для новых смет…» — only the real coefficients of the formula as sentences («Строчек у ленты: [2]»), saved for
 * new estimates (owner and estimators), «Применить и к этой смете» optional. `onPin(true)` while the rule is edited, so the card stays.
 */
export function FxCard({ title, line, f, value, eur, why, note, disabled, editing, onApply, onHere, onPin }: {
  title?: string; /** fabric / work / tape / hooks / rail / montage: the words of the plain line. */ line?: string; f?: CellFormula; value: number; eur?: boolean; why?: string | null; note?: string | null; disabled?: boolean;
  /** The cell is being typed in: no actions. */ editing?: boolean;
  /** «Применить и к этой смете»: the formula with the new coefficients and its value. */
  onApply?: (fx: Fx, value: number) => void;
  /** «Поправить здесь»: open the cell's formula in the cell. */
  onHere?: () => void;
  onPin?: (on: boolean) => void;
}) {
  const ctx = useFx();
  const fx = f?.fx ?? null;
  const keys = ruleKeys(fx);
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [here, setHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const start = () => {
    setVals(Object.fromEntries(keys.map((k) => [k, fnum(fx!.v[k]).replace(".", ",")])));
    setHere(false); setOpen(true); onPin?.(true);
  };
  const stop = () => { setOpen(false); onPin?.(false); };
  const nums: Record<string, number> = {};
  let bad = false;
  if (fx && open) for (const k of keys) { const s = vals[k] ?? ""; const n = Number(s.replace(/\s/g, "").replace(",", ".")); if (!s.trim() || !Number.isFinite(n) || n < 0) bad = true; else nums[k] = n; }
  let preview: number | null = null;
  if (fx && open && !bad) { try { preview = evalFormula(renderFx(fx, { ...fx.v, ...nums })); } catch { bad = true; } }
  const changed = !!fx && keys.some((k) => nums[k] !== undefined && Math.abs(nums[k] - fx.v[k]) > 1e-9);
  const save = async () => {
    if (!fx || bad || preview === null || !changed) return;
    setBusy(true);
    const ok = await saveRule(fx, nums, { here, eur, saveDefault: ctx.saveDefault, onApply });
    setBusy(false);
    if (ok) stop();
  };
  const canHere = !disabled && !editing && !!onHere && (!!fx || !!f?.hand);
  const canRule = !disabled && !editing && !!fx && keys.length > 0 && ctx.canDefault;
  const plain = fx ? plainFormula(fx, line) : f?.hand ? f.text : null;
  const shownF = f?.hand && f.subst ? f.subst : f?.text;
  return (
    <div className="space-y-1.5">
      {plain && <div className="text-body font-medium" data-fx-plain="">{title ? `${title}: ` : ""}{plain}</div>}
      {!plain && title && <div className="text-micro text-white/70">{title}</div>}
      {f && (
        <div className="font-mono text-small tabular-nums text-white/80" data-fx-formula="">
          {open && fx && !bad ? renderFx(fx, { ...fx.v, ...nums }) : shownF} = <b className="text-white">{open && preview !== null ? shownValue(eur ? Math.round(preview * 100) : preview, eur) : shownValue(value, eur)}</b>
        </div>
      )}
      {fx && WHOLE.test(fx.t) && <div className="text-micro text-white/75" data-fx-whole="">{t("estimates.fx.whole")}</div>}
      {f?.hand && <div className="text-micro text-white/75">{f.subst ? t("estimates.fx.liveHint") : t("estimates.fx.handHint")}</div>}
      {why && <div className="whitespace-pre-line text-white/85" data-why-card="">{why}</div>}
      {note && <div className="text-[#F6C77A]">{note}</div>}
      {!open && (canHere || canRule) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {canHere && <button type="button" data-fx-here="" className="rounded-md px-1 py-0.5 text-micro font-semibold text-white underline underline-offset-2 hover:text-white" onClick={onHere}>{t("estimates.fx.here")}</button>}
          {canRule && <button type="button" data-fx-rule="" className="rounded-md px-1 py-0.5 text-micro text-white/85 underline underline-offset-2 hover:text-white" onClick={start}>{t("estimates.fx.rule")}</button>}
        </div>
      )}
      {open && fx && (
        <div className="space-y-2 border-t border-white/15 pt-2" data-fx-rules="">
          {keys.map((k) => {
            const { label, unit } = ruleLabel(k, fx.k![k], line);
            return (
              <div key={k}>
                <label className="flex items-center gap-2 text-small">
                  <span className="flex-1 text-white/90">{label}:</span>
                  <input aria-label={label} inputMode="decimal" value={vals[k] ?? ""} autoFocus={k === keys[0]}
                    onChange={(e) => setVals((s) => ({ ...s, [k]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(); } }}
                    className="w-16 rounded-md border border-white/25 bg-white/10 px-1.5 py-0.5 text-right tabular-nums text-white outline-none focus:border-white" />
                  {unit && <span className="w-4 text-micro text-white/70">{unit}</span>}
                </label>
                <div className="text-micro text-white/60">{here ? t("estimates.fx.ruleNoteHere") : t("estimates.fx.ruleNote")}</div>
              </div>
            );
          })}
          {onApply && (
            <label className="flex items-center gap-1.5 text-micro text-white/85">
              <input type="checkbox" checked={here} onChange={(e) => setHere(e.target.checked)} data-fx-here-too="" />
              <span>{t("estimates.fx.ruleHereToo")}</span>
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-lg px-2.5 py-1 text-small text-white/80 hover:text-white" onClick={stop}>{t("estimates.fx.cancel")}</button>
            <button type="button" className="rounded-lg bg-white px-3 py-1 text-small font-semibold text-ink disabled:opacity-40" disabled={bad || busy || !changed} onClick={() => void save()}>{t("estimates.fx.ruleSave")}</button>
          </div>
        </div>
      )}
      {!open && <div className="text-micro text-white/70">{t("estimates.fx.escHint")}</div>}
    </div>
  );
}

/** Labels of the word chips of the formula editor. */
export const refLabel = (r: RefName) => ({
  H: t("estimates.fx.ref.H"), W: t("estimates.fx.ref.W"), B: t("estimates.fx.ref.B"), L: t("estimates.fx.ref.L"),
  A: t("estimates.fx.ref.A"), n: t("estimates.fx.ref.n"), k: t("estimates.fx.ref.k"), N: t("estimates.fx.ref.N"),
})[r];

/** A formula that does not read, said in Russian: «Не понимаю “высотта” — может, “высота”?». `self` — the row's own word. */
export function formulaErrorText(e: unknown, self?: RefName | null): string {
  if (!(e instanceof FormulaError)) return t("estimates.fx.e.syntax");
  if (e.code === "word") return e.hint ? t("estimates.fx.e.suggest", { word: e.word ?? "", hint: e.hint }) : t("estimates.fx.e.unknown", { word: e.word ?? "" });
  if (e.code === "noValue") return self && e.word === REF_WORDS[self].ru ? t("estimates.fx.e.self", { word: e.word ?? "" }) : t("estimates.fx.e.noValue", { word: e.word ?? "" });
  if (e.code === "char") return t("estimates.fx.e.char", { c: e.word ?? "" });
  if (e.code === "div0") return t("estimates.fx.e.div0");
  return t("estimates.fx.e.syntax");
}

/**
 * The formula editor under a cell, like Google Sheets (owner 15.12): the live result while typing («= 55,13 м строчки») or what is
 * wrong, and a row of word chips that insert references (высота, ширина, карниз, лента, ткань, полотна, сборка, кол-во окон).
 * Chips do not take the focus from the cell; Enter / Tab commit, Esc cancels.
 */
export function FormulaHelp({ text, vars, self, money, unit, onInsert }: { text: string; vars?: FxVars; self?: RefName | null; money?: boolean; unit?: string; onInsert: (word: string) => void }) {
  const body = text.trim().replace(/^=/, "").trim();
  let res: { ok: true; v: number } | { ok: false; msg: string } | null = null;
  if (body) { try { const v = evalFormula(text, vars); res = v < 0 ? { ok: false, msg: t("estimates.ui.badNumber") } : { ok: true, v }; } catch (e) { res = { ok: false, msg: formulaErrorText(e, self) }; } }
  const chips = REFS.filter((r) => vars?.[r] !== undefined && r !== self);
  return (
    <div className="space-y-2" data-fx-help="">
      <div className="font-mono text-body tabular-nums" aria-live="polite" data-fx-result="">
        {!res ? <span className="text-white/70">{t("estimates.fx.e.empty")}</span>
          : res.ok ? <>= <b>{money ? res.v.toFixed(2).replace(".", ",") : fnum(res.v).replace(".", ",")}</b>{unit ? ` ${unit}` : ""}</>
          : <span className="font-sans text-small text-[#F6C77A]" data-fx-error="">{res.msg}</span>}
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1" data-fx-chips="">
          {chips.map((r) => (
            <button key={r} type="button" tabIndex={-1} title={`${REF_WORDS[r].lv} · ${r} = ${fnum(vars![r]!).replace(".", ",")}`}
              className="rounded-full border border-white/25 px-2 py-0.5 text-micro text-white/90 hover:border-white hover:bg-white/10"
              onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} onClick={() => onInsert(REF_WORDS[r].ru)}>
              {refLabel(r)}
            </button>
          ))}
        </div>
      )}
      <div className="text-micro text-white/60">{chips.length ? t("estimates.fx.helpHint") : t("estimates.fx.helpHintNoWords")}</div>
    </div>
  );
}
