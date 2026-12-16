/**
 * The estimate calculator: a pure function (no DB, no React), the same on the server (PDF, list totals, bot) and in the browser
 * (live recalculation). Inputs: the document, the rules, the catalog. Output: every line with its automatic and effective
 * quantity / price, block, position and summary totals, PVN, discount, prepayment balance and the internal cost section.
 *
 * Sheet formulas reproduced (Tame.xlsx «Tāme»): line = qty × price (× (1 − discount) in «ar atlaide»); KOPĀ = Σ lines;
 * t.sk. PVN = KOPĀ × 21/121; position = (curtain blocks + Papildus + Montāžas maksa) × Logu skaits; Kopējā summa = Σ positions
 * + Transporta pakalpojumi; ar atlaidi = summa − summa × atlaide; T. sk. PVN = ar atlaidi × 21/121.
 */
import { lineTotal, percentOf, roundDiv, type Cents } from "../money";
import type { BlockInput, BlockKind, CatalogItem, EstimateDoc, EstimateRules, ExtraInput, LineKey, PositionInput } from "./types";
import { LINE_KEYS } from "./types";
import { evalFormula, hasRefs, prettyFormula, renderFx, subStep, substFormula, type Fx, type FxVars, type RefName } from "./formula";
import { foldOf, panelsOf } from "./ui";
import { eurToCents, formulasOf, slot } from "./formulas/registry";
import { fxOfFormula } from "./formulas/display";

export type LineResult = {
  key: LineKey; name: string;
  qtyAuto: number; qty: number; qtyManual: boolean;
  priceAuto: Cents; price: Cents; priceManual: boolean;
  discount: number; discountManual: boolean; total: Cents;
  /** Purchase price per unit; null = nobody entered it (shown «?», the margin is incomplete). */
  costUnit: Cents | null; cost: Cents;
  /** The formula of the quantity (editor «ƒ», never the PDF). */
  f: CellFormula;
};
/**
 * Formula of a cell: `fx` — automatic, with its coefficients (the «?» popover edits them); `hand` — typed by a person
 * («=2.4*2+0.3»), kept until they type a plain number. `text` is ready to show (no «= value»). null — a plain number.
 */
export type CellFormula = { text: string; hand: boolean; fx: Fx | null;
  /** A hand formula with words («высота × 12 + лента × 3»): the same with the row's current numbers («2.5 × 12 + 5.1 × 3»). */
  subst?: string } | null;
/** The sizes the words of a formula read in a block row: the window's (H, W, B, N), the block's ratio (k), panels (n), fabric (A), tape (L). */
export type BlockResult = { id: string; kind: BlockKind; fold: number; base: number; lines: LineResult[]; total: Cents; vat: Cents; cost: Cents; vars: FxVars };
export type ExtraResult = { id: string; qtyAuto: number | null; qty: number; total: Cents; cost: Cents; f: CellFormula;
  /** Price formula (euros) of a supplier blind: «61.78 × 1.21 × 2»; null when the price was typed by hand. */
  priceF: CellFormula };
export type PositionResult = {
  id: string; windows: number; base: number;
  blocks: BlockResult[]; extras: ExtraResult[];
  blocksTotal: Cents; extrasTotal: Cents; extrasVat: Cents;
  montageAuto: Cents; montage: Cents; montageManual: boolean;
  /** Formula of the montage sum, in euros. */
  montageF: CellFormula;
  /** What the words of a formula read in a row of «Карниз и монтаж» / the montage: the window, fabric and tape of all its products. */
  vars: FxVars;
  /** (blocks + extras + montage) per window. */
  perWindow: Cents;
  /** perWindow × windows (Kopējā summa of the position). */
  total: Cents; vat: Cents; cost: Cents;
};
export type CostRow = { key: "fabric" | "work" | "tape" | "hooks" | "rail" | "other"; name: string; qty: number; unit: Cents | null; total: Cents };
export type Warning = { code: "no_size" | "no_price" | "blinds_min" | "delivery_manual" | "no_positions"; positionId?: string; blockId?: string; text?: string };
export type EstimateResult = {
  positions: PositionResult[];
  windows: number;
  montage: Cents;
  positionsTotal: Cents;
  /** Header fee lines (measurement, designer visit). */
  fees: Cents;
  delivery: Cents;
  deliveryManual: boolean;
  /** Formula of the delivery price, in euros. */
  deliveryF: CellFormula;
  total: Cents;
  discount: Cents;
  totalWithDiscount: Cents;
  vat: Cents;
  net: Cents;
  payments: { amount: Cents; balance: Cents }[];
  paid: Cents;
  balance: Cents;
  /** `missing`: cost rows without a purchase price — the total and the margin count only the known ones (incomplete). */
  cost: { rows: CostRow[]; total: Cents; margin: Cents; marginPercent: number | null; revenueNet: Cents; missing: string[]; complete: boolean };
  productType: string;
  warnings: Warning[];
};

