/**
 * «Правила расчёта» (owner 16.12): the calculation METHODS of the estimates as data. Every number the code used to compute in a
 * hard-coded branch (fabric metres per kind, MV drops, sewing, roman tape, hooks, montage, delivery, supplier price…) is a SLOT with a
 * formula in words (formula.ts: высота, ширина, сборка… + the context words of formula-ctx.ts, functions округлить_вверх / округлить /
 * макс / мин / если, conditions). Version 1 of every slot (`seed`) is the code's behaviour, written as a formula — the engine evaluates
 * the formula, the code value is only the fallback when a formula is missing or does not evaluate (logged).
 *
 * A changed method is a new version in `estimate_formulas` (DB, ./service.ts); the CURRENT set of changed slots travels in
 * `EstimateRules.formulas` (loadRules) and is frozen into a new estimate's `rules_snap` — so a change applies to NEW estimates only,
 * an existing estimate keeps the formulas it was made with (no `formulas` in its snapshot = version 1 = the code). Pure: browser and server.
 */
import { evalFormula, type EvalVars } from "../formula";

export type SlotGroup = "curtain" | "combo" | "roman" | "blind" | "cornice" | "montage" | "delivery" | "block" | "supplier";
/** m — metres, pcs — pieces, count — a count the next formulas read, m2, eur — a price in euros. `per`: evaluated per window / blind and summed. */
export type SlotDef = { key: string; group: SlotGroup; unit: "m" | "pcs" | "count" | "m2" | "eur"; words: readonly string[]; seed: string; per?: "window" | "blind" };

const S = (key: string, group: SlotGroup, unit: SlotDef["unit"], words: string[], seed: string, per?: SlotDef["per"]): SlotDef => ({ key, group, unit, words, seed, ...(per ? { per } : {}) });

/**
 * The slots, in the order the page lists them. `words` — what the formula may read (row sizes H W B L A n k N, context keys).
 * Seeds reproduce the code exactly (tests/estimates-formulas-parity.test.ts runs every estimate test with a parity check).
 */
