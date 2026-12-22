/**
 * Smart estimate: what a person says per window («кухня, окно 2.40 × 2.60, тюль Yildiz 1:2, плотные Blek 24 на ленте 1:1.5, двойной
 * карниз KS белый, монтаж, доставка Юрмала») → the lines Gleb writes in Tame.xlsx, with the same numbers and a short «why» per line.
 * Pure (no DB, no AI): `suggestLines(input, catalog)`. The model, every rule and its evidence: office/smety/F-model.md.
 * Replay against the 299 real sheets: scripts/estimates-replay.ts.
 */
import { lineTotal, percentOf } from "../../money";
import { newBlock, newExtra, newPosition } from "../blank";
import type { BlockInput, BlockKind, CatalogItem, ExtraInput, LineInput, PositionInput } from "../types";
import { priceBook, type HostRules, type PriceBook } from "./catalog";
import { compileRules, DEFAULT_SMART_RULES, smartRulesOf, type Compiled, type CompiledFamily, type CompiledProfile, type SmartFamily } from "./rules";
import { why } from "./why";
import { colourOf } from "../said";
import { renderFx, subStep, type EvalVars, type Fx } from "../formula";
import { eurToCents, formulasOf, slot, type FormulaSet } from "../formulas/registry";
import { fxOfFormula, wordsFormula } from "../formulas/display";
import type {
  Assumption, BlindItem, CorniceItem, CostRow, CurtainItem, CurtainRole, LineKind, Opening, RomanItem, RomanTape, SmartInput, SmartLine, SmartPosition,
  SmartPositionResult, SmartResult,
} from "./types";

export * from "./types";
export { DEFAULT_SMART_RULES, SmartRules, SmartFamily, SmartProfile, smartRulesOf } from "./rules";
export { SMART_CATALOG_SEED, priceBook, type HostRules, type PriceBook } from "./catalog";

const DEFAULT_COMPILED = compileRules(DEFAULT_SMART_RULES);

// ------------------------------------------------------------------ numbers

/** Quantity without float noise (the sheet keeps 18.98, 50.7, 3.325 as typed). */
export const rq = (x: number) => Math.round(x * 1e6) / 1e6;
/** Round UP to a step (0.1 m: fabric is sold in 10 cm). Tolerates float noise: 6.9999999 → 7.0. */
export const ceilStep = (x: number, step: number) => rq(Math.ceil(rq(x / step) - 1e-9) * step);
/**
 * Line sum in cents: qty × price × (1 − discount) — the sheet's `=H*I*(1-J)`, computed exactly as the editor's calculator does
 * (calc.ts: lineTotal with qty to 0.001, then − percentOf), so a suggestion and the saved estimate / PDF never differ by a cent.
 */
export const lineSum = (qty: number, price: number, discountPct = 0) => { const t = lineTotal(qty, price); return discountPct > 0 ? t - percentOf(t, discountPct) : t; };
/** Tax inside a VAT-inclusive amount (× 21/121). */
export const vatInside = (gross: number, rate = 21) => Math.round((gross * rate) / (100 + rate));
/** «3.38», «7», «0.06» — short number for «why». */
export const fmt = (x: number) => String(rq(Math.round(x * 1000) / 1000));
const eur = (cents: number) => fmt(cents / 100);
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------ lookups

export function familyOf(fabric: string, R: Compiled = DEFAULT_COMPILED): CompiledFamily | null {
  const f = fold(fabric);
  return R.fam.find((x) => x.re.test(f)) ?? null;
}
export function profileOf(text: string, R: Compiled = DEFAULT_COMPILED): CompiledProfile {
  // Cyrillic profile names and colours (owner 15.12, №435): цкс → cks, дс → ds, кс → ks; серый → pelēks (the stored synonyms may be older)
  let f = fold(text).replace(/(?<!\p{L})цкс(?!\p{L})/gu, "cks").replace(/(?<!\p{L})дс(?!\p{L})/gu, "ds").replace(/(?<!\p{L})сер(?:ыи|ая|ое|ого|ую|ые|ом)(?!\p{L})/gu, "peleks");
  for (const [from, to] of Object.entries(R.synonyms)) f = f.split(fold(from)).join(to);
  return R.prof.find((p) => p.re.test(f)) ?? R.prof.find((p) => p.key === "ks_white") ?? R.prof[0];
}

type Found = { item: CatalogItem; price: number | null; discountPct: number | null };
/** Catalog item by name or alias: exact, else the longest name the text starts with («Blek 24 col 12» → «Blek 24»). */
/**
 * Trade names a person says for a catalog family, resolved at match time (so an already seeded catalog without the alias still
 * finds the item and its price): «Magic Velvet 2213» → «MV 2213».
 */
const FABRIC_SYNONYMS: [RegExp, string][] = [[/^magic\s*vel\p{L}*/u, "mv"]];
/** Russian names of the tapes the sheet writes in Latin (for the questions). */
const TAPE_RU: Record<string, string> = { wave: "волна" };

export function lookup(catalog: readonly CatalogItem[], kinds: readonly CatalogItem["kind"][], name: string): Found | null {
  let n = fold(name);
  if (kinds.includes("fabric")) for (const [re, to] of FABRIC_SYNONYMS) n = n.replace(re, to);
  if (!n) return null;
  let best: CatalogItem | null = null;
  let bestLen = 0;
  for (const c of catalog) {
    if (!kinds.includes(c.kind)) continue;
    const aliases = Array.isArray(c.data?.aliases) ? (c.data.aliases as unknown[]).filter((a): a is string => typeof a === "string") : [];
    for (const key of [c.name, c.code.replace(/^[a-z_]+:/, ""), ...aliases]) {
      const k = fold(key);
      if (k.length < 2) continue;
      if (k === n) { best = c; bestLen = Infinity; break; }
      // «Blek 24 col 12» → «Blek 24», «MV2213» / «MV 2283» → «MV»: the name continues with a non-letter
      if (n.startsWith(k) && (n.length === k.length || !/\p{L}/u.test(n[k.length])) && k.length > bestLen) { best = c; bestLen = k.length; }
    }
    if (bestLen === Infinity) break;
  }
  if (!best) return null;
  const d = typeof best.data?.discount === "number" ? (best.data.discount as number) : null;
  return { item: best, price: best.price, discountPct: d };
}

export type DeliveryZone = "riga" | "near" | "manual" | "none";
/** Delivery zone of a place («Юрмала» → near, «Rīga» → riga, «Sigulda» → manual). Near wins over Rīga («Pierīga»). */
export function zoneOf(place: string, R: Compiled = DEFAULT_COMPILED): DeliveryZone | null {
  const hit = placeInText(place, R);
  if (hit) return hit.zone;
  return fold(place) ? "manual" : null;
}

/**
 * A delivery place named anywhere in a free text («доставка в юрмалу», «uz Jūrmalu», «Mārupē», «в Риге»): case, diacritics and
 * declension do not matter (stems of places.json are matched at the start of a word). Near (30 €) wins over Rīga («Pierīga»),
 * «сам заберёт / pats» wins over both. null = no known place in the text.
 */
export function placeInText(text: string, R: Compiled = DEFAULT_COMPILED): { zone: Exclude<DeliveryZone, "manual">; stem: string } | null {
  const words = ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const find = (list: string[]) => list.map((x) => fold(x)).filter(Boolean).find((stem) => words.includes(` ${stem}`));
  const none = find(R.places.none);
  if (none) return { zone: "none", stem: none };
  const near = find(R.places.near);
  if (near) return { zone: "near", stem: near };
  const riga = find(R.places.riga);
  if (riga) return { zone: "riga", stem: riga };
  return null;
}

/** Roman mechanism sell price (cents): ceil(Tkalns 4 mm cell (+ chain) × markup); null outside the matrix. */
export function romanMechanism(width: number, height: number, chain: RomanItem["chain"] = null, P: PriceBook = priceBook([]), R: Compiled = DEFAULT_COMPILED): { price: number; cell: number; col: number; band: number } | null {
  const { widths, heights, cells } = P.roman;
  const ci = widths.findIndex((w) => width * 100 - 1.0 <= w + 1e-6);
  const ri = heights.findIndex((h) => height * 100 - 0.5 <= h + 1e-6);
  if (ci < 0 || ri < 0) return null;
  const cell = cells[ri][ci] + (chain ? R.roman.chainEx[chain] : 0);
  return { price: Math.ceil(rq(cell * P.tkalnsMarkup) - 1e-9) * 100, cell, col: widths[ci], band: heights[ri] };
}

/** €/m² hint for a blind without a price (cents, whole euros), with the minimum seen. */
export function blindHint(type: BlindItem["blind"], width: number, height: number, R: Compiled = DEFAULT_COMPILED): { price: number; perM2: number; area: number; min: number } {
  const b = R.blinds[type] ?? R.blinds.other;
  const area = rq(width * height);
  const perM2 = (b.perM2.find(([lim]) => lim === null || area <= lim) ?? b.perM2[b.perM2.length - 1])[1];
  return { price: Math.max(b.min, Math.round(area * perM2)) * 100, perM2, area, min: b.min };
}

// ------------------------------------------------------------------ the model

type Ctx = { catalog: readonly CatalogItem[]; R: Compiled; P: PriceBook; assumptions: Assumption[]; pi: number; cost: CostRow[]; F: FormulaSet | undefined };
/** A changed calculation method (registry slot, version ≥ 2) used for a line: its fx and the «why» note. */
type Custom = { key: string; text: string; version: number; vars: EvalVars; eur?: boolean };
/** A slot of «Правила расчёта» (formulas/registry.ts): the formula's value, the code's value as the fallback. */
function sv(ctx: Ctx, key: string, vars: EvalVars, code: number, seen?: Custom[]): number {
  const r = slot(ctx.F, key, vars, code);
  if (r.custom && seen) seen.push({ key, text: r.custom.text, version: r.custom.version, vars });
  return r.value;
}
/** The line computed by changed methods: the formula of its own slot as its fx, every changed slot named in «why». */
function markCustom(l: SmartLine, own: Custom[], other: Custom[] = []): void {
  const all = [...own, ...other];
  if (!all.length) return;
  const mine = own[own.length - 1];
  if (mine) l.fx = fxOfFormula(mine.text, mine.vars, mine.eur);
  l.why += all.map((c) => why(c.version ? "rule.custom" : "rule.customThis", { v: c.version, f: wordsFormula(c.text) })).join("");
}
type Base = Omit<SmartFamily, "key" | "pattern" | "role">;
/** A price from the catalog by code; unknown → 0 with «needs price». */
const priced = (ctx: Ctx, code: string): { price: number; needs: boolean } => { const p = ctx.P.price(code); return { price: p ?? 0, needs: p === null }; };

const line = (kind: LineKind, name: string, veids: string, qty: number, unit: string, price: number, discountPct: number, w: string, item: number, needs?: SmartLine["needs"]): SmartLine => {
  const q = rq(qty);
  return { kind, name, veids, qty: q, unit, price, discountPct, sum: lineSum(q, price, discountPct), why: w, item, ...(needs ? { needs } : {}) };
};

const coveredOf = (pos: SmartPosition, idx?: number[]): Opening[] => {
  const all = pos.openings ?? [];
  const list = idx?.length ? idx.map((i) => all[i]).filter(Boolean) : all;
  return list.filter((o) => o && o.width > 0);
};