const r2 = (n: number) => Math.round(n * 100 + (n >= 0 ? 1e-9 : -1e-9)) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const pos = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Catalog lookup by code / name: exact, then «starts with» (sheet names carry a colour: «Blek 24 col 12»). */
export function findItem(catalog: readonly CatalogItem[], kinds: readonly CatalogItem["kind"][], name: string): CatalogItem | null {
  const n = norm(name);
  if (!n) return null;
  const list = catalog.filter((c) => kinds.includes(c.kind));
  let best: CatalogItem | null = null;
  let bestLen = 0;
  for (const c of list) {
    const aliases = Array.isArray(c.data?.aliases) ? (c.data.aliases as unknown[]).filter((a): a is string => typeof a === "string") : [];
    for (const key of [c.code.replace(/^[a-z_]+:/, ""), c.name, ...aliases]) {
      const k = norm(key);
      if (!k) continue;
      if (k === n) return c;
      // «Blek 24 col 12» → the item «Blek 24»; a longer match wins («Blek 24» over «Blek»).
      if ((n.startsWith(k + " ") || n.startsWith(k)) && k.length > bestLen && k.length >= 3) { best = c; bestLen = k.length; }
    }
  }
  return best;
}

/** Tax inside a VAT-inclusive amount (sheet: × 21/121). */
export const vatInside = (gross: Cents, rate: number): Cents => (rate > 0 ? roundDiv(gross * Math.round(rate * 100), 10_000 + Math.round(rate * 100)) : 0);

function discounted(total: Cents, discount: number): Cents {
  return discount > 0 ? total - percentOf(total, discount) : total;
}

/**
 * The formula of a value: a hand formula wins while the value is the one it gives; an automatic formula shows only while
 * it still gives the value (a typed number drops it). `eur`: value in cents, formulas in euros.
 */
export function formulaOf(value: number, opts: { qf?: string | null; fx?: Fx | null; auto?: Fx | null; eur?: boolean; vars?: FxVars }): CellFormula {
  const v = opts.eur ? value / 100 : value;
  const near = (x: number) => Math.abs(x - v) < 0.0051;
  const ok = (src: string, vars?: FxVars) => { try { return near(evalFormula(src, vars)); } catch { return false; } };
  if (opts.qf && ok(opts.qf, opts.vars)) return hasRefs(opts.qf) ? { text: prettyFormula(opts.qf), hand: true, fx: null, subst: substFormula(opts.qf, opts.vars ?? {}) } : { text: prettyFormula(opts.qf), hand: true, fx: null };
  for (const fx of [opts.fx, opts.auto]) if (fx && ok(renderFx(fx))) return { text: renderFx(fx), hand: false, fx };
  return null;
}

