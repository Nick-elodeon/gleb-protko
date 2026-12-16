/**
 * The formulas in force (latest version of each changed slot), cached in the process: a write here drops the cache at once, another
 * process (the worker) sees the change within CACHE_MS. Only the DB, no other estimate module (no import cycles).
 */
import { desc } from "drizzle-orm";
import { db, schema } from "../../db";
import { isSlot, SLOT, type FormulaSet } from "./registry";

export const CACHE_MS = 10_000;
let cache: { at: number; set: FormulaSet } | null = null;

/** Drop the cache (after a new version, a rollback, in tests). */
export function invalidateFormulas(): void {
  cache = null;
}

/** key → {text, version} of every slot changed since version 1 (a rollback to the seed text is version N with the seed's text: left out). */
export async function currentFormulas(now = Date.now()): Promise<FormulaSet> {
  if (cache && now - cache.at < CACHE_MS) return cache.set;
  const rows = await db().select({ key: schema.estimateFormulas.key, text: schema.estimateFormulas.text, version: schema.estimateFormulas.version })
    .from(schema.estimateFormulas).orderBy(schema.estimateFormulas.key, desc(schema.estimateFormulas.version));
  const set: FormulaSet = {};
  for (const r of rows) {
    if (set[r.key] || !isSlot(r.key)) continue;
    set[r.key] = { text: r.text, version: r.version };
  }
  // a slot brought back to its seed text is version 1 again for the engine (nothing to freeze)
  for (const [k, v] of Object.entries(set)) if (v.text.trim() === SLOT.get(k)?.seed) delete set[k];
  cache = { at: now, set };
  return set;
}

/** The rules with the formulas in force (absent when nothing was changed: the rules look exactly as before 16.12). */
export function withFormulas<R extends { formulas?: FormulaSet }>(rules: R, set: FormulaSet): R {
  const out = { ...rules };
  if (Object.keys(set).length) out.formulas = set; else delete out.formulas;
  return out;
}