export const SLOTS: readonly SlotDef[] = [
  // ---- curtains / tulle / velvet (smart/index.ts curtainLines)
  S("curtain.fabric.width", "curtain", "m", ["W", "k", "a", "N", "n", "H", "tulle", "velvet", "blackout"], "округлить_вверх(ширина × сборка + припуск × окна; 0.1)"),
  S("curtain.tape.width", "curtain", "m", ["A", "e", "N", "n"], "ткань + запас_ленты × окна"),
  S("curtain.drops", "curtain", "count", ["W", "k", "rw", "tol", "n", "H", "velvet", "tulle", "blackout"],
    "если(полотна = 2 и ширина_рулона <= 1.6; 2 × макс(1; округлить_вверх(ширина × сборка ÷ 2 ÷ ширина_рулона − допуск)); макс(полотна; округлить_вверх(ширина × сборка ÷ ширина_рулона − допуск)))"),
  S("curtain.dropAllowance", "curtain", "m", ["d", "top", "hem", "velvet", "tulle", "blackout"], "если(подгиб > 0; макс(припуск_полотна; запас_сверху + 2 × подгиб); припуск_полотна)"),
  S("curtain.fabric.height", "curtain", "m", ["H", "d", "drops", "ceilA", "rw", "velvet", "tulle", "blackout"], "если(округлять_ткань; округлить_вверх((высота + припуск_полотна) × отрезы; 0.1); (высота + припуск_полотна) × отрезы)"),
  S("curtain.tape.height", "curtain", "m", ["drops", "rw", "A"], "отрезы × ширина_рулона"),
  S("curtain.passes", "curtain", "count", ["hem", "tp", "hp", "p0", "velvet", "tulle", "blackout"], "если(подгиб > 0; проходы_ленты + проходы_подгиба; проходы_обычно)"),
  S("curtain.edges", "curtain", "count", ["hcut", "n", "N", "drops"], "если(крой_по_высоте; если(полотна = 2; 4 × округлить_вверх(отрезы ÷ 2); 2 × отрезы); 2 × полотна × окна)"),
  S("curtain.work", "curtain", "m", ["H", "edges", "A", "L", "p", "lined", "byA", "velvet", "tulle", "blackout"], "(высота × швы + если(по_ткани; ткань; лента) × проходы) × если(подкладка; 2; 1)"),
  // owner 16.12: «если ткань с рисунком — у неё обязательно будет раппорт; добавлять 50 см ко всему объёму этой ткани» — once per fabric
  // line of a block (curtain / tulle / blackout and the main fabric of a combined curtain), never per drop; metres typed by hand win
  S("fabric.repeat", "curtain", "m", ["pat"], "если(с_рисунком; 0.5; 0)"),
  S("curtain.hooks", "curtain", "pcs", ["W", "n", "hpm"], "полотна × округлить_вверх(ширина ÷ полотна × крючков_на_метр)", "window"),
  // ---- combined curtain: main fabric on top + a band of another fabric at the bottom (owner 16.12, №439; smart/index.ts comboLines)
  S("combo.pieces", "combo", "count", ["W", "k", "rw", "n"], "макс(полотна; округлить(ширина × сборка ÷ ширина_рулона); округлить_вверх(ширина × 1.7 ÷ ширина_рулона))"),
  S("combo.flat", "combo", "m", ["pieces", "rw"], "куски × ширина_рулона"),
  S("combo.sewn", "combo", "m", ["flat", "W", "k"], "мин(плоская_ширина; ширина × сборка)"),
  S("combo.fabric", "combo", "m", ["pieces", "join", "H"], "куски × (стык + 0.2)"),
  S("combo.bottom", "combo", "m", ["flat", "H", "join"], "плоская_ширина + 0.2"),
  S("combo.trim", "combo", "m", ["flat", "n"], "плоская_ширина + 0.2 × полотна"),
  S("combo.lining", "combo", "m", ["flat", "H"], "плоская_ширина + 0.3"),
  S("combo.passes", "combo", "count", ["deco"], "2 + 2 + 1 + если(с_декором; 2; 0)"),
  S("combo.tape", "combo", "m", ["flat", "n"], "плоская_ширина + 0.2 × полотна"),
  S("combo.work", "combo", "m", ["H", "edges", "L", "p", "lined"], "(высота × швы + лента × проходы) × если(подкладка; 1.5; 1)"),
  // ---- roman blinds (romanLines, romanTapeLines)
  S("roman.pieces", "roman", "count", ["H", "a", "rw"], "если(ширина_рулона > 0; макс(1; округлить_вверх((высота + припуск) ÷ ширина_рулона)); 1)", "blind"),
  S("roman.fabric", "roman", "m", ["W", "a", "blinds", "step"], "округлить_вверх(ширина + припуск × изделия; шаг)"),
  S("roman.fabric.narrow", "roman", "m", ["W", "H", "a", "step", "pieces"], "округлить_вверх(ширина + припуск; шаг) × куски", "blind"),
  S("roman.work", "roman", "m2", ["W", "H", "lined"], "ширина × высота × если(подкладка; 2; 1)", "blind"),
  S("roman.tape", "roman", "m", ["W", "H", "s3", "per", "vert", "bottom"], "округлить_вверх(если(три_стороны; 2 × высота + ширина; если(периметр; 2 × (ширина + высота); если(по_бокам; 2 × высота; ширина))); 0.1)", "blind"),
  S("roman.tape.work", "roman", "m", ["W", "H", "sm", "s3", "per", "vert", "bottom"], "швы_ленты × если(три_стороны; 2 × высота + ширина; если(периметр; 2 × (ширина + высота); если(по_бокам; 2 × высота; ширина)))", "blind"),
  S("roman.mechanism", "roman", "eur", ["cell", "mk", "W", "H"], "округлить_вверх(ячейка × наценка)", "blind"),
  // ---- blinds without a supplier price (blindHint)
  S("blind.hint", "blind", "eur", ["area", "pm2", "minp", "W", "H"], "макс(минимум; округлить(площадь × цена_м2))", "window"),
  // ---- cornice (corniceLines)
  S("cornice.rows", "cornice", "count", ["curtains"], "если(шторы >= 2; 2; 1)"),
  S("cornice.rail", "cornice", "m", ["B", "rows"], "карниз × ряды"),
  S("cornice.brackets", "cornice", "pcs", ["B", "bpm"], "макс(2; округлить(карниз × кронштейнов_на_метр))"),
  // ---- montage, delivery (position / suggestLines)
  S("montage", "montage", "eur", ["rail", "prm", "cw", "ex", "pex", "blinds", "pb", "add"], "если(рельс > 0; рельс × цена_метра; если(существующий_карниз; ширина_штор × цена_существующий; 0)) + изделия × цена_изделия + добавка"),
  S("delivery", "delivery", "eur", ["zone"], "цена_зоны"),
  // ---- a block added by hand in the editor (calc.ts autoQuantities)
  S("block.fabric", "block", "m", ["base", "k", "a", "step", "H", "tulle", "blackout"], "если(шаг > 0; округлить_вверх(база × сборка + припуск; шаг); база × сборка + припуск)"),
  S("block.work", "block", "m", ["H", "kh", "A", "km"], "высота × коэф_высоты + ткань × коэф_ткани"),
  S("block.tape", "block", "m", ["A", "e", "hasTape"], "если(с_лентой и ткань > 0; ткань + запас_ленты; 0)"),
  S("block.hooks", "block", "pcs", ["base", "hpm", "hasHooks"], "если(с_крючками; округлить_вверх(база × крючков_на_метр); 0)"),
  S("block.roman.fabric", "block", "m", ["H", "radd"], "если(высота > 0; высота + добавка_римской; 0)"),
  S("block.roman.work", "block", "m2", ["W", "H"], "ширина × высота"),
  S("block.montage.curtain", "block", "eur", ["rail", "prm", "pmb"], "если(рельс > 0; рельс × цена_метра + монтаж_основа; 0)"),
  S("block.montage.blinds", "block", "eur", ["pb"], "цена_изделия"),
  // ---- supplier prices (src/lib/suppliers)
  S("supplier.zaluzi", "supplier", "eur", ["pur", "vat", "mk"], "закупка × ндс × наценка"),
  S("supplier.dextera", "supplier", "eur", ["pur", "vat", "mk"], "закупка × ндс × наценка"),
  S("supplier.anwis", "supplier", "eur", ["list", "disc", "mk"], "прайс × (1 − скидка) × наценка"),
];
export const SLOT = new Map(SLOTS.map((s) => [s.key, s]));
export const GROUPS: readonly SlotGroup[] = ["curtain", "combo", "roman", "blind", "cornice", "montage", "delivery", "block", "supplier"];
export const isSlot = (key: string) => SLOT.has(key);

