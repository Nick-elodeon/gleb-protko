/**
 * Blinds of a description priced from the suppliers (owner 15.12, смета №433). For every blind item that carries the fabric /
 * colour the text said (`fabric`, see src/lib/estimates/blinds.ts) and has no supplier link yet:
 *  1. the catalogs of all connected suppliers (supplier_products) → the products of that kind with that colour (match.ts): one
 *     default (the system named / chosen → HomeStory's usual one → the cheapest), the other colours and systems as questions;
 *  2. the price of that product for the window's size with the colour chosen — never without a colour — through `price()`
 *     (live → 12 h cache → saved → snapshot, the source kept); sell = the supplier's formula (purchase × 1.21 × 2, stored rules);
 *  3. the item gets exactly what the dialog «Цена от поставщика» puts on a line (name by kind, «Veids», price, the link with the
 *     choices, size, purchase, source and ƒ), so the person opens the same dialog to change the system or the colour.
 * Nothing is ever ordered: only the supplier's price calculator is asked (read-only).
 */
import { isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { SupplierId } from "@/lib/db/schema/suppliers";
import type { BlindAsk, BlindItem, SmartPosition } from "../estimates/smart/types";
import type { EstimateRules, SupplierLink } from "../estimates/types";
import { isFormulaSupplier, sellBy, supplierRulesFor } from "./formula";
import { formulasOf } from "../estimates/formulas/registry";
import { supplierName } from "./line";
import { choicesOf, colourLabel, matchBlind, type BlindCandidate, type CatalogRow } from "./match";
import { price } from "./price";
import type { PriceAnswer } from "./types";

export type PriceFn = (s: SupplierId, key: string, choices: Record<string, string>, wM: number, hM: number) => Promise<PriceAnswer & { choices: Record<string, string> }>;

/** Every product of every connected supplier's catalog (not removed). */
export async function catalogRows(): Promise<CatalogRow[]> {
  const P = schema.supplierProducts;
  return db().select({ supplier: P.supplier, key: P.key, kind: P.kind, path: P.path, title: P.title, config: P.config, snapshot: P.snapshot, snapshotAt: P.snapshotAt, syncedAt: P.syncedAt }).from(P).where(isNull(P.removedAt));
}

const label = (c: BlindCandidate) => `${supplierName(c.supplier)} ${c.title}`.slice(0, 80);

/** The sell price of a supplier's purchase by the estimate's rules: each supplier its OWN formula (rules.zaluzi / rules.dextera, 15.12). */
export function supplierSell(s: string, purchase: number, rules: EstimateRules) {
  const r = supplierRulesFor(rules, s);
  return sellBy(purchase, r, isFormulaSupplier(s) ? s : "zaluzi", formulasOf(rules));
}

/**
 * Looks up and prices the blinds of these positions in place (items with `fabric` and no `supplier`). `rows` / `priceFn` — for tests
 * and batch use; by default the catalog is read once and priced through `price()`.
 */
export async function resolveBlinds(positions: SmartPosition[], o: { rules: EstimateRules; rows?: readonly CatalogRow[]; priceFn?: PriceFn }): Promise<void> {
  const todo = positions.flatMap((p) => p.items.filter((i): i is BlindItem => i.type === "blind" && i.fabric !== undefined && !i.supplier).map((it) => ({ p, it })));
  if (!todo.length) return;
  const rows = o.rows ?? await catalogRows();
  const ask = o.priceFn ?? price;
  for (const { p, it } of todo) {
    const op = p.openings[0];
    const fabric = (it.fabric ?? "").trim();
    const m = matchBlind(rows, it.blind, [fabric, it.systemSaid ?? ""].join(" "), { prefer: it.system ?? null, w: op?.width ?? null, h: op?.height ?? null });
    const res: BlindAsk = { status: m.status, query: fabric, ...(m.colours.length ? { colours: m.colours.slice(0, 6) } : {}), ...(m.systems.length ? { systems: m.systems.slice(0, 6).map((c) => ({ value: `${c.supplier}:${c.key}`.slice(0, 40), label: label(c) })) } : {}) };
    it.match = res;
    const c = m.chosen;
    if (!c) continue;
    const colour = colourLabel(c.colour.text);
    res.taken = `${label(c)}, ${colour}`;
    if (!op) { res.status = "no_size"; continue; }
    let a: Awaited<ReturnType<PriceFn>>;
    try { a = await ask(c.supplier as SupplierId, c.key, choicesOf(c), op.width, op.height); } catch { res.status = "no_price"; continue; }
    if (!a.allowed) { res.status = "not_allowed"; continue; }
    if (a.purchase === null) { res.status = "no_price"; continue; }
    const { sell, fx } = supplierSell(c.supplier, a.purchase, o.rules);
    const link: SupplierLink = {
      supplier: c.supplier as SupplierLink["supplier"], product: c.key, title: c.path.join(" · ").slice(0, 240), choices: a.choices, choiceText: colour.slice(0, 300),
      w: op.width, h: op.height, purchase: a.purchase, list: a.list ?? null, source: a.source, at: a.at, fx,
    };
    it.supplier = link;
    it.price = sell;
    it.veids = `${c.title}, ${colour}`.slice(0, 160);
  }
}

/**
 * The window size was changed in the editor (owner 15.12, смета №437): a blind linked to a supplier and priced FOR THE WINDOW'S SIZE
 * (its link size = the opening it covered before) is asked again for the new size — the line takes the new price, the link its new
 * size / source / formula. A link with a size of its own (typed in the dialog), a price typed by hand over the supplier's, and a
 * size the supplier refuses stay as they were (the last one gets the question «size not produced»). In place, like `resolveBlinds`.
 * `before` — the openings as they were stored when the lines were computed.
 */
export async function repriceBlinds(input: SmartPosition, before: readonly { width: number; height: number }[], o: { rules: EstimateRules; priceFn?: PriceFn }): Promise<number> {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.0005;
  let n = 0;
  for (const it of input.items) {
    if (it.type !== "blind" || !it.supplier) continue;
    const s = it.supplier;
    const idx = it.openings?.[0] ?? 0;
    const now = input.openings[idx], was = before[idx];
    if (!now || !was || (near(now.width, was.width) && near(now.height, was.height))) continue;
    // a size of its own stays (typed in the dialog); a link left behind by a size the supplier refused still follows the window
    const refused = it.match?.status === "not_allowed" || it.match?.status === "no_price";
    if (!refused && (!near(s.w, was.width) || !near(s.h, was.height))) continue;
    if (near(s.w, now.width) && near(s.h, now.height)) continue;
    if (s.supplier === "anwis") {
      const { anwisListPrice, anwisList } = await import("./anwis/pricelist");
      const { anwisPurchase, anwisRulesOf, anwisSellBy } = await import("./anwis/formula");
      const F = formulasOf(o.rules);
      const r = anwisRulesOf(o.rules.anwis);
      const a = anwisListPrice(s.product, s.choices, Math.round(now.width * 1000), Math.round(now.height * 1000));
      if (typeof it.price === "number" && s.list != null && it.price !== anwisSellBy(s.list, r, F).sell) continue; // a price typed by hand
      if (!a.allowed || a.list === null) { it.match = { status: "not_allowed", query: it.fabric ?? "", taken: s.title }; continue; }
      const l = anwisList();
      const sold = anwisSellBy(a.list, r, F);
      it.supplier = { ...s, w: now.width, h: now.height, purchase: anwisPurchase(a.list, r), list: a.list, source: "pricelist", at: l.validFrom, edition: l.edition, fx: sold.fx };
      it.price = sold.sell;
      delete it.match; n++;
      continue;
    }
    if (typeof it.price === "number" && s.purchase !== null && it.price !== supplierSell(s.supplier, s.purchase, o.rules).sell) continue; // a price typed by hand
    let a: Awaited<ReturnType<PriceFn>>;
    try { a = await (o.priceFn ?? price)(s.supplier as SupplierId, s.product, s.choices, now.width, now.height); } catch { it.match = { status: "no_price", query: it.fabric ?? "", taken: s.title }; continue; }
    if (!a.allowed) { it.match = { status: "not_allowed", query: it.fabric ?? "", taken: s.title }; continue; }
    if (a.purchase === null) { it.match = { status: "no_price", query: it.fabric ?? "", taken: s.title }; continue; }
    const { sell, fx } = supplierSell(s.supplier, a.purchase, o.rules);
    it.supplier = { ...s, w: now.width, h: now.height, purchase: a.purchase, list: a.list ?? null, source: a.source, at: a.at, choices: a.choices, fx };
    it.price = sell;
    delete it.match; n++;
  }
  return n;
}