/** Automatic formulas of a block (the same arithmetic as autoQuantities, with the coefficients named). */
export function autoFormulas(b: Pick<BlockInput, "kind" | "fold">, p: Pick<PositionInput, "cornice" | "width" | "height">, rules: EstimateRules, fabricQty?: number | null): Record<LineKey, Fx | null> {
  const k = rules.kinds[b.kind];
  const kp = `rules:kinds.${b.kind}`;
  const base = baseOf(p);
  const h = pos(p.height);
  if (b.kind === "roman") {
    const w = pos(p.width) || base;
    const F = formulasOf(rules);
    return {
      fabric: F?.["block.roman.fabric"] ? fxOfFormula(F["block.roman.fabric"].text, { H: h, radd: k.romanAdd ?? 0 }) : h ? { t: "{H} + {a}", v: { H: h, a: k.romanAdd ?? 0 }, k: { a: `${kp}.romanAdd` } } : null,
      work: F?.["block.roman.work"] ? fxOfFormula(F["block.roman.work"].text, { W: w, H: h }) : { t: "{W} × {H}", v: { W: w, H: h } }, tape: null, hooks: null,
    };
  }
  const fold = b.fold ?? k.fold;
  const step = rules.fabricRound > 0 ? rules.fabricRound : 0;
  const fabric: Fx | null = base ? { t: step ? `⌈{B} × {f} + {a}⌉${subStep(step)}` : "{B} × {f} + {a}", v: { B: base, f: fold, a: k.allowance }, k: { ...(b.fold == null ? { f: `${kp}.fold` } : {}), a: `${kp}.allowance` } } : null;
  const m = fabricQty ?? autoQuantities(b, p, rules).fabric;
  const out: Record<LineKey, Fx | null> = {
    fabric,
    work: { t: "{H} × {h} + {M} × {m}", v: { H: h, h: k.workHeight, M: m, m: k.workMeters }, k: { h: `${kp}.workHeight`, m: `${kp}.workMeters` } },
    tape: k.tape && m ? { t: "{M} + {e}", v: { M: m, e: rules.tapeExtra }, k: { e: "rules:tapeExtra" } } : null,
    hooks: k.hooks ? { t: "⌈{B} × {h}⌉", v: { B: base, h: rules.hooksPerMeter }, k: { h: "rules:hooksPerMeter" } } : null,
  };
  // «Правила расчёта»: a changed slot shows its own formula with the numbers of this block
  const F = formulasOf(rules);
  const kindV = { tulle: b.kind === "tulle" ? 1 : 0, blackout: b.kind === "blackout" ? 1 : 0 };
  const own: [LineKey, string, Record<string, number>][] = [
    ["fabric", "block.fabric", { base, k: fold, a: k.allowance, step, H: h, ...kindV }], ["work", "block.work", { H: h, kh: k.workHeight, A: m, km: k.workMeters }],
    ["tape", "block.tape", { A: m, e: rules.tapeExtra, hasTape: k.tape ? 1 : 0 }], ["hooks", "block.hooks", { base, hpm: rules.hooksPerMeter, hasHooks: k.hooks ? 1 : 0 }],
  ];
  for (const [line, key, vars] of own) if (F?.[key]) out[line] = fxOfFormula(F[key].text, vars);
  return out;
}

/** Size the automatic quantities of a block grow from: cornice length, else window width. */
export const baseOf = (p: Pick<PositionInput, "cornice" | "width">) => pos(p.cornice) || pos(p.width);

/**
 * Automatic quantities of a block. Work and tape grow from the EFFECTIVE fabric metres (the sheet: `=(D84*2)+(H73*2)`,
 * `=H73+0.1` read the fabric cell, typed or not): pass `fabricQty` when the fabric line is overridden.
 */
export function autoQuantities(b: Pick<BlockInput, "kind" | "fold">, p: Pick<PositionInput, "cornice" | "width" | "height">, rules: EstimateRules, fabricQty?: number | null): Record<LineKey, number> & { fold: number } {
  const k = rules.kinds[b.kind];
  const fold = b.fold ?? k.fold;
  const base = baseOf(p);
  const h = pos(p.height);
  // «Правила расчёта» (16.12): each quantity is a registry slot «block.*», the code below is version 1 and the fallback
  const F = formulasOf(rules);
  if (b.kind === "roman") {
    const w = pos(p.width) || base;
    return { fold, fabric: r2(slot(F, "block.roman.fabric", { H: h, radd: k.romanAdd ?? 0 }, h ? h + (k.romanAdd ?? 0) : 0).value), work: r3(slot(F, "block.roman.work", { W: w, H: h }, w * h).value), tape: 0, hooks: 0 };
  }
  const step = rules.fabricRound > 0 ? rules.fabricRound : 0;
  const rawFabric = base * fold + k.allowance;
  const kindV = { tulle: b.kind === "tulle" ? 1 : 0, blackout: b.kind === "blackout" ? 1 : 0 };
  const fabric = !base ? 0 : r2(slot(F, "block.fabric", { base, k: fold, a: k.allowance, step, H: h, ...kindV }, step ? Math.ceil(rawFabric / step - 1e-9) * step : rawFabric).value);
  const m = fabricQty ?? fabric;
  const work = r2(slot(F, "block.work", { H: h, kh: k.workHeight, A: m, km: k.workMeters }, h * k.workHeight + m * k.workMeters).value);
  const tape = r2(slot(F, "block.tape", { A: m, e: rules.tapeExtra, hasTape: k.tape ? 1 : 0 }, k.tape && m ? m + rules.tapeExtra : 0).value);
  const rawHooks = k.hooks ? base * rules.hooksPerMeter : 0;
  // hooks are pieces: always whole, up (owner 15.12 «как ты поставишь 0.7 крючка?»); `hooksRound` is kept for old stored rules
  const hooks = slot(F, "block.hooks", { base, hpm: rules.hooksPerMeter, hasHooks: k.hooks ? 1 : 0 }, Math.ceil(r3(rawHooks) - 1e-9)).value;
  return { fold, fabric, work, tape, hooks };
}

