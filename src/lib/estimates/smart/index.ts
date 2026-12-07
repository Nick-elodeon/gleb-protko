/**
 * Smart estimate: what a person says per window («кухня, окно 2.40 × 2.60, тюль Yildiz 1:2, плотные Blek 24 на ленте 1:1.5, двойной
 * карниз KS белый, монтаж, доставка Юрмала») → the lines Gleb writes in Tame.xlsx, with the same numbers and a short «why» per line.
 * Pure (no DB, no AI): `suggestLines(input, catalog)`. The model, every rule and its evidence: office/smety/F-model.md.
 * Replay against the 299 real sheets: scripts/estimates-replay.ts.
 */
import { newBlock, newExtra, newPosition } from "../blank";
import type { BlockInput, BlockKind, CatalogItem, ExtraInput, LineInput, PositionInput } from "../types";
import {
  ALLOWANCE, BEND_PRICE, DROP_TOLERANCE, BLINDS, CONNECTOR_PRICE, DELIVERY, DROP_ALLOWANCE, FAMILIES, HOOK_COST, HOOK_PRICE, HOOKS_PER_M, LINING_PRICE, MONTAGE, PLACES,
  PROFILES, ROLE_DEFAULT, ROLE_PANELS, ROLE_PASSES, ROLE_RATIO, ROMAN_ALLOWANCE, ROMAN_CHAIN, ROMAN_HEIGHTS, ROMAN_MATRIX, ROMAN_SEWING, ROMAN_WIDTHS,
  RUNNERS_PER_M, TAPE_EXTRA_PER_PIECE, TAPE_PRICE, TKALNS_SELL, VAT_RATE, type Family, type Profile,
} from "./data";
import { why } from "./why";
import type {
  Assumption, BlindItem, CorniceItem, CostRow, CurtainItem, CurtainRole, LineKind, Opening, RomanItem, SmartInput, SmartLine, SmartPosition,
  SmartPositionResult, SmartResult,
} from "./types";

export * from "./types";
export { FAMILIES, PROFILES, BLINDS } from "./data";

// ------------------------------------------------------------------ numbers

/** Quantity without float noise (the sheet keeps 18.98, 50.7, 3.325 as typed). */
export const rq = (x: number) => Math.round(x * 1e6) / 1e6;
/** Round UP to a step (0.1 m: fabric is sold in 10 cm). Tolerates float noise: 6.9999999 → 7.0. */
export const ceilStep = (x: number, step: number) => rq(Math.ceil(rq(x / step) - 1e-9) * step);
/** Line sum in cents: qty × price × (1 − discount) — the sheet's `=H*I*(1-J)`, rounded to the cent once. */
export const lineSum = (qty: number, price: number, discountPct = 0) => Math.round(qty * price * (1 - discountPct / 100) + 1e-7);
/** Tax inside a VAT-inclusive amount (× 21/121). */
export const vatInside = (gross: number) => Math.round((gross * VAT_RATE) / (100 + VAT_RATE));
/** «3.38», «7», «0.06» — short number for «why». */
export const fmt = (x: number) => String(rq(Math.round(x * 1000) / 1000));
const eur = (cents: number) => fmt(cents / 100);
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------ lookups

export function familyOf(fabric: string): Family | null {
  const f = fold(fabric);
  return FAMILIES.find((x) => x.re.test(f)) ?? null;
}
export function profileOf(text: string): Profile {
  const f = fold(text);
  return PROFILES.find((p) => p.re.test(f)) ?? PROFILES.find((p) => p.key === "ks_white")!;
}

type Found = { item: CatalogItem; price: number | null; discountPct: number | null };
/** Catalog item by name or alias: exact, else the longest name the text starts with («Blek 24 col 12» → «Blek 24»). */
export function lookup(catalog: readonly CatalogItem[], kinds: readonly CatalogItem["kind"][], name: string): Found | null {
  const n = fold(name);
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
      if (n.startsWith(k) && (n.length === k.length || /[\s,]/.test(n[k.length])) && k.length > bestLen && k.length >= 3) { best = c; bestLen = k.length; }
    }
    if (bestLen === Infinity) break;
  }
  if (!best) return null;
  const d = typeof best.data?.discount === "number" ? (best.data.discount as number) : null;
  return { item: best, price: best.price, discountPct: d };
}