function fabricPrice(ctx: Ctx, name: string, over?: number, overDisc?: number): { price: number; discountPct: number; needs: boolean } {
  const found = lookup(ctx.catalog, ["fabric"], name);
  const price = over ?? found?.price ?? null;
  const discountPct = overDisc ?? found?.discountPct ?? 0;
  return { price: price ?? 0, discountPct, needs: price === null };
}
/** A supplier fabric whose price list gives no cut: the roll price is taken (owner 18.12), and the assistant says so. */
function cutMissingNote(ctx: Ctx, name: string, over?: number): string | null {
  if (over !== undefined) return null;
  const d = lookup(ctx.catalog, ["fabric"], name)?.item.data;
  return d && typeof d.supplier === "string" && d.cutBuyCents == null && typeof d.rollBuyCents === "number" ? name : null;
}
function liningLine(ctx: Ctx, lining: string | boolean, A: number, ii: number): SmartLine {
  const name = typeof lining === "string" ? lining : "BO";
  const lf = lookup(ctx.catalog, ["fabric"], name);
  const p = lf?.price != null ? { price: lf.price, needs: false } : priced(ctx, "lining:default");
  return line("lining", "Odere", name, A, "m", p.price, 0, why("lining", { q: fmt(A) }) + (p.needs ? why("needs.price") : ""), ii, p.needs ? "price" : undefined);
}

/** Why the sewing has this many horizontal seams: said in the text, the double hem (tape 2 + hem 3), or the role / family default. */
function passWhyOf(it: CurtainItem, passes: number, hem: number, hemPasses: number, R: Compiled): string {
  const hemWhy = hem ? why("work.passesHem", { p: hemPasses, t: R.tapePasses, x: R.doubleHemPasses, hem: fmt(hem) }) : "";
  if (it.passes !== undefined) return hem && it.passes === hemPasses ? hemWhy + why("work.passesSaidToo") : why("work.passesSaid", { p: passes }) + (hem ? why("work.passesHemOther", { p: hemPasses }) : "");
  if (hem) return hemWhy;
  return why(`work.passes${passes === 2 ? 2 : passes === 3 ? 3 : "N"}`, { p: passes });
}

/** Curtain / tulle / blackout / velvet: Audums, (Odere), Darbs, Lenta, Furnitūra. */
function curtainLines(it: CurtainItem, ii: number, pos: SmartPosition, ctx: Ctx): SmartLine[] {
  if (it.bottom) return comboLines(it, it.bottom, ii, pos, ctx);
  const ops = coveredOf(pos, it.openings);
  if (!ops.length) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noSize", { fabric: it.fabric }) }); return []; }
  const R = ctx.R;
  const fam = familyOf(it.fabric, R);
  const cat = catalogRole(ctx, it.fabric);
  const role: CurtainRole = it.role ?? cat?.role ?? fam?.role ?? "curtain";
  const base: Base = fam ?? R.roleDefaults[role];
  const W = rq(ops.reduce((s, o) => s + o.width, 0));
  const nw = ops.length;
  const H = ops[0].height;
  const Hmax = Math.max(...ops.map((o) => o.height));
  const k = it.ratio ?? fam?.ratio ?? R.roleRatio[role];
  // a fabric without a name (№435): its defaults are told in the one question «Название ткани?», not asked one by one
  const unnamed = !it.fabric.trim();
  if (it.ratio === undefined && role !== "tulle" && !fam?.ratio && !unnamed) ctx.assumptions.push({ key: "ratio", position: ctx.pi, item: ii, text: why("ask.ratio", { fabric: it.fabric, k: fmt(k) }), options: [{ value: "1.5", label: "1:1.5" }, { value: "2", label: "1:2" }] });
  const panels = it.panels ?? R.rolePanels[role];
  if (it.panels === undefined && !unnamed) ctx.assumptions.push({ key: "panels", position: ctx.pi, item: ii, text: why(panels === 1 ? "ask.panels1" : "ask.panels2", { fabric: it.fabric }), options: [{ value: "1", label: why("opt.panel1") }, { value: "2", label: why("opt.panel2") }] });
  // owner 15.12 (смета №432): what the text states wins — horizontal seams, a double hem at the bottom, the fabric width
  const hem = it.hem && it.hem > 0 ? it.hem : 0;
  const hemPasses = R.tapePasses + R.doubleHemPasses;
  // «Правила расчёта»: the kind of fabric, and every changed method used for a line (fabric / tape / work / hooks)
  const kindV = { tulle: role === "tulle" ? 1 : 0, velvet: role === "velvet" ? 1 : 0, blackout: role === "blackout" ? 1 : 0 };
  const cF: Custom[] = [], cL: Custom[] = [], cW: Custom[] = [], cH: Custom[] = [], cP: Custom[] = [], cD: Custom[] = [];
  const passes = it.passes ?? sv(ctx, "curtain.passes", { hem, tp: R.tapePasses, hp: R.doubleHemPasses, p0: base.passes ?? R.rolePasses[role], ...kindV }, hem ? hemPasses : base.passes ?? R.rolePasses[role], cP);
  // drop allowance: the rules' (top + a plain hem), or with a stated double hem at least top + 2 × hem
  const d0 = base.dropAllowance ?? R.dropAllowance;
  const dHem = hem ? rq(R.topAllowance + 2 * hem) : 0;
  const dropA = sv(ctx, "curtain.dropAllowance", { d: d0, top: R.topAllowance, hem, ...kindV }, Math.max(d0, dHem), cD);
  const rollSaid = it.rollWidth && it.rollWidth > 0 ? it.rollWidth : cat?.roll ?? undefined;
  // a said fabric width is the drop width and the turning test: the roll's height must hold the curtain with its allowance
  // a roll width that came only from the catalog (not from the text) must not make the turning test stricter than the learned family
  // limit (смета №443 → №444: Elara roll 2.9, height 2.8 — the sheet cuts across; roll − 0.2 = 2.7 cut it by drops, 12 m instead of 8.5):
  // the curtain needs only the top allowance of the roll, so the limit is the larger of the two
  const rollFromText = !!(it.rollWidth && it.rollWidth > 0);
  const maxH = rollSaid === undefined ? base.maxH
    : rollFromText || base.maxH === undefined ? rq(rollSaid - dropA)
    : Math.max(base.maxH, rq(rollSaid - R.topAllowance));
  const cut: "width" | "height" = it.cut ?? (maxH === undefined || Hmax > maxH + 1e-9 ? "height" : "width");
  if (!it.cut && !unnamed && base.ambiguous && Hmax >= base.ambiguous[0] && Hmax <= base.ambiguous[1]) {
    ctx.assumptions.push({ key: "cut", position: ctx.pi, item: ii, text: why("ask.cut", { fabric: it.fabric, h: fmt(Hmax), cut: why(cut === "width" ? "opt.cutWidth" : "opt.cutHeight") }), options: [{ value: "width", label: why("opt.cutWidth") }, { value: "height", label: why("opt.cutHeight") }] });
  }
  const sumW = nw > 1 ? ops.map((o) => fmt(o.width)).join("+") : fmt(W);
  let A: number, L: number, edges: number, aWhy: string, lWhy: string;
  // formula keys: where each coefficient lives (for «по умолчанию для новых смет»)
  const famKey = fam ? `smart:families.${fam.key}` : null;
  const kKey: Record<string, string> = it.ratio !== undefined ? {} : fam?.ratio ? { k: `${famKey}.ratio` } : { k: `smart:roleRatio.${role}` };
  const pKey = base.passes !== undefined && famKey ? `${famKey}.passes` : `smart:rolePasses.${role}`;
  let aFx: Fx | undefined, lFx: Fx | undefined;
  if (cut === "width") {
    const a = base.allowance ?? ((fam?.role ?? role) === "tulle" ? R.allowance.light : R.allowance.dense);
    const raw = rq(W * k + a * nw);
    A = sv(ctx, "curtain.fabric.width", { W, k, a, N: nw, n: panels, H, ...kindV }, ceilStep(raw, 0.1), cF);
    L = sv(ctx, "curtain.tape.width", { A, e: R.tapeExtraPerPiece, N: nw, n: panels }, rq(A + R.tapeExtraPerPiece * nw), cL);
    edges = sv(ctx, "curtain.edges", { hcut: 0, n: panels, N: nw, drops: 0 }, 2 * panels * nw, cW);
    const aKey = base.allowance !== undefined && famKey ? `${famKey}.allowance` : `smart:allowance.${(fam?.role ?? role) === "tulle" ? "light" : "dense"}`;
    const a1 = base.allowance ?? ((fam?.role ?? role) === "tulle" ? R.allowance.light : R.allowance.dense);
    aFx = { t: nw > 1 ? "⌈{W} × {k} + {a} × {n}⌉₀.₁" : "⌈{W} × {k} + {a}⌉₀.₁", v: { W, k, a: a1, ...(nw > 1 ? { n: nw } : {}) }, k: { ...kKey, a: aKey } };
    lFx = { t: nw > 1 ? "{A} + {e} × {n}" : "{A} + {e}", v: { A, e: R.tapeExtraPerPiece, ...(nw > 1 ? { n: nw } : {}) }, k: { e: "smart:tapeExtraPerPiece" } };
    aWhy = why("fabric.width", { w: nw > 1 ? `(${sumW})` : sumW, k: fmt(k), a: fmt(a * nw), raw: fmt(raw), q: fmt(A), max: maxH ? fmt(maxH) : "", h: fmt(Hmax) });
    lWhy = why("tape.width", { a: fmt(A), add: fmt(R.tapeExtraPerPiece * nw), q: fmt(L) });
  } else {
    const rw = rollSaid ?? base.dropWidth;
    // drops: gathered width ÷ drop width, up; a drop may gather a bit less (tolerance 0.2 drop: Deko 98/102, MV 35/57, Draper 23/28)
    const d = dropA;
    // typed metres → the drops they hold (so tape and sewing follow what the person wrote)
    const fromQty = it.fabricQty !== undefined && H > 0 ? Math.max(1, Math.round(it.fabricQty / (H + d))) : undefined;
    // a PAIR on a narrow roll (MV 1.40): every panel gets whole drops — ⌈(W × k ÷ 2) ÷ roll − tolerance⌉ each, n = 2 × that (owner's sheet
    // Tāme (427): 3.79 × 1.7 → 3 per panel = 6, 2.98 × 1.7 → 2 per panel = 4, 10 drops); a wide roll keeps the plain count
    const narrowPair = panels === 2 && rw <= 1.6 + 1e-9;
    const cN: Custom[] = [];
    const n = it.drops ?? fromQty ?? sv(ctx, "curtain.drops", { W, k, rw, tol: R.dropTolerance, n: panels, H, ...kindV },
      narrowPair ? 2 * Math.max(1, Math.ceil(rq((W * k) / 2 / rw) - R.dropTolerance - 1e-9)) : Math.max(panels, Math.ceil(rq((W * k) / rw) - R.dropTolerance - 1e-9)), cN);
    const rawA = rq((H + d) * n);
    A = sv(ctx, "curtain.fabric.height", { H, d, drops: n, ceilA: base.ceilDrops ? 1 : 0, rw, ...kindV }, base.ceilDrops ? ceilStep(rawA, 0.1) : rawA, cF);
    L = sv(ctx, "curtain.tape.height", { drops: n, rw, A }, rq(n * rw), cL);
    edges = sv(ctx, "curtain.edges", { hcut: 1, n: panels, N: nw, drops: n }, panels === 2 ? 4 * Math.ceil(n / 2) : 2 * n, cW);
    cD.push(...cN);
    aWhy = why("fabric.height", { h: fmt(H), d: fmt(d), n, w: sumW, k: fmt(k), rw: fmt(rw), q: fmt(A), why: it.cut === "height" ? why("fabric.saidHeight") : maxH === undefined ? why("fabric.narrow", { rw: fmt(rw) }) : why("fabric.tall", { max: fmt(maxH) }) }) + (rawA !== A ? why("fabric.ceil", { raw: fmt(rawA) }) : "")
      + (rollSaid !== undefined ? why("fabric.rollSaid", { rw: fmt(rw) }) : "") + (dHem && dHem >= d0 ? why("fabric.hemAllowance", { d: fmt(d), top: fmt(R.topAllowance), hem: fmt(hem) }) : "");
    lWhy = why("tape.height", { n, rw: fmt(rw), q: fmt(L) });
    const dKey = base.dropAllowance !== undefined && famKey ? `${famKey}.dropAllowance` : "smart:dropAllowance";
    // with a stated double hem the allowance is written as its parts: «(3.27 + 0.1 + 2 × 0.1) × 2»
    aFx = dHem && dHem >= d0
      ? { t: base.ceilDrops ? "⌈({H} + {t} + 2 × {x}) × {n}⌉₀.₁" : "({H} + {t} + 2 × {x}) × {n}", v: { H, t: R.topAllowance, x: hem, n }, k: { t: "smart:topAllowance" } }
      : { t: base.ceilDrops ? "⌈({H} + {d}) × {n}⌉₀.₁" : "({H} + {d}) × {n}", v: { H, d, n }, k: { d: dKey } };
    lFx = { t: "{n} × {rw}", v: { n, rw }, k: rollSaid !== undefined ? {} : { rw: famKey ? `${famKey}.dropWidth` : `smart:roleDefaults.${role}.dropWidth` } };
  }
  if (it.fabricQty !== undefined) { aWhy = why("src.manualQty", { auto: fmt(A) }); A = it.fabricQty; aFx = undefined; cF.length = 0; if (cut === "width") { cL.length = 0; L = sv(ctx, "curtain.tape.width", { A, e: R.tapeExtraPerPiece, N: nw, n: panels }, rq(A + R.tapeExtraPerPiece * nw), cL); if (lFx) lFx = { ...lFx, v: { ...lFx.v, A } }; } }
  // owner 16.12: a patterned fabric has a repeat — + 0.50 m ONCE to this fabric line (the tape, sewing and lining keep the plain metres);
  // metres typed by hand win (nothing is added on top)
  const cR: Custom[] = [];
  const rep = it.fabricQty !== undefined ? 0 : repeatOf(ctx, it, fam, cR);
  const lined = !!it.lining;
  const runM = it.workFrom === "fabric" ? A : L;
  const work0 = rq(H * edges + runM * passes);
  const work = sv(ctx, "curtain.work", { H, edges, A, L, p: passes, lined: lined ? 1 : 0, byA: it.workFrom === "fabric" ? 1 : 0, ...kindV }, lined ? rq(work0 * 2) : work0, cW);
  const wWhy = why(it.workFrom === "fabric" ? "work.fabric" : "work", { h: fmt(H), e: edges, l: fmt(runM), p: passes, q: fmt(work0), edgesWhy: cut === "height" ? why("work.drops", { e: edges }) : why(panels === 2 ? "work.pair" : "work.one", { nw, e: edges }), passWhy: passWhyOf(it, passes, hem, hemPasses, R) }) + (lined ? why("work.lined", { q: fmt(work) }) : "");
  // hooks are pieces (owner 15.12: «как ты поставишь 0.7 крючка?»): whole hooks per curtain panel, up — a pair of 3.38 m on 15/m is
  // 2 × ⌈1.69 × 15⌉ = 2 × 26 = 52, not 50.7; several windows of one width count their panels together
  const hookPanels = panels * nw;
  const sameW = ops.every((o) => Math.abs(o.width - ops[0].width) < 1e-9);
  // per window (the registry slot «curtain.hooks»): the same sum as ⌈W ÷ N × 15⌉ × N for windows of one width
  const hooks = ops.reduce((s, o) => s + sv(ctx, "curtain.hooks", { W: o.width, n: panels, hpm: R.hooksPerM }, panels * Math.ceil(rq((o.width / panels) * R.hooksPerM) - 1e-9), cH), 0);
  const wFx: Fx = { t: lined ? "({H} × {e} + {L} × {p}) × 2" : "{H} × {e} + {L} × {p}", v: { H, e: edges, L: runM, p: passes }, k: it.passes !== undefined || hem ? {} : { p: pKey } };
  const hFx: Fx = sameW
    ? (hookPanels > 1 ? { t: "⌈{W} ÷ {N} × {h}⌉ × {N}", v: { W, N: hookPanels, h: R.hooksPerM }, k: { h: "smart:hooksPerM" } } : { t: "⌈{W} × {h}⌉", v: { W, h: R.hooksPerM }, k: { h: "smart:hooksPerM" } })
    : { t: ops.map((_, i) => (panels > 1 ? `⌈{W${i + 1}} ÷ {N} × {h}⌉ × {N}` : `⌈{W${i + 1}} × {h}⌉`)).join(" + "), v: { ...Object.fromEntries(ops.map((o, i) => [`W${i + 1}`, o.width])), ...(panels > 1 ? { N: panels } : {}), h: R.hooksPerM }, k: { h: "smart:hooksPerM" } };
  const fp = fabricPrice(ctx, it.fabric, it.price, it.discountPct);
  const cutMissing = cutMissingNote(ctx, it.fabric, it.price);
  if (cutMissing) ctx.assumptions.push({ key: "cut_missing", position: ctx.pi, item: ii, text: why("ask.cutMissing", { fabric: cutMissing }) });
  const tapeLabel = it.tape ?? (base.tapeLabel ? (base.tapeLabel.startsWith("1:") ? base.tapeLabel.replace(/^1:[\d.]+/, `1:${fmt(k)}`) : base.tapeLabel) : `1:${fmt(k)}`);
  const tapeFound = lookup(ctx.catalog, ["tape"], tapeLabel);
  const tapeP = it.tapePrice !== undefined ? { price: it.tapePrice, needs: false } : tapeFound?.price != null ? { price: tapeFound.price, needs: false } : priced(ctx, "tape:default");
  // a tape named in the text that the catalog does not have (owner 15.12, №435 «лента волна»): the default tape's price, asked
  if (it.tape && it.tapePrice === undefined && !tapeFound) ctx.assumptions.push({ key: "tape_price", position: ctx.pi, item: ii, text: why("ask.tapeLabelPrice", { t: TAPE_RU[it.tape.toLowerCase()] ? `${TAPE_RU[it.tape.toLowerCase()]} (${it.tape})` : it.tape, p: eur(tapeP.price) }) });
  // a curtain priced in the text without a fabric name (№435): every line counted, the name is the one question
  if (unnamed) {
    const taken = [it.ratio === undefined ? `1:${fmt(k)}` : "", it.panels === undefined ? why(panels === 1 ? "opt.panel1" : "opt.panel2").toLowerCase() : "", it.cut ? "" : why(cut === "width" ? "opt.cutWidth" : "opt.cutHeight")].filter(Boolean).join(", ");
    ctx.assumptions.push({ key: "fabric_name", position: ctx.pi, item: ii, text: why(fp.needs ? "ask.fabricNameNoPrice" : "ask.fabricName", { p: eur(fp.price) }) + (taken ? why("ask.fabricNameTaken", { t: taken }) : "") });
  }
  // the rate follows the fabric when it is known (Gerster sewn as a dense curtain is still paid as tulle: 783 vs 759 of 920 lines)
  const wRole = fam?.role ?? role;
  const workKey = base.workKey ?? (wRole === "tulle" ? "tulle" : wRole === "velvet" ? "velvet" : "dense");
  const workP = it.workPrice !== undefined ? { price: it.workPrice, needs: false } : priced(ctx, `work:${workKey}`);
  const hookP = priced(ctx, "hook");
  if (rep && aFx) aFx = { ...aFx, t: `${aFx.t} + {r}`, v: { ...aFx.v, r: rep } };
  const out: SmartLine[] = [
    line("fabric", "Audums", it.fabric, rq(A + rep), "m", fp.price, fp.discountPct, aWhy + repeatWhy(rep, A) + (fp.discountPct ? why("disc.steady", { d: fmt(fp.discountPct) }) : "") + (fp.needs ? why("needs.price") : ""), ii, fp.needs ? "price" : undefined),
  ];
  if (lined) out.push(liningLine(ctx, it.lining!, A, ii));
  const np = (p: { needs: boolean }) => (p.needs ? why("needs.price") : "");
  const nd = (p: { needs: boolean }) => (p.needs ? ("price" as const) : undefined);
  out.push(
    line("work", "Darbs", lined ? "šūšana ar oderi" : "", work, "m", workP.price, 0, wWhy + np(workP), ii, nd(workP)),
    line("tape", "Lenta", tapeLabel, L, "m", tapeP.price, 0, lWhy + np(tapeP), ii, nd(tapeP)),
    line("hooks", "Furnitūra", "", hooks, "gab.", hookP.price, 0, why("hooks", { w: nw > 1 ? `(${sumW})` : sumW, q: fmt(hooks), per: fmt(R.hooksPerM) }) + np(hookP), ii, nd(hookP)),
  );
  for (const l of out) {
    if (l.kind === "fabric" && aFx) l.fx = aFx;
    else if (l.kind === "tape" && lFx) l.fx = lFx;
    else if (l.kind === "work") l.fx = wFx;
    else if (l.kind === "hooks") l.fx = hFx;
    if (l.kind === "fabric") markCustom(l, cF, [...cD, ...cR]);
    else if (l.kind === "tape") markCustom(l, cL);
    else if (l.kind === "work") markCustom(l, cW, cP);
    else if (l.kind === "hooks") markCustom(l, cH.slice(-1));
  }
  const hookCost = ctx.P.cost("hook");
  ctx.cost.push({ name: "Furnitūra", qty: hooks, unitCost: hookCost, sum: hookCost === null ? null : lineSum(hooks, hookCost), why: why("cost.hooks") });
  ctx.cost.push({ name: `Audums ${it.fabric}`, qty: rq(A + rep), unitCost: null, sum: null, why: why("cost.unknown") });
  return out;
}

