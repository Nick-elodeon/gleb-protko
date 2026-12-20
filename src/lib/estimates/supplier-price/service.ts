/**
 * Supplier prices on the database (owner 18.12): the seed of supplier price lists, the supplier's price rule («закупка × 3» for all its
 * rows at once, with a «было → стало» preview), a formula of one row, «вернуть расчёт». Saved estimates keep their snapshots: nothing here
 * changes them (new estimates take the new prices). The rule of a supplier is a row of estimate_rules (key `supplier:{key}`).
 */
import { and, eq, like, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import { HttpError } from "@/lib/auth";
import { t } from "@/i18n";
import { DEFAULT_SUPPLIER_RULE, formulaFor, formulaProblem, planSupplier, priceRow, sellData, type PlanRow, type SupplierRule } from "./price";
import { SUPPLIER_SEEDS, supplierRows } from "./seed";

const KEY = "supplier:";
const ruleOf = (v: unknown, fallback: SupplierRule = DEFAULT_SUPPLIER_RULE): SupplierRule => {
  const o = (v ?? {}) as Partial<SupplierRule>;
  return { text: typeof o.text === "string" && o.text.trim() ? o.text : fallback.text, coef: typeof o.coef === "number" && o.coef > 0 ? o.coef : fallback.coef, ...(typeof o.label === "string" ? { label: o.label } : {}) };
};

export const SUPPLIER_SEED_VERSION = SUPPLIER_SEEDS.map((f) => `${f.supplier}-${f.version}-${f.rows.length}`).join(",");

export async function loadSupplierRules(): Promise<Record<string, SupplierRule>> {
  const rows = await db().select().from(schema.estimateRules).where(like(schema.estimateRules.key, `${KEY}%`));
  return Object.fromEntries(rows.map((r) => [r.key.slice(KEY.length), ruleOf(r.rules)]));
}

/**
 * Insert the rows of every supplier file that are not in the catalog yet (by stable code; existing rows — a person's too — are never
 * touched), and the supplier's rule once. Idempotent. Returns the number of inserted rows.
 */
export async function ensureSupplierSeeds(): Promise<number> {
  let n = 0;
  for (const f of SUPPLIER_SEEDS) {
    // rule === null: no sell rule yet (the owner sets it in the catalog); otherwise «закупка × коэффициент» (3 unless the file says)
    if (f.rule !== null) await db().insert(schema.estimateRules).values({ key: KEY + f.supplier, rules: { ...DEFAULT_SUPPLIER_RULE, coef: f.rule?.coef ?? DEFAULT_SUPPLIER_RULE.coef, label: f.label }, note: `supplier seed ${f.version}` }).onConflictDoNothing({ target: schema.estimateRules.key });
    const [stored] = await db().select().from(schema.estimateRules).where(eq(schema.estimateRules.key, KEY + f.supplier));
    const rule = stored ? ruleOf(stored.rules) : null;
    const rows = supplierRows(f).map((r) => {
      const p = rule ? priceRow(r.data, null, rule.text, rule.coef) : null;
      const buy = (r.data.cutBuyCents ?? r.data.rollBuyCents) as number | null;
      // a hand sell price of the file (r.sellCents) wins over the rule; no rule and no hand price = the row has no sell price yet
      return { kind: r.kind, code: r.code, name: r.name, unit: r.unit, priceCents: r.sellCents ?? p?.price ?? null, costCents: buy, data: { ...r.data, ...(p && r.sellCents === undefined ? sellData(p) : {}) }, sort: r.sort, origin: "seed" };
    });
    for (let k = 0; k < rows.length; k += 200) {
      const ins = await db().insert(schema.estimateCatalog).values(rows.slice(k, k + 200)).onConflictDoNothing({ target: schema.estimateCatalog.code }).returning({ id: schema.estimateCatalog.id });
      n += ins.length;
    }
  }
  return n;
}

type Row = typeof schema.estimateCatalog.$inferSelect;
const planInput = (r: Row) => ({ id: r.id, name: r.name, price: r.priceCents, cost: r.costCents, data: r.data });

async function rowsOf(supplier: string): Promise<Row[]> {
  return db().select().from(schema.estimateCatalog).where(and(sql`${schema.estimateCatalog.data}->>'supplier' = ${supplier}`, eq(schema.estimateCatalog.active, true)));
}

function checkRule(rule: SupplierRule) {
  if (formulaProblem(rule.text)) throw new HttpError(422, t("estsup.badFormula"));
  if (!(rule.coef > 0 && rule.coef <= 100)) throw new HttpError(422, t("estsup.badCoef"));
}

export type SupplierPreview = { rows: PlanRow[]; change: number; keep: number };
const summary = (rows: PlanRow[]): SupplierPreview => ({ rows, change: rows.filter((r) => r.state === "change").length, keep: rows.filter((r) => r.state === "manual" || r.state === "ownFormula").length });

/** «Было → стало» of a supplier rule (nothing is saved). */
export async function previewSupplier(supplier: string, rule: SupplierRule): Promise<SupplierPreview> {
  checkRule(rule);
  return summary(planSupplier((await rowsOf(supplier)).map(planInput), supplier, rule));
}

/** Save the supplier's rule and recalculate its rows: hand prices and rows with their own formula stay as they are. */
export async function applySupplier(supplier: string, rule: SupplierRule, who: string): Promise<SupplierPreview> {
  checkRule(rule);
  const rows = await rowsOf(supplier);
  if (!rows.length) throw new HttpError(404, t("estimates.api.notFound"));
  const plan = planSupplier(rows.map(planInput), supplier, rule);
  const byId = new Map(rows.map((r) => [r.id, r]));
  await db().insert(schema.estimateRules).values({ key: KEY + supplier, rules: rule, note: `supplier rule: ${who}` })
    .onConflictDoUpdate({ target: schema.estimateRules.key, set: { rules: rule, note: `supplier rule: ${who}`, updatedAt: new Date() } });
  for (const p of plan) {
    if (p.state !== "change") continue;
    const r = byId.get(p.id)!;
    const pr = priceRow(r.data, r.costCents, rule.text, rule.coef);
    await db().update(schema.estimateCatalog).set({ priceCents: pr.price, data: { ...r.data, ...sellData(pr) }, updatedAt: new Date() }).where(eq(schema.estimateCatalog.id, r.id));
  }
  return summary(plan);
}

/** The formula of one row (null = back to its supplier's rule): the price is recalculated at once. */
export async function setRowFormula(id: string, text: string | null): Promise<void> {
  const [cur] = await db().select().from(schema.estimateCatalog).where(eq(schema.estimateCatalog.id, id));
  if (!cur) throw new HttpError(404, t("estimates.api.notFound"));
  const clean = text?.trim() || null;
  if (clean && formulaProblem(clean)) throw new HttpError(422, t("estsup.badFormula"));
  const { priceFormula: _f, priceManual: _m, ...rest } = cur.data as Record<string, unknown>; void _f; void _m;
  await writeRow(cur, { ...rest, ...(clean ? { priceFormula: clean } : {}) });
}

/** «Вернуть расчёт»: a hand price goes, the price is the formula's again. */
export async function resetRowPrice(id: string): Promise<void> {
  const [cur] = await db().select().from(schema.estimateCatalog).where(eq(schema.estimateCatalog.id, id));
  if (!cur) throw new HttpError(404, t("estimates.api.notFound"));
  const { priceManual: _m, ...rest } = cur.data as Record<string, unknown>; void _m;
  await writeRow(cur, rest);
}

async function writeRow(cur: Row, data: Record<string, unknown>): Promise<void> {
  const rules = await loadSupplierRules();
  const f = formulaFor(data, rules);
  const set: Partial<typeof schema.estimateCatalog.$inferInsert> = { data, origin: "manual", updatedAt: new Date() };
  if (f) {
    const p = priceRow(data, cur.costCents, f.text, f.coef);
    if (p.price === null) throw new HttpError(422, t("estsup.badFormula"));
    set.priceCents = p.price;
    set.data = { ...data, ...sellData(p) };
  }
  await db().update(schema.estimateCatalog).set(set).where(eq(schema.estimateCatalog.id, cur.id));
}

/** The supplier's roll / cut purchase price of a row was edited: the sell prices follow (unless the sell price was typed by hand). */
export async function setRowBuy(id: string, buy: { roll?: number | null; cut?: number | null }): Promise<void> {
  const [cur] = await db().select().from(schema.estimateCatalog).where(eq(schema.estimateCatalog.id, id));
  if (!cur) throw new HttpError(404, t("estimates.api.notFound"));
  const data: Record<string, unknown> = { ...cur.data };
  if (buy.roll !== undefined) data.rollBuyCents = buy.roll;
  if (buy.cut !== undefined) data.cutBuyCents = buy.cut;
  const roll = (data.rollBuyCents as number | null | undefined) ?? null, cut = (data.cutBuyCents as number | null | undefined) ?? null;
  const set: Partial<typeof schema.estimateCatalog.$inferInsert> = { data, costCents: cut ?? roll, origin: "manual", updatedAt: new Date() };
  const f = formulaFor(data, await loadSupplierRules());
  if (f) {
    const p = priceRow(data, cut ?? roll, f.text, f.coef);
    set.data = { ...data, ...sellData(p) };
    if (data.priceManual !== true && p.price !== null) set.priceCents = p.price;
  }
  await db().update(schema.estimateCatalog).set(set).where(eq(schema.estimateCatalog.id, id));
}