export type DeliveryZone = "riga" | "near" | "manual" | "none";
/** Delivery zone of a place («Юрмала» → near, «Rīga» → riga, «Sigulda» → manual). Near wins over Rīga («Pierīga»). */
export function zoneOf(place: string): DeliveryZone | null {
  const p = fold(place);
  if (!p) return null;
  const has = (list: string[]) => list.some((s) => p.includes(fold(s)));
  if (has(PLACES.none)) return "none";
  if (has(PLACES.near)) return "near";
  if (has(PLACES.riga)) return "riga";
  return "manual";
}

/** Roman mechanism sell price (cents) from the Tkalns 4 mm matrix: ceil(cell × 2.42); null outside the matrix. */
export function romanMechanism(width: number, height: number, chain: RomanItem["chain"] = null): { price: number; cell: number; col: number; band: number } | null {
  const ci = ROMAN_WIDTHS.findIndex((w) => width * 100 - 1.0 <= w + 1e-6);
  const ri = ROMAN_HEIGHTS.findIndex((h) => height * 100 - 0.5 <= h + 1e-6);
  if (ci < 0 || ri < 0) return null;
  const cell = ROMAN_MATRIX[ri][ci] + (chain ? ROMAN_CHAIN[chain] : 0);
  return { price: Math.ceil(rq(cell * TKALNS_SELL) - 1e-9) * 100, cell, col: ROMAN_WIDTHS[ci], band: ROMAN_HEIGHTS[ri] };
}

/** €/m² hint for a blind without a price (cents, whole euros), with the minimum seen. */
export function blindHint(type: BlindItem["blind"], width: number, height: number): { price: number; perM2: number; area: number; min: number } {
  const b = BLINDS[type] ?? BLINDS.other;
  const area = rq(width * height);
  const perM2 = (b.perM2.find(([lim]) => area <= lim) ?? b.perM2[b.perM2.length - 1])[1];
  return { price: Math.max(b.min, Math.round(area * perM2)) * 100, perM2, area, min: b.min };
}

// ------------------------------------------------------------------ the model

type Ctx = { catalog: readonly CatalogItem[]; assumptions: Assumption[]; pi: number; cost: CostRow[] };

const line = (kind: LineKind, name: string, veids: string, qty: number, unit: string, price: number, discountPct: number, w: string, item: number, needs?: SmartLine["needs"]): SmartLine => {
  const q = rq(qty);
  return { kind, name, veids, qty: q, unit, price, discountPct, sum: lineSum(q, price, discountPct), why: w, item, ...(needs ? { needs } : {}) };
};

const coveredOf = (pos: SmartPosition, idx?: number[]): Opening[] => {
  const all = pos.openings ?? [];
  const list = idx?.length ? idx.map((i) => all[i]).filter(Boolean) : all;
  return list.filter((o) => o && o.width > 0);
};

function fabricPrice(ctx: Ctx, name: string, fam: Family | null, over?: number, overDisc?: number): { price: number; discountPct: number; source: string; needs: boolean } {
  const found = lookup(ctx.catalog, ["fabric"], name);
  const price = over ?? found?.price ?? fam?.price ?? null;
  const discountPct = overDisc ?? found?.discountPct ?? fam?.discountPct ?? 0;
  const source = over !== undefined ? why("src.manual") : found?.price != null ? why("src.catalog", { name: found.item.name }) : fam?.price != null ? why("src.family") : "";
  return { price: price ?? 0, discountPct, source, needs: price === null };
}