/** The repeat of a patterned fabric (owner 16.12), m: the code's number behind the registry slot «fabric.repeat» (version 1). */
export const REPEAT_M = 0.5;
/** «С рисунком» of the price list (owner 16.12): ticked / unticked on the fabric's row; undefined — not set there. */
export function catalogPatterned(catalog: readonly CatalogItem[], fabric: string): boolean | undefined {
  const v = lookup(catalog, ["fabric"], fabric)?.item.data?.patterned;
  return typeof v === "boolean" ? v : undefined;
}
/** Is the fabric patterned: said on the item (true / false), else the price list's «с рисунком», else its family's mark (IKS 968A). */
export const isPatterned = (it: Pick<CurtainItem, "patterned">, fam: Pick<CompiledFamily, "patterned"> | null, listed?: boolean) => it.patterned ?? listed ?? fam?.patterned ?? false;
/** The repeat added once to a fabric line: slot «fabric.repeat» on «с_рисунком». */
function repeatOf(ctx: Ctx, it: CurtainItem, fam: CompiledFamily | null, seen: Custom[]): number {
  const pat = isPatterned(it, fam, catalogPatterned(ctx.catalog, it.fabric));
  return rq(sv(ctx, "fabric.repeat", { pat: pat ? 1 : 0 }, pat ? REPEAT_M : 0, seen));
}
/** «; + 0.50 раппорт (ткань с рисунком) = 7.4 м» — the repeat in the fabric line's «why». */
const repeatWhy = (rep: number, A: number) => (rep ? why("fabric.repeat", { r: rep.toFixed(2), q: fmt(rq(A + rep)) }) : "");

/** Combined curtain (owner 16.12, №439): the code's numbers behind the registry slots «combo.*» (version 1 = these). */
export const COMBO = { mainRoll: 3, mainAdd: 0.2, bottomAdd: 0.2, trimAddPerPanel: 0.2, liningAdd: 0.3, tapeAddPerPanel: 0.2, linedWork: 1.5, minFold: 1.7, tapePasses: 2, joinPasses: 2, hemPasses: 1, trimPasses: 2 } as const;

/**
 * A supplier fabric of the price list (Angelo, Ridex…) is what its row says: tulle / curtain / blackout (owner 18.12); a role said
 * in the item wins. Rows without a supplier keep the old way (the family of the name).
 */