/** A changed slot as it travels in the rules: the formula and its version (≥ 2; version 1 is the seed). */
export type FormulaOverride = { text: string; version: number };
/** The changed slots in force (key → formula); absent key = version 1 (the seed). */
export type FormulaSet = Record<string, FormulaOverride>;

/** The formula of a slot in a set: the override, else the seed. */
export function formulaOf(set: FormulaSet | null | undefined, key: string): { text: string; version: number; custom: boolean } {
  const o = set?.[key];
  if (o && typeof o.text === "string" && o.text.trim()) return { text: o.text, version: o.version, custom: true };
  return { text: SLOT.get(key)?.seed ?? "", version: 1, custom: false };
}

/** Set by the parity test: a seed that disagrees with the code throws (ESTIMATE_FORMULA_PARITY=1). */
const parityOn = () => typeof process !== "undefined" && process.env?.ESTIMATE_FORMULA_PARITY === "1";
const warned = new Set<string>();

export type SlotResult = { value: number; custom: FormulaOverride | null; fallback: boolean };

/**
 * The value of a slot: its formula (override or seed) on `vars`; a formula that does not evaluate (a word this place has no value for, a
 * typo, ÷ 0) → the code's value, logged once per key and text. With the parity check on, a seed must give the code's value.
 */
/** With the parity check on: how often each slot was evaluated (the parity test asserts every slot is reached). */
export const slotHits = new Map<string, number>();