type AutoPrice = { price: Cents; cost: Cents | null; found: boolean; discount: number };
/** Prices of a block from the live catalog and rules (no snapshots). The server snapshots these into `line.snap`. */
export function livePrices(b: BlockInput, rules: EstimateRules, catalog: readonly CatalogItem[]): Record<LineKey, AutoPrice> {
  return autoPricesLive(b, rules, catalog);
}
/** The snapshot applies while the line's «Veids» is the one it was taken for. */
export const snapValid = (l: { name: string; snap?: { name: string } | null }) => !!l.snap && norm(l.snap.name) === norm(l.name);

/**
 * Snapshots taken before 09.12 froze invented purchase rates (work 1.50 / 1.75 / 14.00 €, tape 0.90 €) and 0 for unknown fabrics:
 * those read as «unknown». Hooks 0.02 € is real (the sheet's F86).
 */
const LEGACY_COST: Partial<Record<BlockKind, number>> = { tulle: 150, curtain: 175, blackout: 175, roman: 1400 };
function snapCost(key: LineKey, kind: BlockKind, cost: Cents | null | undefined): Cents | null {
  if (cost === null || cost === undefined) return null;
  if (key === "hooks") return cost;
  if (cost === 0) return null;
  if (key === "work" && LEGACY_COST[kind] === cost) return null;
  if (key === "tape" && cost === 90) return null;
  return cost;
}

function autoPrices(b: BlockInput, rules: EstimateRules, catalog: readonly CatalogItem[]): Record<LineKey, AutoPrice> {
  const live = autoPricesLive(b, rules, catalog);
  const out = { ...live };
  for (const k of LINE_KEYS) {
    const l = b.lines[k];
    if (l.snap && snapValid(l)) out[k] = { price: l.snap.price, cost: snapCost(k, b.kind, l.snap.cost), discount: l.snap.discount, found: true };
  }
  return out;
}

function autoPricesLive(b: BlockInput, rules: EstimateRules, catalog: readonly CatalogItem[]): Record<LineKey, AutoPrice> {
  const k = rules.kinds[b.kind];
  const fab = findItem(catalog, ["fabric"], b.lines.fabric.name);
  // a block without the curtain tape (roman: its «Lenta» row is the decorative tape or its sewing) never falls back to the 1:2 tape price
  const tape = k.tape || b.lines.tape.name.trim() ? findItem(catalog, ["tape"], b.lines.tape.name || rules.tapeName) : null;
  return {
    fabric: { price: fab?.price ?? 0, cost: fab?.cost ?? null, found: !!fab?.price, discount: typeof fab?.data?.discount === "number" ? (fab.data.discount as number) : 0 },
    work: { price: k.workPrice, cost: k.workCost, found: true, discount: 0 },
    tape: { price: tape?.price ?? (k.tape ? rules.tapePrice : 0), cost: tape?.cost ?? (k.tape ? rules.tapeCost : null), found: k.tape || !!tape?.price, discount: 0 },
    hooks: { price: rules.hookPrice, cost: rules.hookCost, found: true, discount: 0 },
  };
}

/** The window's sizes a formula reads: высота, ширина (окна), карниз (= ширина без карниза), окна. */
export function windowVars(p: Pick<PositionInput, "cornice" | "width" | "height" | "windows">): FxVars {
  const v: FxVars = { N: Math.max(1, Math.round(p.windows || 1)) };
  if (pos(p.height)) v.H = pos(p.height);
  if (pos(p.width)) v.W = pos(p.width);
  if (baseOf(p)) v.B = baseOf(p);
  return v;
}