function catalogRole(ctx: Ctx, name: string): { role: CurtainRole; roll: number | null } | null {
  const d = name.trim() ? lookup(ctx.catalog, ["fabric"], name)?.item.data : undefined;
  if (!d || typeof d.supplier !== "string") return null;
  const k = d.blockKind;
  const roll = typeof d.rollWidth === "number" && d.rollWidth > 0 ? d.rollWidth : null;
  return k === "tulle" || k === "blackout" || k === "curtain" ? { role: k, roll } : null;
}

/** Roll width of a fabric in the catalog (`data.rollWidth`, m), or null. */
function catalogRoll(ctx: Ctx, name: string): number | null {
  const rw = name.trim() ? lookup(ctx.catalog, ["fabric"], name)?.item.data?.rollWidth : undefined;
  return typeof rw === "number" && rw > 0 ? rw : null;
}

/**
 * «Комбинированная штора» (owner 16.12, смета №439): the main fabric (a wide roll, 3 m) on top, cut BY HEIGHTS down to the join
 * (+ 0.20), a band of another fabric (Magic Velvet) at the bottom taken along its length and turned up behind to the join, a
 * decorative tape (fringe) on the join, lining over the full height. Per the estimator:
 *  - pieces = round(rail × fold ÷ roll) to the NEAREST whole, but the fold they give must be ≥ 1:1.7 (else up); flat width = pieces × roll;
 *  - main fabric = pieces × (join + 0.20); bottom = flat + 0.20; decorative tape = flat + 0.20 per panel; lining = flat + 0.30;
 *  - sewing: vertical seams as a drop-cut curtain + flat × 7 horizontal seams (tape 2, join 2, velvet turned up 1, decorative tape 2).
 * The join height, the bottom fabric and a price nobody said are asked (questions), never guessed.
 */
function comboLines(it: CurtainItem, b: NonNullable<CurtainItem["bottom"]>, ii: number, pos: SmartPosition, ctx: Ctx): SmartLine[] {
  const ops = coveredOf(pos, it.openings);
  if (!ops.length) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noSize", { fabric: it.fabric }) }); return []; }
  const R = ctx.R;
  const fam = familyOf(it.fabric, R);
  const role: CurtainRole = it.role ?? fam?.role ?? "curtain";
  const W = rq(ops.reduce((s, o) => s + o.width, 0));
  const nw = ops.length;
  const H = ops[0].height;
  const name = it.fabric.trim() || why("combo.main");
  const k = it.ratio ?? fam?.ratio ?? R.roleRatio[role];
  if (it.ratio === undefined && !fam?.ratio) ctx.assumptions.push({ key: "ratio", position: ctx.pi, item: ii, text: why("ask.ratio", { fabric: name, k: fmt(k) }), options: [{ value: "1.5", label: "1:1.5" }, { value: "2", label: "1:2" }] });
  const panels = it.panels ?? R.rolePanels[role];
  if (it.panels === undefined) ctx.assumptions.push({ key: "panels", position: ctx.pi, item: ii, text: why(panels === 1 ? "ask.panels1" : "ask.panels2", { fabric: name }), options: [{ value: "1", label: why("opt.panel1") }, { value: "2", label: why("opt.panel2") }] });
  // the main roll: said → the catalog's → 3 m (asked)
  const rollKnown = it.rollWidth && it.rollWidth > 0 ? it.rollWidth : catalogRoll(ctx, it.fabric);
  const rw = rollKnown ?? COMBO.mainRoll;
  if (rollKnown === null) ctx.assumptions.push({ key: "combo_roll", position: ctx.pi, item: ii, text: why("ask.comboRoll", { fabric: name, rw: fmt(rw) }) });
  // the join (from the top): said, or the height minus the bottom band; missing → asked, the main fabric is not counted
  const join = b.join && b.join > 0 ? b.join : b.band && b.band > 0 ? rq(H - b.band) : null;
  const joinOk = join !== null && join > 0 && join < H + 1e-9;
  if (!joinOk) ctx.assumptions.push({ key: "combo_join", position: ctx.pi, item: ii, text: why("ask.comboJoin", { fabric: name, bottom: b.fabric.trim() || why("combo.bottomFabric"), h: fmt(H) }) });
  if (!b.fabric.trim()) ctx.assumptions.push({ key: "combo_fabric", position: ctx.pi, item: ii, text: why("ask.comboFabric", { fabric: name }) });
  const cF: Custom[] = [], cB: Custom[] = [], cT: Custom[] = [], cO: Custom[] = [], cW: Custom[] = [], cP: Custom[] = [], cL: Custom[] = [], cH: Custom[] = [];
  // pieces of the main roll: nearest whole, but the fold must stay ≥ 1:1.7
  const pieces = sv(ctx, "combo.pieces", { W, k, rw, n: panels }, Math.max(panels, Math.round((W * k) / rw), Math.ceil(rq((W * COMBO.minFold) / rw) - 1e-9)), cF);
  const flat = sv(ctx, "combo.flat", { pieces, rw }, rq(pieces * rw), cF);
  const fold = W > 0 ? rq(Math.round((flat / W) * 100) / 100) : 0;
  // owner 16.12: the sewn width is the rail × fold (the last piece is cut down), never more than the pieces give →
  // the velvet bottom, blackout lining, decorative and heading tape run along it (3.85 × 2 = 7.70 → velvet 7.90)
  const sewn = sv(ctx, "combo.sewn", { flat, W, k }, rq(Math.min(flat, W * k)), cF);
  const A0 = joinOk ? sv(ctx, "combo.fabric", { pieces, join: join!, H }, rq(pieces * (join! + COMBO.mainAdd)), cF) : 0;
  // metres typed by hand win; else a patterned main fabric gets its repeat once (№439: IKS 968A 6.90 + 0.50 = 7.40)
  const cR: Custom[] = [];
  const rep = it.fabricQty === undefined && joinOk ? repeatOf(ctx, it, fam, cR) : 0;
  const A = it.fabricQty ?? rq(A0 + rep);
  const B = sv(ctx, "combo.bottom", { flat: sewn, H, join: joinOk ? join! : H }, rq(sewn + COMBO.bottomAdd), cB);
  // the bottom band is taken along its length and turned up to the join: its roll must hold the band twice
  const band = joinOk ? rq(H - join!) : null;
  const bottomRoll = catalogRoll(ctx, b.fabric) ?? (b.fabric.trim() ? familyOf(b.fabric, R)?.dropWidth ?? null : null);
  if (band !== null && bottomRoll !== null && 2 * band > bottomRoll + 1e-9) ctx.assumptions.push({ key: "combo_band", position: ctx.pi, item: ii, text: why("ask.comboBand", { band: fmt(band), b2: fmt(2 * band), rw: fmt(bottomRoll) }) });
  const T = it.trim ? sv(ctx, "combo.trim", { flat: sewn, n: panels }, rq(sewn + COMBO.trimAddPerPanel * panels), cT) : 0;
  const O = it.lining ? sv(ctx, "combo.lining", { flat: sewn, H }, rq(sewn + COMBO.liningAdd), cO) : 0;
  const passes = it.passes ?? sv(ctx, "combo.passes", { deco: it.trim ? 1 : 0 }, COMBO.tapePasses + COMBO.joinPasses + COMBO.hemPasses + (it.trim ? COMBO.trimPasses : 0), cP);
  // the heading tape runs along the whole flat width + 0.20 per panel (№439: pair, 9.00 flat → 9.40), like the decorative tape
  const L = sv(ctx, "combo.tape", { flat: sewn, n: panels }, rq(sewn + COMBO.tapeAddPerPanel * panels), cL);
  // sewing (№439, fitted to the estimator's sheet): the vertical edges of the panels (a pair = 4), not the seams between the pieces of
  // the wide roll; the horizontal seams run along the tape; with lining × 1.5 → (2.70 × 4 + 9.40 × 7) × 1.5 = 114.9
  const edges = sv(ctx, "curtain.edges", { hcut: 0, n: panels, N: nw, drops: 0 }, 2 * panels * nw, cW);
  const lined = !!it.lining;
  const work0 = rq(H * edges + L * passes);
  const work = sv(ctx, "combo.work", { H, edges, L, p: passes, lined: lined ? 1 : 0 }, lined ? rq(work0 * COMBO.linedWork) : work0, cW);
  const hooks = ops.reduce((s, o) => s + sv(ctx, "curtain.hooks", { W: o.width, n: panels, hpm: R.hooksPerM }, panels * Math.ceil(rq((o.width / panels) * R.hooksPerM) - 1e-9), cH), 0);
  // prices: the catalog / what was said, never invented
  const np = (p: { needs: boolean }) => (p.needs ? why("needs.price") : "");
  const nd = (p: { needs: boolean }) => (p.needs ? ("price" as const) : undefined);
  const fp = fabricPrice(ctx, it.fabric, it.price, it.discountPct);
  const bp = b.fabric.trim() ? fabricPrice(ctx, b.fabric, b.price, b.discountPct) : { price: b.price ?? 0, discountPct: b.discountPct ?? 0, needs: b.price === undefined };
  const base: Base = fam ?? R.roleDefaults[role];
  const workKey = base.workKey ?? (role === "tulle" ? "tulle" : role === "velvet" ? "velvet" : "dense");
  const workP = it.workPrice !== undefined ? { price: it.workPrice, needs: false } : priced(ctx, `work:${workKey}`);
  const tapeLabel = it.tape ?? `1:${fmt(k)}`;
  const tapeFound = lookup(ctx.catalog, ["tape"], tapeLabel);
  const tapeP = it.tapePrice !== undefined ? { price: it.tapePrice, needs: false } : tapeFound?.price != null ? { price: tapeFound.price, needs: false } : priced(ctx, "tape:default");
  const hookP = priced(ctx, "hook");
  const piecesWhy = why("combo.pieces", { w: fmt(W), k: fmt(k), rw: fmt(rw), raw: fmt(rq((W * k) / rw)), n: pieces, flat: fmt(flat), f: fmt(fold) });
  const out: SmartLine[] = [];
  const main = line("fabric", "Audums", it.fabric, A, "m", fp.price, fp.discountPct,
    (it.fabricQty !== undefined ? why("src.manualQty", { auto: fmt(A0) }) : joinOk ? why("combo.fabric", { n: pieces, join: fmt(join!), add: fmt(COMBO.mainAdd), q: fmt(A0) }) + repeatWhy(rep, A0) : why("combo.noJoin")) + "; " + piecesWhy + np(fp), ii, nd(fp));
  if (joinOk && it.fabricQty === undefined) main.fx = rep ? { t: "{n} × ({j} + {a}) + {r}", v: { n: pieces, j: join!, a: COMBO.mainAdd, r: rep } } : { t: "{n} × ({j} + {a})", v: { n: pieces, j: join!, a: COMBO.mainAdd } };
  if (it.fabricQty === undefined) markCustom(main, cF.filter((c) => c.key === "combo.fabric"), [...cF.filter((c) => c.key !== "combo.fabric"), ...cR]);
  out.push(main);
  const bl = line("bottom", "Audums (apakša)", b.fabric.trim(), B, "m", bp.price, bp.discountPct, why("combo.bottom", { flat: fmt(sewn), add: fmt(COMBO.bottomAdd), q: fmt(B), band: band !== null ? fmt(band) : "?" }) + np(bp), ii, nd(bp));
  bl.fx = { t: "{F} + {a}", v: { F: flat, a: COMBO.bottomAdd } };
  markCustom(bl, cB);
  out.push(bl);
  if (it.trim) {
    const tn = it.trim.name?.trim() ?? "";
    const found = it.trim.price === undefined && tn ? lookup(ctx.catalog, ["tape", "fabric", "hardware"], tn) : null;
    const tp = it.trim.price !== undefined ? { price: it.trim.price, needs: false } : found?.price != null ? { price: found.price, needs: false } : { price: 0, needs: true };
    if (tp.needs) ctx.assumptions.push({ key: "trim_price", position: ctx.pi, item: ii, text: why("ask.trimPrice", { t: tn || why("combo.trim") }) });
    const tl = line("trim", "Dekoratīvā lente", tn, T, "m", tp.price, 0, why("combo.trimWhy", { flat: fmt(sewn), n: panels, add: fmt(rq(COMBO.trimAddPerPanel * panels)), q: fmt(T) }) + np(tp), ii, nd(tp));
    tl.fx = panels > 1 ? { t: "{F} + {a} × {n}", v: { F: flat, a: COMBO.trimAddPerPanel, n: panels } } : { t: "{F} + {a}", v: { F: flat, a: COMBO.trimAddPerPanel } };
      markCustom(tl, cT);
    out.push(tl);
  }
  if (it.lining) {
    const ln = typeof it.lining === "string" ? it.lining : "BO";
    const lf = lookup(ctx.catalog, ["fabric"], ln) ?? (typeof it.lining === "string" ? null : lookup(ctx.catalog, ["fabric"], "Odere BO"));
    const lp = lf?.price != null ? { price: lf.price, needs: false } : priced(ctx, "lining:default");
    const ol = line("lining", "Odere", ln, O, "m", lp.price, 0, why("combo.lining", { flat: fmt(sewn), add: fmt(COMBO.liningAdd), q: fmt(O) }) + np(lp), ii, nd(lp));
    ol.fx = { t: "{F} + {a}", v: { F: flat, a: COMBO.liningAdd } };
      markCustom(ol, cO);
    out.push(ol);
  }
  const passWhy = it.passes !== undefined ? why("work.passesSaid", { p: passes }) : why(it.trim ? "combo.passes" : "combo.passesNoTrim", { p: passes });
  const wl = line("work", "Darbs", it.lining ? "šūšana ar oderi" : "", work, "m", workP.price, 0, why("combo.work", { h: fmt(H), e: edges, edgesWhy: why(panels === 2 ? "work.pair" : "work.one", { nw, e: edges }), l: fmt(L), p: passes, passWhy, q: fmt(work0) }) + (lined ? why("combo.lined", { k: fmt(COMBO.linedWork), q: fmt(work) }) : "") + np(workP), ii, nd(workP));
  wl.fx = { t: lined ? "({H} × {e} + {L} × {p}) × {m}" : "{H} × {e} + {L} × {p}", v: { H, e: edges, L, p: passes, m: COMBO.linedWork } };
  markCustom(wl, cW.filter((c) => c.key === "combo.work"), [...cW.filter((c) => c.key !== "combo.work"), ...cP]);
  const tl2 = line("tape", "Lenta", tapeLabel, L, "m", tapeP.price, 0, why("combo.tape", { flat: fmt(sewn), n: panels, add: fmt(rq(COMBO.tapeAddPerPanel * panels)), q: fmt(L) }) + np(tapeP), ii, nd(tapeP));
  tl2.fx = panels > 1 ? { t: "{F} + {a} × {n}", v: { F: flat, a: COMBO.tapeAddPerPanel, n: panels } } : { t: "{F} + {a}", v: { F: flat, a: COMBO.tapeAddPerPanel } };
  markCustom(tl2, cL);
  const sumW = nw > 1 ? `(${ops.map((o) => fmt(o.width)).join("+")})` : fmt(W);
  const hl = line("hooks", "Furnitūra", "", hooks, "gab.", hookP.price, 0, why("hooks", { w: sumW, q: fmt(hooks), per: fmt(R.hooksPerM) }) + np(hookP), ii, nd(hookP));
  markCustom(hl, cH.slice(-1));
  out.push(wl, tl2, hl);
  const hookCost = ctx.P.cost("hook");
  ctx.cost.push({ name: "Furnitūra", qty: hooks, unitCost: hookCost, sum: hookCost === null ? null : lineSum(hooks, hookCost), why: why("cost.hooks") });
  ctx.cost.push({ name: `Audums ${it.fabric}`, qty: A, unitCost: null, sum: null, why: why("cost.unknown") });
  if (b.fabric.trim()) ctx.cost.push({ name: `Audums ${b.fabric.trim()}`, qty: B, unitCost: null, sum: null, why: why("cost.unknown") });
  return out;
}