export function slot(set: FormulaSet | null | undefined, key: string, vars: EvalVars, code: number): SlotResult {
  const f = formulaOf(set, key);
  if (parityOn()) slotHits.set(key, (slotHits.get(key) ?? 0) + 1);
  if (!f.text) return { value: code, custom: null, fallback: true };
  try {
    const value = evalFormula(f.text, vars);
    const differs = SLOT.get(key)?.unit === "eur" ? eurToCents(value) !== eurToCents(code) : Math.abs(value - code) > 1e-6;
    if (!f.custom && parityOn() && differs) throw new Error(`[estimate-formulas] parity ${key}: formula ${value} ≠ code ${code} (${JSON.stringify(vars)})`);
    return { value, custom: f.custom ? { text: f.text, version: f.version } : null, fallback: false };
  } catch (e) {
    if (parityOn() && (!f.custom || /parity/.test((e as Error).message))) throw new Error(`[estimate-formulas] parity ${key}: ${(e as Error).message}`);
    const tag = `${key}|${f.text}`;
    if (!warned.has(tag)) { warned.add(tag); console.warn(`[estimate-formulas] ${key} v${f.version}: ${(e as Error).message} — code value used`); }
    return { value: code, custom: null, fallback: true };
  }
}

/** Euros of a slot → cents, a half cent rounded up the way the money helpers do (15.015 → 1502, not 1501.4999…). */
export const eurToCents = (eur: number) => Math.round(Number((eur * 100).toFixed(6)));

/** The changed slots of the rules (an estimate's frozen rules or the current ones). */
export function formulasOf(rules: { formulas?: unknown } | null | undefined): FormulaSet | undefined {
  const f = rules?.formulas;
  return f && typeof f === "object" && !Array.isArray(f) ? (f as FormulaSet) : undefined;
}

/** A typical value of every word (a 2.4 × 2.6 window, tulle 1:2, a pair) — the live preview of the editor («на примере»). */
const EXAMPLE: Record<string, number> = {
  H: 2.6, W: 2.4, B: 2.4, L: 5.1, A: 5, n: 2, k: 2, N: 1, rw: 1.4, a: 0.25, d: 0.3, top: 0.1, hem: 0, drops: 4, tol: 0.2, e: 0.1, edges: 4, p: 3, tp: 2, hp: 3, p0: 3,
  lined: 0, byA: 0, hcut: 0, tulle: 0, velvet: 0, blackout: 0, ceilA: 1, hpm: 15, step: 0.05, pieces: 1, blinds: 1, s3: 1, per: 0, vert: 0, bottom: 0, sm: 2,
  cell: 40, mk: 2.42, area: 2, pm2: 60, minp: 60, rows: 2, bpm: 1.7, curtains: 2, rail: 4.8, prm: 16, cw: 0, ex: 0, pex: 10, pb: 30, add: 0, zone: 20,
  join: 2.1, flat: 9, deco: 1, pat: 1, base: 2.4, kh: 2, km: 2, hasTape: 1, hasHooks: 1, radd: 0.35, pmb: 0, pur: 61.78, vat: 1.21, disc: 0.3, list: 100,
};
/** The example values of the words a slot reads. */
export function exampleVars(key: string): EvalVars {
  const s = SLOT.get(key);
  return Object.fromEntries((s?.words ?? []).map((w) => [w, EXAMPLE[w] ?? 1])) as EvalVars;
}