/** A hand formula with words, evaluated with the row's sizes; null — not live or it does not read here (the stored number stays). */
export function liveValue(qf: string | null | undefined, vars: FxVars): number | null {
  if (!qf || !hasRefs(qf)) return null;
  try { const x = evalFormula(qf, vars); return x >= 0 ? r3(x) : null; } catch { return null; }
}
/** The row's own reference is not known in it («лента» in the tape row, «ткань» in the fabric row): no circles. */
export const SELF_REF: Partial<Record<LineKey, RefName>> = { fabric: "A", tape: "L" };
export const withoutSelf = (vars: FxVars, key: string): FxVars => { const r = SELF_REF[key as LineKey]; if (!r) return vars; const v = { ...vars }; delete v[r]; return v; };

export function calcBlock(b: BlockInput, p: PositionInput, rules: EstimateRules, catalog: readonly CatalogItem[], bi?: number): BlockResult {
  // owner 15.12: words of a hand formula are live — fabric first (the sewing and the tape grow from it), then tape, then the rest
  const i = bi ?? Math.max(0, p.blocks.indexOf(b));
  const curtain = b.kind !== "roman" && b.kind !== "other";
  const pn = p.blocks[i] === b ? panelsOf(p, i) : { panels: null, drops: null, roll: null };
  const vars: FxVars = { ...windowVars(p), k: p.blocks[i] === b ? foldOf(p, i, rules).value : (b.fold ?? rules.kinds[b.kind].fold) };
  const nPanels = pn.drops ?? pn.panels ?? (curtain ? (b.kind === "tulle" ? 1 : 2) : null);
  if (nPanels) vars.n = nPanels;
  const live: Partial<Record<LineKey, number>> = {};
  const fabLive = b.lines.fabric.qty !== null ? liveValue(b.lines.fabric.qf, withoutSelf(vars, "fabric")) : null;
  if (fabLive !== null) live.fabric = fabLive;
  const fabricQty = live.fabric ?? b.lines.fabric.qty;
  const q = autoQuantities(b, p, rules, fabricQty);
  vars.A = fabricQty ?? q.fabric;
  const tapeLive = b.lines.tape.qty !== null ? liveValue(b.lines.tape.qf, withoutSelf(vars, "tape")) : null;
  if (tapeLive !== null) live.tape = tapeLive;
  vars.L = live.tape ?? b.lines.tape.qty ?? q.tape;
  for (const key of ["work", "hooks"] as const) { const x = b.lines[key].qty !== null ? liveValue(b.lines[key].qf, vars) : null; if (x !== null) live[key] = x; }
  const pr = autoPrices(b, rules, catalog);
  const af = autoFormulas(b, p, rules, fabricQty);
  const lines: LineResult[] = LINE_KEYS.map((key) => {
    const l = b.lines[key];
    const qty = live[key] ?? l.qty ?? q[key];
    // a 0 written by the smart fill when it had no price (`needs: "price"`) means «unknown», not «0 €»: once the «Veids» is a
    // catalog item with a price, that price applies (owner 13.12: fabric picked later, metres known, sum stayed 0)
    const unknownZero = l.price === 0 && l.needs === "price" && pr[key].price > 0;
    const price = unknownZero ? pr[key].price : (l.price ?? pr[key].price);
    const discount = l.discount ?? pr[key].discount;
    const total = discounted(lineTotal(qty, price), discount);
    const costUnit = l.cost ?? pr[key].cost ?? null;
    return {
      key, name: l.name, qtyAuto: q[key], qty, qtyManual: l.qty !== null, priceAuto: pr[key].price, price, priceManual: l.price !== null && !unknownZero,
      discount, discountManual: l.discount !== null, total, costUnit, cost: costUnit === null ? 0 : lineTotal(qty, costUnit),
      f: formulaOf(qty, { qf: l.qty !== null ? l.qf : null, fx: l.fx, auto: af[key], vars: withoutSelf(vars, key) }),
    };
  });
  const total = lines.reduce((s, l) => s + l.total, 0);
  return { id: b.id, kind: b.kind, fold: q.fold, base: baseOf(p), lines, total, vat: vatInside(total, rules.vatRate), cost: lines.reduce((s, l) => s + l.cost, 0), vars };
}