/** Roman blind: Audums (W + 0.35 per blind), (Odere), Darbs «Rom.žal.šūšana» W×H m², Paceļamā sistēma per blind. */
function romanLines(it: RomanItem, ii: number, pos: SmartPosition, ctx: Ctx): { lines: SmartLine[]; pieces: number } {
  // one window split into N blinds side by side: each is its own blind (fabric piece, sewing, mechanism, montage) of width W / N
  const n = Math.max(1, Math.round(it.blinds ?? 1));
  const ops = coveredOf(pos, it.openings).flatMap((o) => (n > 1 ? Array.from({ length: n }, () => ({ width: rq(Math.round((o.width / n) * 1000) / 1000), height: o.height })) : [o]));
  if (!ops.length) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noSize", { fabric: it.fabric }) }); return { lines: [], pieces: 0 }; }
  const R = ctx.R;
  const a = R.roman.allowance;
  // Owner 10.12 (смета №427): the roman fabric is turned — it runs along the blind's width, the roll width covers the height. A narrow
  // roll (Magic Velvet 1.40 m) does not cover H + allowance → several widths of fabric: ⌈W + a⌉(step) × n, n = ⌈(H + a) / roll⌉.
  const roll = romanRollWidth(it, ctx);
  const cF: Custom[] = [], cP: Custom[] = [];
  const pieces = ops.map((o) => sv(ctx, "roman.pieces", { H: o.height, a, rw: roll ?? 0 }, roll ? Math.max(1, Math.ceil(rq((o.height + a) / roll) - 1e-9)) : 1, cP));
  const narrow = pieces.some((n) => n > 1);
  const rW = rq(ops.reduce((s2, o) => s2 + o.width, 0));
  const st = subStep(R.roman.step);
  let A: number, romanFx: Fx, fWhy: string;
  if (!narrow) {
    const rawA = rq(ops.reduce((s, o) => s + o.width + a, 0));
    A = sv(ctx, "roman.fabric", { W: rW, a, blinds: ops.length, step: R.roman.step }, ceilStep(rawA, R.roman.step), cF);
    romanFx = { t: ops.length > 1 ? `⌈{W} + {a} × {n}⌉${st}` : `⌈{W} + {a}⌉${st}`, v: { W: rW, a, ...(ops.length > 1 ? { n: ops.length } : {}) }, k: { a: "smart:roman.allowance" } };
    fWhy = why("roman.fabric", { w: ops.map((o) => fmt(o.width)).join(", "), a: fmt(a), step: fmt(R.roman.step), raw: fmt(rawA), q: fmt(A) });
  } else {
    // owner 10.12: rounded like every other fabric line — each width piece up to the roman step, then × n:
    // «⌈2,70 + 0,32⌉₀.₀₅ × 2 = 3,05 × 2 = 6,10»
    const piece = ops.map((o) => ceilStep(rq(o.width + a), R.roman.step));
    A = rq(ops.reduce((s, o, i) => s + sv(ctx, "roman.fabric.narrow", { W: o.width, H: o.height, a, step: R.roman.step, pieces: pieces[i] }, rq(piece[i] * pieces[i]), cF), 0));
    romanFx = ops.length === 1 ? { t: `⌈{W} + {a}⌉${st} × {n}`, v: { W: ops[0].width, a, n: pieces[0] }, k: { a: "smart:roman.allowance" } }
      : { t: ops.map((_, i) => `⌈{W${i + 1}} + {a}⌉${st} × {n${i + 1}}`).join(" + "), v: { a, ...Object.fromEntries(ops.flatMap((o, i) => [[`W${i + 1}`, o.width], [`n${i + 1}`, pieces[i]]])) }, k: { a: "smart:roman.allowance" } };
    fWhy = why("roman.fabricNarrow", { roll: fmt(roll!), parts: ops.map((o, i) => `⌈${fmt(o.width)} + ${fmt(a)}⌉ = ${fmt(piece[i])} × ${pieces[i]}`).join(" + "), h: ops.map((o) => fmt(o.height)).join(", "), a: fmt(a), step: fmt(R.roman.step), q: fmt(A) });
  }
  const lined = !!it.lining;
  const fp = fabricPrice(ctx, it.fabric, it.price, it.discountPct);
  const out: SmartLine[] = [line("roman_fabric", "Audums", it.fabric, A, "m", fp.price, fp.discountPct, fWhy + (fp.needs ? why("needs.price") : ""), ii, fp.needs ? "price" : undefined)];
  out[0].fx = romanFx;
  markCustom(out[0], ops.length === 1 ? cF : [], [...(ops.length === 1 ? [] : cF.slice(-1)), ...cP.slice(-1)]);
  if (lined) out.push(liningLine(ctx, it.lining!, A, ii));
  const rateP = it.sewingRate !== undefined ? { price: it.sewingRate, needs: false } : priced(ctx, "work:roman");
  const rate = rateP.price;
  if (it.sewingRate === undefined) ctx.assumptions.push({ key: "roman_rate", position: ctx.pi, item: ii, text: why("ask.romanRate"), options: [{ value: "2750", label: "27.5 €" }, { value: "2850", label: "28.5 €" }, { value: "3000", label: "30 €" }, { value: "3500", label: "35 €" }] });
  // one sewing line per blind, as the sheet writes them («Audums, Darbs, Darbs, Darbs»)
  for (const o of ops) {
    const a = rq(o.width * o.height);
    const cW: Custom[] = [];
    const q = sv(ctx, "roman.work", { W: o.width, H: o.height, lined: lined ? 1 : 0 }, lined ? rq(a * 2) : a, cW);
    out.push(line("roman_work", "Darbs", lined ? "dubultā Rom.ž.š." : "Rom.žal.šūšana", q, "m²", rate, 0, why("roman.work", { s: `${fmt(o.width)}×${fmt(o.height)}`, q: fmt(a) }) + (lined ? why("work.lined", { q: fmt(a * 2) }) : ""), ii));
    out[out.length - 1].fx = { t: lined ? "{W} × {H} × 2" : "{W} × {H}", v: { W: o.width, H: o.height } };
    markCustom(out[out.length - 1], cW);
  }
  if (it.tape) out.push(...romanTapeLines(it.tape, ops, ii, ctx, n));
  else if (!it.noTape) {
    // owner 15.12 (№431): a finished roman blind may get a tape on 3 sides; the sheets rarely have one (2 of 53 sheets with a roman:
    // T(301) braid on 3 sides, T(272) tassel braid on the bottom) — not added, one chip adds it
    const o = ops[0];
    const wp = priced(ctx, "work:roman_tape").price;
    const q = rq(2 * romanTapeRaw("sides3", o.width, o.height) * ops.length);
    ctx.assumptions.push({ key: "tape_add", position: ctx.pi, item: ii, text: why("ask.tapeAdd", { h: fmt(o.height), w: fmt(o.width), q: fmt(q), p: eur(wp) }), options: [{ value: "sides3", label: why("opt.tapeAddYes") }, { value: "none", label: why("opt.tapeAddNo") }] });
  }
  if (it.mechanism !== false) {
    for (const o of ops) {
      const m0 = it.mechanismPrice !== undefined ? null : romanMechanism(o.width, o.height, it.chain ?? null, ctx.P, R);
      const cM: Custom[] = [];
      const m = m0 ? { ...m0, price: eurToCents(sv(ctx, "roman.mechanism", { cell: m0.cell, mk: ctx.P.tkalnsMarkup, W: o.width, H: o.height }, m0.price / 100, cM)) } : null;
      const veids = `${o.width.toFixed(2)}X${o.height.toFixed(2)}`;
      if (it.mechanismPrice !== undefined) out.push(line("mechanism", "Paceļamā sistēma", veids, 1, "gab.", it.mechanismPrice, 0, why("src.manual"), ii));
      else if (!m) out.push(line("mechanism", "Paceļamā sistēma", veids, 1, "gab.", 0, 0, why("roman.outside"), ii, "price"));
      else {
        out.push(line("mechanism", "Paceļamā sistēma", veids, 1, "gab.", m.price, 0, why("roman.mech", { col: m.col, band: m.band, cell: fmt(m.cell), k: fmt(ctx.P.tkalnsMarkup), q: eur(m.price) }) + (o.height > R.roman.tallH ? why("roman.tall", { h: fmt(R.roman.tallH) }) : ""), ii, o.height > R.roman.tallH ? "price" : undefined));
        if (cM.length) out[out.length - 1].why += why(cM[0].version ? "rule.custom" : "rule.customThis", { v: cM[0].version, f: wordsFormula(cM[0].text) });
        ctx.cost.push({ name: `Paceļamā sistēma ${veids}`, qty: 1, unitCost: Math.round(m.cell * 100), sum: Math.round(m.cell * 100), why: why("cost.tkalns") });
      }
    }
  }
  return { lines: out, pieces: ops.length };
}