/** Curtain / tulle / blackout / velvet: Audums, (Odere), Darbs, Lenta, Furnitūra. */
function curtainLines(it: CurtainItem, ii: number, pos: SmartPosition, ctx: Ctx): SmartLine[] {
  const ops = coveredOf(pos, it.openings);
  if (!ops.length) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noSize", { fabric: it.fabric }) }); return []; }
  const fam = familyOf(it.fabric);
  const role: CurtainRole = it.role ?? fam?.role ?? "curtain";
  const base = fam ?? ROLE_DEFAULT[role];
  const W = rq(ops.reduce((s, o) => s + o.width, 0));
  const nw = ops.length;
  const H = ops[0].height;
  const Hmax = Math.max(...ops.map((o) => o.height));
  const k = it.ratio ?? fam?.ratio ?? ROLE_RATIO[role];
  if (it.ratio === undefined && role !== "tulle" && !fam?.ratio) ctx.assumptions.push({ key: "ratio", position: ctx.pi, item: ii, text: why("ask.ratio", { fabric: it.fabric, k: fmt(k) }), options: [{ value: "1.5", label: "1:1.5" }, { value: "2", label: "1:2" }] });
  const panels = it.panels ?? ROLE_PANELS[role];
  if (it.panels === undefined) ctx.assumptions.push({ key: "panels", position: ctx.pi, item: ii, text: why(panels === 1 ? "ask.panels1" : "ask.panels2", { fabric: it.fabric }), options: [{ value: "1", label: why("opt.panel1") }, { value: "2", label: why("opt.panel2") }] });
  const passes = base.passes ?? ROLE_PASSES[role];
  const maxH = base.maxH;
  const cut: "width" | "height" = it.cut ?? (maxH === undefined || Hmax > maxH + 1e-9 ? "height" : "width");
  if (!it.cut && base.ambiguous && Hmax >= base.ambiguous[0] && Hmax <= base.ambiguous[1]) {
    ctx.assumptions.push({ key: "cut", position: ctx.pi, item: ii, text: why("ask.cut", { fabric: it.fabric, h: fmt(Hmax), cut: why(cut === "width" ? "opt.cutWidth" : "opt.cutHeight") }), options: [{ value: "width", label: why("opt.cutWidth") }, { value: "height", label: why("opt.cutHeight") }] });
  }
  const sumW = nw > 1 ? ops.map((o) => fmt(o.width)).join("+") : fmt(W);
  let A: number, L: number, edges: number, aWhy: string, lWhy: string;
  if (cut === "width") {
    const a = base.allowance ?? ((fam?.role ?? role) === "tulle" ? ALLOWANCE.tulle : ALLOWANCE.heavy);
    const raw = rq(W * k + a * nw);
    A = ceilStep(raw, 0.1);
    L = rq(A + TAPE_EXTRA_PER_PIECE * nw);
    edges = 2 * panels * nw;
    aWhy = why("fabric.width", { w: nw > 1 ? `(${sumW})` : sumW, k: fmt(k), a: fmt(a * nw), raw: fmt(raw), q: fmt(A), max: maxH ? fmt(maxH) : "", h: fmt(Hmax) });
    lWhy = why("tape.width", { a: fmt(A), add: fmt(TAPE_EXTRA_PER_PIECE * nw), q: fmt(L) });
  } else {
    const rw = base.dropWidth;
    // drops: gathered width ÷ drop width, up; a drop may gather a bit less (tolerance 0.2 drop: Deko 98/102, MV 35/57, Draper 23/28)
    const d = base.dropAllowance ?? DROP_ALLOWANCE;
    // typed metres → the drops they hold (so tape and sewing follow what the person wrote)
    const fromQty = it.fabricQty !== undefined && H > 0 ? Math.max(1, Math.round(it.fabricQty / (H + d))) : undefined;
    const n = it.drops ?? fromQty ?? Math.max(panels, Math.ceil(rq((W * k) / rw) - DROP_TOLERANCE - 1e-9));
    const rawA = rq((H + d) * n);
    A = base.ceilDrops ? ceilStep(rawA, 0.1) : rawA;
    L = rq(n * rw);
    edges = panels === 2 ? 4 * Math.ceil(n / 2) : 2 * n;
    aWhy = why("fabric.height", { h: fmt(H), d: fmt(d), n, w: sumW, k: fmt(k), rw: fmt(rw), q: fmt(A), why: maxH === undefined ? why("fabric.narrow", { rw: fmt(rw) }) : why("fabric.tall", { max: fmt(maxH) }) }) + (rawA !== A ? why("fabric.ceil", { raw: fmt(rawA) }) : "");
    lWhy = why("tape.height", { n, rw: fmt(rw), q: fmt(L) });
  }
  if (it.fabricQty !== undefined) { aWhy = why("src.manualQty", { auto: fmt(A) }); A = it.fabricQty; if (cut === "width") L = rq(A + TAPE_EXTRA_PER_PIECE * nw); }
  const lined = !!it.lining;
  const runM = it.workFrom === "fabric" ? A : L;
  const work0 = rq(H * edges + runM * passes);
  const work = lined ? rq(work0 * 2) : work0;
  const wWhy = why(it.workFrom === "fabric" ? "work.fabric" : "work", { h: fmt(H), e: edges, l: fmt(runM), p: passes, q: fmt(work0), edgesWhy: why(panels === 2 ? "work.pair" : "work.one", { nw }), passWhy: why(`work.passes${passes === 2 ? 2 : passes === 3 ? 3 : "N"}`, { p: passes }) }) + (lined ? why("work.lined", { q: fmt(work) }) : "");
  const hooks = rq(W * HOOKS_PER_M);
  const fp = fabricPrice(ctx, it.fabric, fam, it.price, it.discountPct);
  const tapeLabel = it.tape ?? (base.tape ? (base.tape.label.startsWith("1:") ? base.tape.label.replace(/^1:[\d.]+/, `1:${fmt(k)}`) : base.tape.label) : `1:${fmt(k)}`);
  const tapeFound = lookup(ctx.catalog, ["tape"], tapeLabel);
  const tapePrice = it.tapePrice ?? base.tape?.price ?? tapeFound?.price ?? TAPE_PRICE;
  const workPrice = it.workPrice ?? base.workPrice;
  const out: SmartLine[] = [
    line("fabric", "Audums", it.fabric, A, "m", fp.price, fp.discountPct, aWhy + (fp.discountPct ? why("disc.steady", { d: fmt(fp.discountPct) }) : "") + (fp.needs ? why("needs.price") : ""), ii, fp.needs ? "price" : undefined),
  ];
  if (lined) {
    const name = typeof it.lining === "string" ? it.lining : "BO";
    const lf = lookup(ctx.catalog, ["fabric"], name);
    out.push(line("lining", "Odere", name, A, "m", lf?.price ?? LINING_PRICE, 0, why("lining", { q: fmt(A) }), ii));
  }
  out.push(
    line("work", "Darbs", lined ? "šūšana ar oderi" : "", work, "m", workPrice, 0, wWhy, ii),
    line("tape", "Lenta", tapeLabel, L, "m", tapePrice, 0, lWhy, ii),
    line("hooks", "Furnitūra", "", hooks, "gab.", HOOK_PRICE, 0, why("hooks", { w: nw > 1 ? `(${sumW})` : sumW, q: fmt(hooks) }), ii),
  );
  ctx.cost.push({ name: "Furnitūra", qty: hooks, unitCost: HOOK_COST, sum: lineSum(hooks, HOOK_COST), why: why("cost.hooks") });
  ctx.cost.push({ name: `Audums ${it.fabric}`, qty: A, unitCost: null, sum: null, why: why("cost.unknown") });
  return out;
}