/** A unit counted in whole pieces (gab., шт., kompl.): its automatic quantity is rounded up. */
export const isPieceUnit = (unit: string | null | undefined) => /^\s*(gab|шт|pcs|kompl|компл)/iu.test(unit ?? "");

export function extraAutoQty(e: Pick<ExtraInput, "auto"> & { unit?: string }, p: Pick<PositionInput, "cornice" | "width" | "height">): number | null {
  if (!e.auto) return null;
  const b = e.auto.base === "cornice" ? baseOf(p) : e.auto.base === "width" ? pos(p.width) : e.auto.base === "height" ? pos(p.height) : pos(p.width) * pos(p.height);
  if (!b) return 0;
  const q = r3(b * e.auto.k + e.auto.add);
  return isPieceUnit(e.unit) ? Math.ceil(q - 1e-9) : r2(q);
}

export function calcPosition(p: PositionInput, doc: Pick<EstimateDoc, "montageMode">, rules: EstimateRules, catalog: readonly CatalogItem[]): PositionResult {
  const blocks = p.blocks.map((b, bi) => calcBlock(b, p, rules, catalog, bi));
  // a row of «Карниз и монтаж»: the window, the fabric and tape of all its products, the first curtain's ratio and panels
  const cur = blocks.find((b) => b.kind !== "roman" && b.kind !== "other");
  const vars: FxVars = { ...windowVars(p), ...(cur?.vars.k !== undefined ? { k: cur.vars.k } : {}), ...(cur?.vars.n !== undefined ? { n: cur.vars.n } : {}) };
  if (blocks.length) { vars.A = r3(blocks.reduce((s, b) => s + b.lines[0].qty, 0)); vars.L = r3(blocks.reduce((s, b) => s + (b.lines.find((l) => l.key === "tape")?.qty ?? 0), 0)); }
  const extras: ExtraResult[] = p.extras.map((e) => {
    const qtyAuto = extraAutoQty(e, p);
    const qty = (e.qty !== null ? liveValue(e.qf, vars) : null) ?? e.qty ?? qtyAuto ?? 0;
    const auto: Fx | null = e.auto && qtyAuto !== null ? { t: isPieceUnit(e.unit) ? "⌈{B} × {k} + {c}⌉" : "{B} × {k} + {c}", v: { B: e.auto.base === "cornice" ? baseOf(p) : e.auto.base === "width" ? pos(p.width) : e.auto.base === "height" ? pos(p.height) : r3(pos(p.width) * pos(p.height)), k: e.auto.k, c: e.auto.add } } : null;
    const priceF = e.supplier?.fx && e.price ? formulaOf(e.price, { fx: e.supplier.fx, eur: true }) : null;
    return { id: e.id, qtyAuto, qty, total: discounted(lineTotal(qty, e.price), e.discount), cost: lineTotal(qty, e.cost ?? 0), f: formulaOf(qty, { qf: e.qty !== null ? e.qf : null, fx: e.fx, auto, vars }), priceF };
  });
  const blocksTotal = blocks.reduce((s, b) => s + b.total, 0);
  const extrasTotal = extras.reduce((s, e) => s + e.total, 0);
  // Montāžas maksa: curtains — rail metres × 16 € (sheet `=H45*16`), without rails the cornice; blinds — 30 € fixed (owner).
  const railM = p.extras.reduce((s, e, i) => s + (e.rail ? extras[i].qty : 0), 0);
  let montageAuto = 0;
  if (doc.montageMode === "with") {
    const F = formulasOf(rules);
    const rail = railM || baseOf(p);
    if (p.montage.kind === "curtain") montageAuto = eurToCents(slot(F, "block.montage.curtain", { rail, prm: rules.montage.perMeter / 100, pmb: rules.montage.base / 100 }, (Math.round(rail * rules.montage.perMeter) + (rail ? rules.montage.base : 0)) / 100).value);
    else if (p.montage.kind === "blinds") montageAuto = eurToCents(slot(F, "block.montage.blinds", { pb: rules.montage.blinds / 100 }, rules.montage.blinds / 100).value);
  }
  const montageManual = p.montage.price !== null && doc.montageMode === "with";
  const montageLive = p.montage.price !== null ? liveValue(p.montage.qf, vars) : null;
  const montage = doc.montageMode === "with" ? (montageLive !== null ? Math.round(montageLive * 100) : (p.montage.price ?? montageAuto)) : 0;
  let montageFxAuto: Fx | null = null;
  if (doc.montageMode === "with" && p.montage.kind === "curtain" && (railM || baseOf(p))) montageFxAuto = rules.montage.base ? { t: "{M} × {r} + {b}", v: { M: railM || baseOf(p), r: rules.montage.perMeter / 100, b: rules.montage.base / 100 }, k: { r: "price:montage:rail_m", b: "rules:montage.base" }, unit: "eur" } : { t: "{M} × {r}", v: { M: railM || baseOf(p), r: rules.montage.perMeter / 100 }, k: { r: "price:montage:rail_m" }, unit: "eur" };
  else if (doc.montageMode === "with" && p.montage.kind === "blinds") montageFxAuto = { t: "{b}", v: { b: rules.montage.blinds / 100 }, k: { b: "price:montage:blind" }, unit: "eur" };
  const montageF = montage ? formulaOf(montage, { qf: p.montage.price !== null ? p.montage.qf : null, fx: p.montage.fx, auto: p.montage.price === null ? montageFxAuto : null, eur: true, vars }) : null;
  const perWindow = blocksTotal + extrasTotal + montage;
  const windows = Math.max(1, Math.round(p.windows || 1));
  const total = perWindow * windows;
  const cost = (blocks.reduce((s, b) => s + b.cost, 0) + extras.reduce((s, e) => s + e.cost, 0)) * windows;
  return {
    id: p.id, windows, base: baseOf(p), blocks, extras, blocksTotal, extrasTotal, extrasVat: vatInside(extrasTotal, rules.vatRate),
    montageAuto, montage, montageManual, montageF, vars, perWindow, total, vat: vatInside(total, rules.vatRate), cost,
  };
}

