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
import { isFormulaSupplier, sellCents, supplierFx, supplierRulesFor } from "./formula";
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
  return { sell: sellCents(purchase, r), fx: supplierFx(purchase, r, isFormulaSupplier(s) ? s : "zaluzi") };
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