/**
 * Roll width of a roman blind's fabric, m: said in the text (`rollWidth`) → the catalog item's `data.rollWidth` → a narrow family
 * (drop width ≤ 1.6 m: MV / Magic Velvet 1.40). Anything else is a wide roll (2.8–3.2 m covers the height): null.
 */
export function romanRollWidth(it: RomanItem, ctx: { catalog: readonly CatalogItem[]; R: Compiled }): number | null {
  if (it.rollWidth && it.rollWidth > 0) return it.rollWidth;
  const found = it.fabric ? lookup(ctx.catalog, ["fabric"], it.fabric) : null;
  const rw = found?.item.data?.rollWidth;
  if (typeof rw === "number" && rw > 0) return rw;
  const fam = it.fabric ? familyOf(it.fabric, ctx.R) : null;
  return fam?.dropWidth !== undefined && fam.dropWidth <= 1.6 ? fam.dropWidth : null;
}

/** Metres of decorative tape on one blind (before rounding): 3 sides 2×H + W (default), perimeter 2×(W+H), vertical 2×H, bottom W. */
export function romanTapeRaw(placement: RomanTape["placement"], width: number, height: number): number {
  return rq(placement === "sides3" ? 2 * height + width : placement === "perimeter" ? 2 * (width + height) : placement === "vertical" ? 2 * height : width);
}

/** Where a roman tape runs, as the 1 / 0 words of a formula (три_стороны, периметр, по_бокам, низ). */
const placeV = (p: RomanTape["placement"]) => ({ s3: p === "sides3" ? 1 : 0, per: p === "perimeter" ? 1 : 0, vert: p === "vertical" ? 1 : 0, bottom: p === "bottom" ? 1 : 0 });

/** Sewing price choices of the roman tape, cents per metre of seam (owner 15.12: «цены за работу 3-3.5-4 они варьируются»). */
export const ROMAN_TAPE_WORK_CHOICES = [300, 350, 400] as const;

/**
 * Sewing template of one blind as the owner writes it (№431: «(1.8 × 4) + (2.3 × 2)»): every tape strip has `seams` seams, so the
 * heights count 2 × seams (both sides), the width `seams` (bottom) — perimeter: both × 2·seams. `i` suffixes the names (several sizes).
 */
function sewingTerm(placement: RomanTape["placement"], seams: number, i = ""): string {
  const hv = 2 * seams, wv = placement === "perimeter" ? 2 * seams : seams;
  if (placement === "vertical") return `{H${i}} × ${hv}`;
  if (placement === "bottom") return `{W${i}} × ${wv}`;
  return `({H${i}} × ${hv}) + ({W${i}} × ${wv})`;
}

/**
 * Decorative tape on a roman blind (owner 10.12; rule 15.12, смета №431 + his sketch: «ленту для римской тебе надо было пришить по
 * 3 сторонам, на каждую ленту 2 шва. Цены за работу 3-3.5-4»). By default the tape runs along both sides and the bottom («П»).
 *  - Sewing: seams × tape metres per blind, exact (no rounding): 3 sides, 2 seams → «({H} × 4) + ({W} × 2)» = 11.8 m for 2.3×1.8;
 *    price `work:roman_tape` (3.50 €/m), asked once with 3 / 3.50 / 4 / «другая». Without a named tape it is the block's «Lenta» row
 *    (as the owner corrected №431: «Lenta (1.8 × 4) + (2.3 × 2) = 11,8 × 3,50 = 41,30»); with a named tape the material takes the
 *    «Lenta» row and the sewing is a «Darbs — šūšana» row, as T(301) writes them («Lenta Braid B0047 =W+H+H+0.16 × 9.5»,
 *    «Darbs šūšana =H38*2 × 3.5»).
 *  - Material: only when the tape is named or priced: 2×H + W per blind up to 0.1, price as said → catalog item of that name → 0
 *    «needs price». A window split into N blinds: every blind has its own 3 sides (width W / N).
 */
function romanTapeLines(t: RomanTape, ops: Opening[], ii: number, ctx: Ctx, split: number): SmartLine[] {
  const out: SmartLine[] = [];
  const seams = Math.max(1, Math.round(t.seams ?? 2));
  const material = t.price !== undefined || !!t.name?.trim();
  const found = t.price === undefined && t.name ? lookup(ctx.catalog, ["tape", "fabric", "hardware"], t.name) : null;
  const price = t.price ?? found?.price ?? null;
  const veids = t.name?.trim() ?? "";
  const tplT = t.placement === "sides3" ? "⌈2 × {H} + {W}⌉₀.₁" : t.placement === "perimeter" ? "⌈2 × ({W} + {H})⌉₀.₁" : t.placement === "vertical" ? "⌈2 × {H}⌉₀.₁" : "⌈{W}⌉₀.₁";
  if (material) {
    for (const o of ops) {
      const raw = romanTapeRaw(t.placement, o.width, o.height);
      const cT: Custom[] = [];
      const q = sv(ctx, "roman.tape", { W: o.width, H: o.height, ...placeV(t.placement) }, ceilStep(raw, 0.1), cT);
      const w = why(`tape.${t.placement}`, { s: `${fmt(o.width)}×${fmt(o.height)}`, w: fmt(o.width), h: fmt(o.height), raw: fmt(raw), q: fmt(q) }) + why("tape.noAllowance")
        + (t.price !== undefined ? why("tape.price", { p: eur(t.price) }) : found?.price != null ? why("tape.catalog", { name: found.item.name }) : why("needs.price"));
      const l = line("deco_tape", "Lenta", veids, q, "m", price ?? 0, 0, w, ii, price === null ? "price" : undefined);
      l.fx = { t: tplT, v: t.placement === "vertical" ? { H: o.height } : t.placement === "bottom" ? { W: o.width } : { W: o.width, H: o.height } };
      markCustom(l, cT);
      l.slot = "tape";
      out.push(l);
    }
    if (price === null && ops.length) ctx.assumptions.push({ key: "tape_price", position: ctx.pi, item: ii, text: why("ask.tapePrice") });
  }
  if (t.guessed) ctx.assumptions.push({ key: "tape_place", position: ctx.pi, item: ii, text: why("ask.tapePlace"), options: [{ value: "sides3", label: why("opt.tapeSides3") }, { value: "perimeter", label: why("opt.tapePerimeter") }, { value: "vertical", label: why("opt.tapeVertical") }, { value: "bottom", label: why("opt.tapeBottom") }] });
  const wp = t.workPrice === null ? { price: 0, needs: true } : t.workPrice !== undefined ? { price: t.workPrice, needs: false } : priced(ctx, "work:roman_tape");
  if (t.workPrice === undefined) ctx.assumptions.push({ key: "tape_work", position: ctx.pi, item: ii, text: why("ask.tapeWork", { p: eur(wp.price) }), options: [...ROMAN_TAPE_WORK_CHOICES.map((c) => ({ value: String(c), label: `${eur(c)} €/м` })), { value: "other", label: why("opt.tapeWorkOther") }] });
  if (!ops.length || t.workPrice === 0) return out;
  // the seams of every blind, exact; equal blinds (one window split into N) are written once × N
  const same = ops.every((o) => o.width === ops[0].width && o.height === ops[0].height);
  const cS: Custom[] = [];
  const per = ops.map((o) => sv(ctx, "roman.tape.work", { W: o.width, H: o.height, sm: seams, ...placeV(t.placement) }, rq(seams * romanTapeRaw(t.placement, o.width, o.height)), cS));
  const total = rq(per.reduce((x, y) => x + y, 0));
  let fx: Fx;
  if (same) {
    const term = sewingTerm(t.placement, seams);
    const v = { ...(t.placement === "bottom" ? {} : { H: ops[0].height }), ...(t.placement === "vertical" ? {} : { W: ops[0].width }) };
    fx = ops.length > 1 ? { t: `(${term}) × {n}`, v: { ...v, n: ops.length } } : { t: term, v };
  } else {
    fx = { t: ops.map((_, i) => (t.placement === "sides3" || t.placement === "perimeter" ? sewingTerm(t.placement, seams, String(i + 1)) : `(${sewingTerm(t.placement, seams, String(i + 1))})`)).join(" + "),
      v: Object.fromEntries(ops.flatMap((o, i) => [...(t.placement === "bottom" ? [] : [[`H${i + 1}`, o.height]]), ...(t.placement === "vertical" ? [] : [[`W${i + 1}`, o.width]])])) };
  }
  const w = why("tape.work", { n: seams, place: why(`tape.on.${t.placement}`), f: renderFx(fx), q: fmt(total), p: eur(wp.price) })
    + (split > 1 ? why("tape.split", { n: split, w: fmt(ops[0].width) }) : "")
    + (material ? "" : why("tape.noMaterial"))
    + (wp.needs ? why("needs.price") : "");
  const l = line("deco_work", material ? "Darbs" : "Lenta", "šūšana", total, "m", wp.price, 0, w, ii, wp.needs ? "price" : undefined);
  l.fx = fx;
  markCustom(l, ops.length === 1 ? cS : [], ops.length === 1 ? [] : cS.slice(-1));
  if (!material) l.slot = "tape";
  out.push(l);
  return out;
}

/**
 * Questions of a blind looked up in the supplier catalogs (owner 15.12, №433): which of the matching colours, which system, or that
 * nothing was found / priced — never a curtain question. Options are chips; choosing one re-runs the lookup (applyChoice).
 */
function blindAsks(it: BlindItem, ii: number, ctx: Ctx): void {
  const m = it.match;
  if (!m) return;
  const kind = (ctx.R.blinds[it.blind] ?? ctx.R.blinds.other).name;
  const q = m.query.trim();
  const push = (key: string, text: string, options?: { value: string; label: string }[]): void => void ctx.assumptions.push({ key, position: ctx.pi, item: ii, text, ...(options?.length ? { options } : {}) });
  if (m.status === "no_fabric") return push("blind_fabric", why("ask.blindFabric", { k: kind }));
  if (m.status === "not_found") return push("blind_fabric", why("ask.blindNotFound", { q, k: kind }));
  if (m.status === "no_products") return push("blind_fabric", why("ask.blindNoCatalog", { k: kind }));
  if (m.status === "no_size") return push("blind_price", why("ask.blindNoSize", { t: m.taken ?? q }));
  if (m.status === "no_price") push("blind_price", why("ask.blindNoPrice", { t: m.taken ?? q }));
  if (m.status === "not_allowed") push("blind_price", why("ask.blindNotAllowed", { t: m.taken ?? q }));
  const cs = m.colours ?? [];
  if (cs.length > 1) push("blind_colour", why("ask.blindColour", { q, c: cs[0].text, alt: cs.slice(1, 4).map((c) => c.text).join(" / ") }), cs.slice(0, 6).map((c) => ({ value: c.id, label: c.text })));
  const ss = m.systems ?? [];
  if (ss.length > 1) push("blind_system", why("ask.blindSystem", { s: ss[0].label, alt: ss.slice(1, 4).map((x) => x.label).join(" / ") }), ss.slice(0, 6));
}