/**
 * Write the current value of every hand formula with words into the document (`qty`, montage `price`): the stored number follows
 * the sizes, so the list, the learning and the assistant read the same as the calculator. Returns whether anything changed.
 */
export function settleLive(p: PositionInput, doc: Pick<EstimateDoc, "montageMode">, rules: EstimateRules, catalog: readonly CatalogItem[]): boolean {
  const r = calcPosition(p, doc, rules, catalog);
  let changed = false;
  p.blocks.forEach((b, bi) => {
    for (const l of r.blocks[bi].lines) {
      const z = b.lines[l.key];
      if (z.qty !== null && hasRefs(z.qf) && Math.abs(z.qty - l.qty) > 1e-9) { z.qty = l.qty; changed = true; }
    }
  });
  p.extras.forEach((e, ei) => { if (e.qty !== null && hasRefs(e.qf) && Math.abs(e.qty - r.extras[ei].qty) > 1e-9) { e.qty = r.extras[ei].qty; changed = true; } });
  if (doc.montageMode === "with" && p.montage.price !== null && hasRefs(p.montage.qf) && p.montage.price !== r.montage) { p.montage.price = r.montage; changed = true; }
  return changed;
}

export function deliveryPrice(doc: Pick<EstimateDoc, "delivery">, rules: EstimateRules): { price: Cents; manual: boolean } {
  if (doc.delivery.mode === "client") return { price: 0, manual: false };
  if (doc.delivery.price !== null) return { price: doc.delivery.price, manual: true };
  const z = rules.delivery.find((x) => x.key === doc.delivery.zone);
  return { price: z?.price ?? 0, manual: false };
}