/** Roman blind: Audums (W + 0.35 per blind), (Odere), Darbs «Rom.žal.šūšana» W×H m², Paceļamā sistēma per blind. */
function romanLines(it: RomanItem, ii: number, pos: SmartPosition, ctx: Ctx): { lines: SmartLine[]; pieces: number } {
  const ops = coveredOf(pos, it.openings);
  if (!ops.length) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noSize", { fabric: it.fabric }) }); return { lines: [], pieces: 0 }; }
  const fam = familyOf(it.fabric);
  const rawA = rq(ops.reduce((s, o) => s + o.width + ROMAN_ALLOWANCE, 0));
  const A = ceilStep(rawA, 0.05);
  const lined = !!it.lining;
  const fp = fabricPrice(ctx, it.fabric, fam, it.price, it.discountPct);
  const out: SmartLine[] = [line("roman_fabric", "Audums", it.fabric, A, "m", fp.price, fp.discountPct, why("roman.fabric", { w: ops.map((o) => fmt(o.width)).join(", "), a: fmt(ROMAN_ALLOWANCE), raw: fmt(rawA), q: fmt(A) }) + (fp.needs ? why("needs.price") : ""), ii, fp.needs ? "price" : undefined)];
  if (lined) {
    const name = typeof it.lining === "string" ? it.lining : "BO";
    const lf = lookup(ctx.catalog, ["fabric"], name);
    out.push(line("lining", "Odere", name, A, "m", lf?.price ?? LINING_PRICE, 0, why("lining", { q: fmt(A) }), ii));
  }
  const rate = it.sewingRate ?? ROMAN_SEWING;
  if (it.sewingRate === undefined) ctx.assumptions.push({ key: "roman_rate", position: ctx.pi, item: ii, text: why("ask.romanRate"), options: [{ value: "2750", label: "27.5 €" }, { value: "2850", label: "28.5 €" }, { value: "3000", label: "30 €" }, { value: "3500", label: "35 €" }] });
  // one sewing line per blind, as the sheet writes them («Audums, Darbs, Darbs, Darbs»)
  for (const o of ops) {
    const a = rq(o.width * o.height);
    out.push(line("roman_work", "Darbs", lined ? "dubultā Rom.ž.š." : "Rom.žal.šūšana", lined ? rq(a * 2) : a, "m²", rate, 0, why("roman.work", { s: `${fmt(o.width)}×${fmt(o.height)}`, q: fmt(a) }) + (lined ? why("work.lined", { q: fmt(a * 2) }) : ""), ii));
  }
  if (it.mechanism !== false) {
    for (const o of ops) {
      const m = it.mechanismPrice !== undefined ? null : romanMechanism(o.width, o.height, it.chain ?? null);
      const veids = `${o.width.toFixed(2)}X${o.height.toFixed(2)}`;
      if (it.mechanismPrice !== undefined) out.push(line("mechanism", "Paceļamā sistēma", veids, 1, "gab.", it.mechanismPrice, 0, why("src.manual"), ii));
      else if (!m) out.push(line("mechanism", "Paceļamā sistēma", veids, 1, "gab.", 0, 0, why("roman.outside"), ii, "price"));
      else {
        out.push(line("mechanism", "Paceļamā sistēma", veids, 1, "gab.", m.price, 0, why("roman.mech", { col: m.col, band: m.band, cell: fmt(m.cell), q: eur(m.price) }) + (o.height > 2.5 ? why("roman.tall") : ""), ii, o.height > 2.5 ? "price" : undefined));
        ctx.cost.push({ name: `Paceļamā sistēma ${veids}`, qty: 1, unitCost: Math.round(m.cell * 100), sum: Math.round(m.cell * 100), why: why("cost.tkalns") });
      }
    }
  }
  return { lines: out, pieces: ops.length };
}