/** The €/m² hint of a blind through its slot «blind.hint» (the price in euros). */
function hintOf(ctx: Ctx, type: BlindItem["blind"], width: number, height: number): ReturnType<typeof blindHint> {
  const h = blindHint(type, width, height, ctx.R);
  const price = eurToCents(sv(ctx, "blind.hint", { area: h.area, pm2: h.perM2, minp: h.min, W: width, H: height }, h.price / 100));
  return { ...h, price };
}

function blindLines(it: BlindItem, ii: number, pos: SmartPosition, ctx: Ctx): { lines: SmartLine[]; pieces: number } {
  blindAsks(it, ii, ctx);
  const b = ctx.R.blinds[it.blind] ?? ctx.R.blinds.other;
  const ops = coveredOf(pos, it.openings);
  const disc = it.discountPct ?? 0;
  // «Цена от поставщика» (linked in the editor): the supplier's sell price, the link travels with the line
  if (it.supplier && it.price !== undefined) {
    const qty = it.qty ?? Math.max(1, ops.length);
    const s = it.supplier;
    const l = line("blind", b.name, it.veids ?? "", qty, "gab.", it.price, disc, s.supplier === "anwis" && s.fx
      ? why("blind.anwis", { p: fmt(s.fx.v.p ?? 0), d: fmt(s.fx.v.d ?? 0.7), m: fmt(s.fx.v.m ?? 1.7), q: eur(it.price), what: s.title })
      : s.purchase !== null && s.fx
      ? why("blind.supplier", { src: s.supplier === "zaluzi" ? "ZALUZI.LV" : "Dextera", p: fmt(s.purchase / 100), v: fmt(s.fx.v.v ?? 1.21), m: fmt(s.fx.v.m ?? 2), q: eur(it.price), what: s.title })
      : why("blind.manual", { n: qty }), ii);
    l.supplier = s;
    return { lines: [l], pieces: qty };
  }
  if (it.qty !== undefined || ops.length <= 1 || it.price !== undefined) {
    const qty = it.qty ?? Math.max(1, ops.length);
    if (it.price !== undefined) return { lines: [line("blind", b.name, it.veids ?? "", qty, "gab.", it.price, disc, why("blind.manual", { n: qty }), ii)], pieces: qty };
    const o = ops[0];
    const h = o ? hintOf(ctx, it.blind, o.width, o.height) : null;
    return { lines: [line("blind", b.name, it.veids ?? "", qty, "gab.", h?.price ?? 0, disc, h ? why("blind.hint", { s: `${fmt(o.width)}×${fmt(o.height)}`, area: fmt(h.area), r: h.perM2, min: h.min, q: eur(h.price) }) : why("needs.price"), ii, "price")], pieces: qty };
  }
  // one line per opening (different sizes → different prices, as Gleb writes them)
  return {
    lines: ops.map((o) => { const h = hintOf(ctx, it.blind, o.width, o.height); return line("blind", b.name, it.veids ?? "", 1, "gab.", h.price, disc, why("blind.hint", { s: `${fmt(o.width)}×${fmt(o.height)}`, area: fmt(h.area), r: h.perM2, min: h.min, q: eur(h.price) }), ii, "price"); }),
    pieces: ops.length,
  };
}

function corniceLines(it: CorniceItem, ii: number, pos: SmartPosition, ctx: Ctx): { lines: SmartLine[]; railM: number } {
  const ops = coveredOf(pos, it.openings);
  const L = rq(it.length ?? ops.reduce((s, o) => s + o.width, 0));
  if (!L) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noCornice") }); return { lines: [], railM: 0 }; }
  const R = ctx.R;
  const pr0 = profileOf(it.profile, R);
  // a colour said that the catalog variant does not have («KS pelēks»): the said colour on the line, the profile's price, one question
  const said = colourOf(it.profile), has = colourOf(pr0.veids);
  const pr = said && has !== said ? { ...pr0, veids: `${pr0.veids.split(",")[0]}, ${said}`, bracketVeids: pr0.bracketVeids ? `${pr0.bracketVeids.split(",")[0]}, ${said}` : pr0.bracketVeids } : pr0;
  if (pr !== pr0) ctx.assumptions.push({ key: "rail_colour", position: ctx.pi, item: ii, text: why("ask.railColour", { v: pr.veids, base: pr0.veids }) });
  const railP = it.price !== undefined ? { price: it.price, needs: false } : priced(ctx, `rail:${pr.key}`);
  const railCost = ctx.P.cost(`rail:${pr.key}`);
  const curtains = pos.items.filter((x): x is CurtainItem => x.type === "curtain");
  const autoRows = sv(ctx, "cornice.rows", { curtains: curtains.length }, curtains.length >= 2 ? 2 : 1);
  const rows = it.rows ?? autoRows;
  const cR: Custom[] = [];
  const railM = sv(ctx, "cornice.rail", { B: L, rows }, rq(L * rows), cR);
  const price = railP.price;
  const out: SmartLine[] = [line("rail", rows === 2 ? "Sliedes" : "Sliede", pr.veids, railM, "m", price, it.discountPct ?? 0, why(rows === 2 ? "rail.two" : "rail.one", { l: fmt(L), q: fmt(railM), p: eur(price) }) + (railP.needs ? why("needs.price") : ""), ii, railP.needs ? "price" : undefined)];
  out[0].fx = rows === 2 ? { t: "{L} × {r}", v: { L, r: rows } } : { t: "{L}", v: { L } };
  markCustom(out[0], cR);
  if (railCost !== null) ctx.cost.push({ name: `Sliede ${pr.veids}`, qty: railM, unitCost: railCost, sum: lineSum(railM, railCost), why: why("cost.tkalns") });
  else ctx.cost.push({ name: `Sliede ${pr.veids}`, qty: railM, unitCost: null, sum: null, why: why("cost.unknown") });
  // brackets only when said («8 кронштейнов») or when «Правила» → «Кронштейны отдельной строкой: да» (owner 16.12: default no)
  const saidBrackets = !!it.brackets && typeof it.brackets === "object";
  if (it.brackets !== false && (saidBrackets || R.bracketsLine === true) && (pr.bracket || (it.brackets && it.brackets.price !== undefined))) {
    const cB: Custom[] = [];
    const auto = sv(ctx, "cornice.brackets", { B: L, bpm: R.bracketsPerM }, Math.max(2, Math.round(L * R.bracketsPerM)), cB);
    const qty = (it.brackets && it.brackets.qty) ?? auto;
    const bv = (it.brackets && it.brackets.veids) ?? pr.bracketVeids ?? "";
    const bp = (it.brackets && it.brackets.price) ?? (pr.bracket ? ctx.P.price(`bracket:${pr.bracket}`) : null) ?? 0;
    const given = !!(it.brackets && it.brackets.qty !== undefined);
    out.push(line("bracket", "Kronšteini", bv, qty, "gab.", bp, 0, given ? why("src.manual") : why("bracket", { l: fmt(L), q: qty, k: fmt(R.bracketsPerM) }), ii, given ? undefined : "choice"));
    if (!given && qty === auto) { out[out.length - 1].fx = { t: "max(2; round({L} × {b}))", v: { L, b: R.bracketsPerM }, k: { b: "smart:bracketsPerM" } }; markCustom(out[out.length - 1], cB); }
    if (!given) ctx.assumptions.push({ key: "brackets", position: ctx.pi, item: ii, text: why("ask.brackets", { l: fmt(L), q: qty }) });
  }
  if (it.runners) { const p = priced(ctx, "runners:m"); out.push(line("runners", "Aukla", "ar slīdposmiem", railM, "m", p.price, 0, why("runners", { q: fmt(railM) }), ii, p.needs ? "price" : undefined)); }
  if (it.bends) { const p = priced(ctx, "bend"); out.push(line("bend", "Liekums", "", it.bends, "gab.", p.price, 0, why("bend"), ii, p.needs ? "price" : undefined)); }
  if (it.connectors) { const p = priced(ctx, "connector"); out.push(line("connector", "Savienojums", "", it.connectors, "gab.", p.price, 0, why("connector"), ii, p.needs ? "price" : undefined)); }
  return { lines: out, railM };
}

/** «Новый карниз от нас»: one chip per rail profile of the catalog (value «new:<key>:<rows>», rows 2 when the position has tulle + curtain). */
function newCorniceOptions(ctx: Ctx, pos: SmartPosition): { value: string; label: string }[] {
  const rows: 1 | 2 = pos.items.filter((x) => x.type === "curtain").length >= 2 ? 2 : 1;
  const out: { value: string; label: string }[] = [];
  for (const pr of ctx.R.prof) {
    const p = ctx.P.price(`rail:${pr.key}`);
    if (p === null || p === undefined) continue;
    out.push({ value: `new:${pr.key}:${rows}`, label: why("opt.newCornice", { v: pr.veids, r: rows, p: eur(p) }) });
  }
  return out;
}

const PRODUCT = { curtains: "Aizkari", blinds: "Žalūzijas", both: "Aizkari, žalūzijas", roman: "Romiešu aizkari" } as const;