export function calcEstimate(doc: EstimateDoc, rules: EstimateRules, catalog: readonly CatalogItem[] = []): EstimateResult {
  const warnings: Warning[] = [];
  const positions = doc.positions.map((p) => calcPosition(p, doc, rules, catalog));
  doc.positions.forEach((p, i) => {
    if (p.blocks.length && !baseOf(p)) warnings.push({ code: "no_size", positionId: p.id });
    positions[i].blocks.forEach((b) => {
      const f = b.lines[0];
      if (f.qty > 0 && f.price === 0) warnings.push({ code: "no_price", positionId: p.id, blockId: b.id, text: f.name });
    });
    if (doc.montageMode === "with" && p.montage.kind === "blinds" && positions[i].montage > 0 && positions[i].montage < rules.montage.blindsMin) warnings.push({ code: "blinds_min", positionId: p.id });
  });
  if (!doc.positions.length) warnings.push({ code: "no_positions" });
  const d = deliveryPrice(doc, rules);
  const dz = rules.delivery.find((x) => x.key === doc.delivery.zone);
  const deliveryF = d.price ? formulaOf(d.price, { qf: d.manual ? doc.delivery.qf : null, fx: doc.delivery.fx, auto: !d.manual && dz && dz.price !== null ? { t: "{p}", v: { p: dz.price / 100 }, k: { p: `price:delivery:${dz.key}` }, unit: "eur" } : null, eur: true }) : null;
  if (doc.delivery.mode === "company" && doc.delivery.price === null && rules.delivery.find((x) => x.key === doc.delivery.zone)?.price == null) warnings.push({ code: "delivery_manual" });
  const floors = Math.max(1, doc.floors || 1);
  const positionsTotal = positions.reduce((s, p) => s + p.total, 0) * floors;
  const fees = doc.fees.reduce((s, f) => s + (f.price || 0), 0);
  const total = positionsTotal + d.price + fees;
  const discount = doc.discount > 0 ? percentOf(total, doc.discount) : 0;
  const totalWithDiscount = total - discount;
  const vat = vatInside(totalWithDiscount, rules.vatRate);
  let paid = 0;
  const payments = doc.payments.map((r) => { paid += r.amount ?? 0; return { amount: r.amount ?? 0, balance: totalWithDiscount - paid }; });

  // Pašizmaksas aprēķins: fabric per block, work, tape, hooks (0.02), rails («Sliedes»), other. Quantities × windows.
  const rows: CostRow[] = [];
  doc.positions.forEach((p, i) => {
    const pr = positions[i];
    pr.blocks.forEach((b) => {
      for (const l of b.lines) {
        if (!l.qty) continue;
        rows.push({ key: l.key, name: l.key === "fabric" ? l.name : "", qty: r3(l.qty * pr.windows), unit: l.costUnit, total: l.costUnit === null ? 0 : lineTotal(l.qty * pr.windows, l.costUnit) });
      }
    });
    p.extras.forEach((e, j) => {
      if (!pr.extras[j].qty) return;
      const q = pr.extras[j].qty * pr.windows;
      rows.push({ key: e.rail ? "rail" : "other", name: [e.name, e.variant].filter(Boolean).join(" "), qty: r3(q), unit: e.cost ?? null, total: e.cost == null ? 0 : lineTotal(q, e.cost) });
    });
  });
  if (doc.costOther) rows.push({ key: "other", name: "", qty: 1, unit: doc.costOther, total: doc.costOther });
  const costTotal = rows.reduce((s, r) => s + r.total, 0);
  const COST_NAME: Record<CostRow["key"], string> = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra", rail: "Sliedes", other: "Citi" };
  const missing = [...new Set(rows.filter((r) => r.unit === null).map((r) => (r.name ? `${COST_NAME[r.key]} ${r.name}` : COST_NAME[r.key])))];
  // Purchase prices are ex-VAT (Tkalns «prices WITHOUT 21% VAT»): margin is counted from the net revenue without delivery.
  const revenueNet = totalWithDiscount - d.price - fees - vatInside(totalWithDiscount - d.price - fees, rules.vatRate);
  const margin = revenueNet - costTotal;
  const types = [...new Set(doc.positions.map((p) => p.productType.trim()).filter(Boolean))];
  return {
    positions, windows: positions.reduce((s, p) => s + p.windows, 0) * floors, montage: positions.reduce((s, p) => s + p.montage * p.windows, 0) * floors,
    positionsTotal, fees, delivery: d.price, deliveryManual: d.manual, deliveryF, total, discount, totalWithDiscount, vat, net: totalWithDiscount - vat,
    payments, paid, balance: totalWithDiscount - paid,
    cost: { rows, total: costTotal, margin, marginPercent: revenueNet > 0 ? Math.round((margin / revenueNet) * 1000) / 10 : null, revenueNet, missing, complete: missing.length === 0 },
    productType: doc.productType.trim() || types.join(", "),
    warnings,
  };
}