function blindLines(it: BlindItem, ii: number, pos: SmartPosition, ctx: Ctx): { lines: SmartLine[]; pieces: number } {
  const b = BLINDS[it.blind] ?? BLINDS.other;
  const ops = coveredOf(pos, it.openings);
  const disc = it.discountPct ?? 0;
  if (it.qty !== undefined || ops.length <= 1 || it.price !== undefined) {
    const qty = it.qty ?? Math.max(1, ops.length);
    if (it.price !== undefined) return { lines: [line("blind", b.name, it.veids ?? "", qty, "gab.", it.price, disc, why("blind.manual", { n: qty }), ii)], pieces: qty };
    const o = ops[0];
    const h = o ? blindHint(it.blind, o.width, o.height) : null;
    return { lines: [line("blind", b.name, it.veids ?? "", qty, "gab.", h?.price ?? 0, disc, h ? why("blind.hint", { s: `${fmt(o.width)}×${fmt(o.height)}`, area: fmt(h.area), r: h.perM2, min: h.min, q: eur(h.price) }) : why("needs.price"), ii, "price")], pieces: qty };
  }
  // one line per opening (different sizes → different prices, as Gleb writes them)
  return {
    lines: ops.map((o) => { const h = blindHint(it.blind, o.width, o.height); return line("blind", b.name, it.veids ?? "", 1, "gab.", h.price, disc, why("blind.hint", { s: `${fmt(o.width)}×${fmt(o.height)}`, area: fmt(h.area), r: h.perM2, min: h.min, q: eur(h.price) }), ii, "price"); }),
    pieces: ops.length,
  };
}