function position(pos: SmartPosition, pi: number, input: SmartInput, ctx: Ctx): SmartPositionResult {
  ctx.pi = pi;
  // guard (owner 15.12, №432): a fact the description stated but no line could use is asked, never dropped silently
  for (const f of pos.unread ?? []) ctx.assumptions.push({ key: "unread", position: pi, text: why("ask.unread", { f }) });
  const lines: SmartLine[] = [];
  let railM = 0, pieces = 0;
  pos.items.forEach((it, ii) => {
    if (it.type === "curtain") lines.push(...curtainLines(it, ii, pos, ctx));
    else if (it.type === "roman") { const r = romanLines(it, ii, pos, ctx); lines.push(...r.lines); pieces += r.pieces; }
    else if (it.type === "blind") { const r = blindLines(it, ii, pos, ctx); lines.push(...r.lines); pieces += r.pieces; }
    else if (it.type === "cornice") { const r = corniceLines(it, ii, pos, ctx); lines.push(...r.lines); railM += r.railM; }
    else if (it.type === "extra") lines.push(line("extra", it.name, it.veids ?? "", it.qty, it.unit ?? "gab.", it.price, it.discountPct ?? 0, why("src.manual"), ii));
  });
  // Montāžas maksa (one cell per group, inside the group total): rails × 16 € + blinds / romans × 30 € + fixed add-on.
  let montage: SmartLine | null = null;
  if (input.montage !== false) {
    const m = pos.montage ?? {};
    if (m.price !== undefined) montage = line("montage", "Montāžas maksa", "", 1, "", m.price, 0, why("src.manual"), -1);
    else {
      // 30 € a blind (owner; blinds-only groups since 07.2026: 30 × 61 vs 25 × 24). In a group with a cornice the sheet writes the
      // blinds as the fixed add-on of `=rail*16+N`: N = 30 × blinds in 43 groups, 25 × blinds in 28 (sheet 424) — 30 kept, 25 is a choice.
      const per = m.perBlindEur !== undefined ? Math.round(m.perBlindEur * 100) : ctx.P.price("montage:blind") ?? 0;
      const perMin = ctx.P.price("montage:blind_min") ?? 0;
      if (per < perMin && pieces) ctx.assumptions.push({ key: "montage_min", position: pi, text: why("ask.montageMin", { p: eur(per), min: eur(perMin) }) });
      const curtainW = rq(pos.items.filter((x): x is CurtainItem => x.type === "curtain").reduce((s, c) => Math.max(s, coveredOf(pos, c.openings).reduce((a, o) => a + o.width, 0)), 0));
      const parts: string[] = [];
      const fxT: string[] = [];
      const fxV: Record<string, number> = {};
      const fxK: Record<string, string> = {};
      let sum = 0;
      if (railM) { const pm = ctx.P.price("montage:rail_m") ?? 0; sum += lineSum(railM, pm); parts.push(why("montage.rail", { m: fmt(railM), p: eur(pm) })); fxT.push("{M} × {r}"); fxV.M = railM; fxV.r = pm / 100; fxK.r = "price:montage:rail_m"; }
      else if (curtainW && m.existingCornice) { const pm = ctx.P.price("montage:existing_m") ?? 0; sum += lineSum(curtainW, pm); parts.push(why("montage.existing", { m: fmt(curtainW), p: eur(pm) })); fxT.push("{C} × {x}"); fxV.C = curtainW; fxV.x = pm / 100; fxK.x = "price:montage:existing_m"; }
      else if (curtainW) ctx.assumptions.push({ key: "montage_curtains", position: pi, text: why("ask.montageCurtains", { m: fmt(curtainW), p: eur(ctx.P.price("montage:existing_m") ?? 0) }), options: [{ value: "existing", label: why("opt.existing") }, ...newCorniceOptions(ctx, pos), { value: "none", label: why("opt.noMontage") }] });
      if (pieces) { sum += pieces * per; parts.push(why("montage.blinds", { n: pieces, p: eur(per) })); fxT.push("{N} × {b}"); fxV.N = pieces; fxV.b = per / 100; if (m.perBlindEur === undefined) fxK.b = "price:montage:blind"; }
      if (m.addEur) { sum += Math.round(m.addEur * 100); parts.push(why("montage.add", { p: fmt(m.addEur) })); fxT.push("{add}"); fxV.add = m.addEur; }
      // «Правила расчёта»: the montage method as one formula in euros (slot «montage»); the parts above are the code's fallback
      const cM: Custom[] = [];
      const exUsed = !railM && !!curtainW && !!m.existingCornice;
      const mVars: EvalVars = { rail: railM, prm: (ctx.P.price("montage:rail_m") ?? 0) / 100, cw: exUsed ? curtainW : 0, ex: exUsed ? 1 : 0, pex: (ctx.P.price("montage:existing_m") ?? 0) / 100, blinds: pieces, pb: per / 100, add: m.addEur ?? 0 };
      const mEur = sv(ctx, "montage", mVars, sum / 100, cM);
      sum = eurToCents(mEur);
      if (sum) {
        montage = line("montage", "Montāžas maksa", "", 1, "", sum, 0, (cM.length ? "" : parts.join(" + ") + ` = ${eur(sum)} €`), -1);
        montage.fx = { t: fxT.join(" + "), v: fxV, k: fxK, unit: "eur" };
        if (cM.length) { cM[0].eur = true; markCustom(montage, cM); montage.why = montage.why.replace(/^\s+/, "") + ` = ${eur(sum)} €`; }
      }
    }
  }
  const windows = Math.max(1, Math.round(pos.windows ?? 1));
  const multiply = pos.multiply ?? true;
  const subtotal = lines.reduce((s, l) => s + l.sum, 0) + (montage?.sum ?? 0);
  const kinds = new Set(lines.map((l) => l.kind));
  const hasCurtain = kinds.has("fabric"), hasBlind = kinds.has("blind"), hasRoman = kinds.has("roman_fabric");
  const title = pos.title?.trim() || (hasCurtain && hasBlind ? PRODUCT.both : hasRoman ? PRODUCT.roman : hasBlind ? PRODUCT.blinds : PRODUCT.curtains);
  return { title, windows, multiply, lines, montage, subtotal, total: multiply ? subtotal * windows : subtotal };
}

/**
 * The whole estimate: positions, montage, delivery, discount, PVN, cost section and the editor document.
 * `catalog` — every price (fabrics with steady discounts, tapes, `work:*`, `hook`, `montage:*`, `delivery:*`, `rail:*`, `bracket:*`,
 * `runners:m`, `bend`, `connector`, `lining:default`, `roman_mech`); `rules` — EstimateRules (fallback prices, VAT, Tkalns markup)
 * with `rules.smart` = SmartRules (coefficients, thresholds), invalid or absent → DEFAULT_SMART_RULES.
 */
export function suggestLines(input: SmartInput, catalog: readonly CatalogItem[] = [], rules: HostRules = {}): SmartResult {
  const R = rules.smart === undefined ? DEFAULT_COMPILED : compileRules(smartRulesOf(rules.smart));
  const ctx: Ctx = { catalog, R, P: priceBook(catalog, rules), assumptions: [], pi: 0, cost: [], F: formulasOf(rules) };
  const positions = input.positions.map((p, i) => position(p, i, input, ctx));
  // Delivery (D17 «Transporta pakalpojumi»)
  let delivery: SmartLine | null = null;
  const d = input.delivery;
  if (d) {
    const zone: DeliveryZone = d.zone ?? (d.place?.trim() ? zoneOf(d.place, R) ?? "manual" : "riga");
    if (!d.zone && !d.place?.trim() && d.price === undefined) ctx.assumptions.push({ key: "delivery_zone", text: why("ask.deliveryZone"), options: [{ value: "riga", label: why("opt.riga") }, { value: "near", label: why("opt.near") }, { value: "manual", label: why("opt.other") }] });
    if (d.price !== undefined) delivery = line("delivery", "Transporta pakalpojumi", d.place ?? "", 1, "", d.price, 0, why("src.manual"), -1);
    else if (zone === "riga" || zone === "near") {
      const p0 = priced(ctx, `delivery:${zone}`);
      const cD: Custom[] = [];
      const p = p0.needs ? p0 : { ...p0, price: eurToCents(sv(ctx, "delivery", { zone: p0.price / 100 }, p0.price / 100, cD)) };
      delivery = line("delivery", "Transporta pakalpojumi", d.place ?? "", 1, "", p.price, 0, why(zone === "riga" ? "delivery.riga" : "delivery.near", { place: d.place ?? "", p: eur(p.price) }), -1, p.needs ? "price" : undefined);
      delivery.fx = { t: "{p}", v: { p: p.price / 100 }, k: { p: `price:delivery:${zone}` }, unit: "eur" };
      if (cD.length) { cD[0].eur = true; markCustom(delivery, cD); }
    }
    else if (zone === "manual") {
      delivery = line("delivery", "Transporta pakalpojumi", d.place ?? "", 1, "", 0, 0, why("delivery.manual", { place: d.place ?? "" }), -1, "price");
      ctx.assumptions.push({ key: "delivery", text: why("ask.delivery", { place: d.place ?? "" }) });
    }
  }
  const pTotal = positions.reduce((s, p) => s + p.total, 0);
  const dTotal = delivery?.sum ?? 0;
  const gross = pTotal + dTotal;
  const pct = input.orderDiscountPct ?? 0;
  const orderDiscount = pct ? Math.round((gross * pct) / 100) : 0;
  const total = gross - orderDiscount;
  const vat = vatInside(total, ctx.P.vatRate);
  const known = ctx.cost.reduce((s, r) => s + (r.sum ?? 0), 0);
  return {
    positions, extras: [],
    montage: { total: positions.reduce((s, p) => s + (p.montage?.sum ?? 0) * (p.multiply ? p.windows : 1), 0) },
    delivery,
    totals: { positions: pTotal, delivery: dTotal, gross, orderDiscountPct: pct, orderDiscount, total, vat, net: total - vat },
    assumptions: ctx.assumptions,
    cost: { rows: ctx.cost, known, unknownRows: ctx.cost.filter((r) => r.unitCost === null).length },
    doc: toDoc(positions, input, R, ctx.P.cost("hook")),
  };
}

// ------------------------------------------------------------------ → the editor document (builder's model)

const BLOCK_OF: Partial<Record<LineKind, keyof BlockInput["lines"]>> = { fabric: "fabric", work: "work", tape: "tape", hooks: "hooks", roman_fabric: "fabric", roman_work: "work" };

/** Positions for `EstimateDoc.positions`: every number explicit (qty / price / discount) so calcEstimate gives the same sums; `why` by line id. */
export function toDoc(results: SmartPositionResult[], input: SmartInput, R: Compiled = DEFAULT_COMPILED, hookCost: number | null = null): { positions: PositionInput[]; why: Record<string, string> } {
  const whyMap: Record<string, string> = {};
  const positions = results.map((r, pi) => {
    const src = input.positions[pi];
    const blocks: BlockInput[] = [];
    const extras: ExtraInput[] = [];
    const byItem = new Map<number, BlockInput>();
    const filled = new Set<string>();
    for (const l of r.lines) {
      const key = l.slot ?? BLOCK_OF[l.kind];
      if (key) {
        let b = byItem.get(l.item);
        if (!b) {
          const it = src.items[l.item];
          const role = it?.type === "curtain" ? (it.role ?? familyOf(it.fabric, R)?.role ?? "curtain") : null;
          const kind: BlockKind = it?.type === "roman" ? "roman" : role === "tulle" ? "tulle" : role === "blackout" ? "blackout" : "curtain";
          b = newBlock(kind, { fabric: it && "fabric" in it ? it.fabric : "", fold: it?.type === "curtain" ? (it.ratio ?? null) : null });
          for (const k of ["fabric", "work", "tape", "hooks"] as const) b.lines[k] = { ...b.lines[k], qty: 0, price: 0, discount: 0 } as LineInput;
          byItem.set(l.item, b);
          blocks.push(b);
        }
        const slot = `${b.id}:${key}`;
        if (!filled.has(slot)) {
          filled.add(slot);
          b.lines[key] = { ...b.lines[key], name: l.veids, qty: l.qty, price: l.price, discount: l.discountPct, cost: key === "hooks" ? hookCost : null, fx: l.fx ?? null } as LineInput;
          whyMap[slot] = l.why;
          continue;
        }
        // the block has one slot per line kind: a second line of the same kind (sewing of the 2nd, 3rd roman blind of one fabric)
        // becomes its own row of «Papildus», exactly as the sheet writes «Audums, Darbs, Darbs, Darbs» — nothing is merged or lost
      }
      {
        const e = newExtra({ name: l.name, variant: l.veids, qty: l.qty, unit: l.unit || "gab.", price: l.price, discount: l.discountPct, rail: l.kind === "rail", fx: l.fx ?? null,
          ...(l.supplier ? { supplier: l.supplier, cost: l.supplier.purchase } : {}) });
        // lining, the bottom fabric, the decorative tape of a curtain are lines of that curtain's block, not of «Карниз и монтаж»
        const as = l.kind === "lining" ? "lining" : l.kind === "bottom" ? "bottom" : l.kind === "trim" ? "trim" : null;
        const host = as ? byItem.get(l.item) : undefined;
        if (host && as) e.attach = { block: host.id, as };
        extras.push(e);
        whyMap[e.id] = l.why;
      }
    }
    const blindsOnly = !r.lines.some((l) => l.kind === "rail" || l.kind === "fabric");
    const o0 = src.openings[0];
    const p = newPosition({
      room: src.title ?? "", productType: r.title, windows: r.multiply ? r.windows : 1, width: o0?.width ?? null, height: o0?.height ?? null, cornice: null,
      blocks, extras, montage: { kind: r.montage ? (blindsOnly ? "blinds" : "curtain") : "none", price: r.montage?.sum ?? 0, ...(r.montage?.fx ? { fx: r.montage.fx } : {}) },
      note: !r.multiply && r.windows > 1 ? `Logu skaits: ${r.windows}` : "",
    });
    if (r.montage) whyMap[`${p.id}:montage`] = r.montage.why;
    return p;
  });
  return { positions, why: whyMap };
}
