/**
 * A formula change on ONE estimate («Только эта смета», and the estimate the assistant was asked on): its frozen rules take the
 * formula, every position from the smart fill is recalculated keeping every hand edit (mergeHandEdits through refillPosition) —
 * typed numbers, prices, names, formulas and rows added by hand are never touched.
 */
import type { CatalogItem, EstimateDoc, EstimateRules } from "../types";
import { refillPosition, smartPositionOf } from "../fill";

/** The document recalculated with `rules` (its formulas), hand edits kept. Pure. */
export function refillAll(doc: EstimateDoc, rules: EstimateRules, catalog: readonly CatalogItem[]): EstimateDoc {
  const d = structuredClone(doc);
  d.positions = d.positions.map((p) => (p.smart?.input ? refillPosition(p, smartPositionOf(p), rules, catalog, d.montageMode === "with").position : p));
  return d;
}

/** Save the estimate with the formula in its frozen rules (version as given: the new registry version, or 0 for «только эта смета»). */
export async function applyToEstimate(id: string, rev: number, key: string, text: string, version: number) {
  const { getEstimate, loadCatalog, rulesFor, saveEstimate, StaleEstimate } = await import("../service");
  const e = await getEstimate(id);
  if (e.rev !== rev) throw new StaleEstimate(e);
  const own = await rulesFor(e);
  const rules: EstimateRules = { ...own, formulas: { ...(own.formulas ?? {}), [key]: { text, version } } };
  const doc = refillAll(e.doc, rules, await loadCatalog());
  return saveEstimate(id, doc, rev, { rulesSnap: rules });
}