function corniceLines(it: CorniceItem, ii: number, pos: SmartPosition, ctx: Ctx): { lines: SmartLine[]; railM: number } {
  const ops = coveredOf(pos, it.openings);
  const L = rq(it.length ?? ops.reduce((s, o) => s + o.width, 0));
  if (!L) { ctx.assumptions.push({ key: "no_size", position: ctx.pi, item: ii, text: why("ask.noCornice") }); return { lines: [], railM: 0 }; }
  const pr = profileOf(it.profile);
  const curtains = pos.items.filter((x): x is CurtainItem => x.type === "curtain");
  const autoRows: 1 | 2 = curtains.length >= 2 ? 2 : 1;
  const rows = it.rows ?? autoRows;
  const railM = rq(L * rows);
  const price = it.price ?? pr.price;
  const out: SmartLine[] = [line("rail", rows === 2 ? "Sliedes" : "Sliede", pr.veids, railM, "m", price, it.discountPct ?? 0, why(rows === 2 ? "rail.two" : "rail.one", { l: fmt(L), q: fmt(railM), p: eur(price) }), ii)];
  if (pr.cost) ctx.cost.push({ name: `Sliede ${pr.veids}`, qty: railM, unitCost: pr.cost, sum: lineSum(railM, pr.cost), why: why("cost.tkalns") });
  else ctx.cost.push({ name: `Sliede ${pr.veids}`, qty: railM, unitCost: null, sum: null, why: why("cost.unknown") });
  if (it.brackets !== false && (pr.bracket || (it.brackets && it.brackets.price !== undefined))) {
    const auto = Math.max(2, Math.round(L * 2));
    const qty = (it.brackets && it.brackets.qty) ?? auto;
    const bv = (it.brackets && it.brackets.veids) ?? pr.bracket?.veids ?? "";
    const bp = (it.brackets && it.brackets.price) ?? pr.bracket?.price ?? 0;
    const given = !!(it.brackets && it.brackets.qty !== undefined);
    out.push(line("bracket", "Kronšteini", bv, qty, "gab.", bp, 0, given ? why("src.manual") : why("bracket", { l: fmt(L), q: qty }), ii, given ? undefined : "choice"));
    if (!given) ctx.assumptions.push({ key: "brackets", position: ctx.pi, item: ii, text: why("ask.brackets", { l: fmt(L), q: qty }) });
  }
  if (it.runners) out.push(line("runners", "Aukla", "ar slīdposmiem", railM, "m", RUNNERS_PER_M, 0, why("runners", { q: fmt(railM) }), ii));
  if (it.bends) out.push(line("bend", "Liekums", "", it.bends, "gab.", BEND_PRICE, 0, why("bend"), ii));
  if (it.connectors) out.push(line("connector", "Savienojums", "", it.connectors, "gab.", CONNECTOR_PRICE, 0, why("connector"), ii));
  return { lines: out, railM };
}

const PRODUCT = { curtains: "Aizkari", blinds: "Žalūzijas", both: "Aizkari, žalūzijas", roman: "Romiešu aizkari" } as const;

function position(pos: SmartPosition, pi: number, input: SmartInput, ctx: Ctx): SmartPositionResult {
  ctx.pi = pi;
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
      const per = m.perBlindEur !== undefined ? Math.round(m.perBlindEur * 100) : MONTAGE.perBlind;
      if (per < MONTAGE.perBlindMin && pieces) ctx.assumptions.push({ key: "montage_min", position: pi, text: why("ask.montageMin", { p: eur(per) }) });
      const curtainW = rq(pos.items.filter((x): x is CurtainItem => x.type === "curtain").reduce((s, c) => Math.max(s, coveredOf(pos, c.openings).reduce((a, o) => a + o.width, 0)), 0));
      const parts: string[] = [];
      let sum = 0;
      if (railM) { sum += lineSum(railM, MONTAGE.perRailM); parts.push(why("montage.rail", { m: fmt(railM) })); }
      else if (curtainW && m.existingCornice) { sum += lineSum(curtainW, MONTAGE.existingPerM); parts.push(why("montage.existing", { m: fmt(curtainW) })); }
      else if (curtainW) ctx.assumptions.push({ key: "montage_curtains", position: pi, text: why("ask.montageCurtains", { m: fmt(curtainW) }), options: [{ value: "existing", label: why("opt.existing") }, { value: "none", label: why("opt.noMontage") }] });
      if (pieces) { sum += pieces * per; parts.push(why("montage.blinds", { n: pieces, p: eur(per) })); }
      if (m.addEur) { sum += Math.round(m.addEur * 100); parts.push(why("montage.add", { p: fmt(m.addEur) })); }
      if (sum) montage = line("montage", "Montāžas maksa", "", 1, "", sum, 0, parts.join(" + ") + ` = ${eur(sum)} €`, -1);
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

/** The whole estimate: positions, montage, delivery, discount, PVN, cost section and the editor document. */
export function suggestLines(input: SmartInput, catalog: readonly CatalogItem[] = []): SmartResult {
  const ctx: Ctx = { catalog, assumptions: [], pi: 0, cost: [] };
  const positions = input.positions.map((p, i) => position(p, i, input, ctx));
  // Delivery (D17 «Transporta pakalpojumi»)
  let delivery: SmartLine | null = null;
  const d = input.delivery;
  if (d) {
    const zone: DeliveryZone = d.zone ?? (d.place ? zoneOf(d.place) ?? "manual" : "riga");
    if (d.price !== undefined) delivery = line("delivery", "Transporta pakalpojumi", d.place ?? "", 1, "", d.price, 0, why("src.manual"), -1);
    else if (zone === "riga" || zone === "near") delivery = line("delivery", "Transporta pakalpojumi", d.place ?? "", 1, "", DELIVERY[zone], 0, why(zone === "riga" ? "delivery.riga" : "delivery.near", { place: d.place ?? "" }), -1);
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
  const vat = vatInside(total);
  const known = ctx.cost.reduce((s, r) => s + (r.sum ?? 0), 0);
  return {
    positions, extras: [],
    montage: { total: positions.reduce((s, p) => s + (p.montage?.sum ?? 0) * (p.multiply ? p.windows : 1), 0) },
    delivery,
    totals: { positions: pTotal, delivery: dTotal, gross, orderDiscountPct: pct, orderDiscount, total, vat, net: total - vat },
    assumptions: ctx.assumptions,
    cost: { rows: ctx.cost, known, unknownRows: ctx.cost.filter((r) => r.unitCost === null).length },
    doc: toDoc(positions, input),
  };
}

// ------------------------------------------------------------------ → the editor document (builder's model)

const BLOCK_OF: Partial<Record<LineKind, keyof BlockInput["lines"]>> = { fabric: "fabric", work: "work", tape: "tape", hooks: "hooks", roman_fabric: "fabric", roman_work: "work" };

/** Positions for `EstimateDoc.positions`: every number explicit (qty / price / discount) so calcEstimate gives the same sums; `why` by line id. */
export function toDoc(results: SmartPositionResult[], input: SmartInput): { positions: PositionInput[]; why: Record<string, string> } {
  const whyMap: Record<string, string> = {};
  const positions = results.map((r, pi) => {
    const src = input.positions[pi];
    const blocks: BlockInput[] = [];
    const extras: ExtraInput[] = [];
    const byItem = new Map<number, BlockInput>();
    for (const l of r.lines) {
      const key = BLOCK_OF[l.kind];
      if (key) {
        let b = byItem.get(l.item);
        if (!b) {
          const it = src.items[l.item];
          const role = it?.type === "curtain" ? (it.role ?? familyOf(it.fabric)?.role ?? "curtain") : null;
          const kind: BlockKind = it?.type === "roman" ? "roman" : role === "tulle" ? "tulle" : role === "blackout" ? "blackout" : "curtain";
          b = newBlock(kind, { fabric: it && "fabric" in it ? it.fabric : "", fold: it?.type === "curtain" ? (it.ratio ?? null) : null });
          for (const k of ["fabric", "work", "tape", "hooks"] as const) b.lines[k] = { ...b.lines[k], qty: 0, price: 0, discount: 0 } as LineInput;
          byItem.set(l.item, b);
          blocks.push(b);
        }
        b.lines[key] = { name: l.veids, qty: l.qty, price: l.price, discount: l.discountPct, cost: key === "hooks" ? HOOK_COST : null } as LineInput;
        whyMap[`${b.id}:${key}`] = l.why;
      } else {
        const e = newExtra({ name: l.name, variant: l.veids, qty: l.qty, unit: l.unit || "gab.", price: l.price, discount: l.discountPct, rail: l.kind === "rail" });
        extras.push(e);
        whyMap[e.id] = l.why;
      }
    }
    const blindsOnly = !r.lines.some((l) => l.kind === "rail" || l.kind === "fabric");
    const o0 = src.openings[0];
    const p = newPosition({
      room: src.title ?? "", productType: r.title, windows: r.multiply ? r.windows : 1, width: o0?.width ?? null, height: o0?.height ?? null, cornice: null,
      blocks, extras, montage: { kind: r.montage ? (blindsOnly ? "blinds" : "curtain") : "none", price: r.montage?.sum ?? 0 },
      note: !r.multiply && r.windows > 1 ? `Logu skaits: ${r.windows}` : "",
    });
    if (r.montage) whyMap[`${p.id}:montage`] = r.montage.why;
    return p;
  });
  return { positions, why: whyMap };
}
