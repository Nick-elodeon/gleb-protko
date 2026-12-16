/**
 * Rows of a saved estimate whose system value (the stored suggestion `sv` and its «почему») came from the estimate's frozen rules
 * (`rules_snap`) while the rules in force now would suggest another number (owner 16.12, №439). The editor adds «посчитано по
 * правилам на момент создания сметы» to their card; the estimate itself is NOT recalculated (owner: a formula change applies to new
 * estimates only). A row is listed only when its stored suggestion equals the frozen rules' one — so the old text is explained by
 * those rules — and the current rules give another. Pure: no DB (the page passes both rule sets and the catalog).
 */
import { positionsFromSmart, smartPositionOf } from "./fill";
import { suggestLines, type SmartInput } from "./smart";
import { rowKey } from "./ui";
import type { CatalogItem, EstimateDoc, EstimateRules, PositionInput } from "./types";

const LINE_KEYS = ["fabric", "work", "tape", "hooks"] as const;
const differ = (a: number, b: number) => Math.abs(a - b) > 1e-6;

function fresh(p: PositionInput, rules: EstimateRules, catalog: readonly CatalogItem[], montage: boolean): PositionInput | null {
  const si: SmartInput = { positions: [smartPositionOf(p)], montage };
  return positionsFromSmart(suggestLines(si, catalog, rules), si)[0] ?? null;
}

export function oldRuleRows(doc: EstimateDoc, frozen: EstimateRules, current: EstimateRules, catalog: readonly CatalogItem[]): string[] {
  const out: string[] = [];
  const montage = doc.montageMode === "with";
  for (const p of doc.positions) {
    if (!p.smart?.input) continue;
    let a: PositionInput | null, b: PositionInput | null;
    try { a = fresh(p, frozen, catalog, montage); b = fresh(p, current, catalog, montage); } catch { continue; }
    if (!a || !b) continue;
    // a stored value explained by the frozen rules (it equals their suggestion) that the current rules would change
    const changed = (s: number | undefined, x: number | undefined, y: number | undefined) => s !== undefined && x !== undefined && y !== undefined && !differ(s, x) && differ(x, y);
    const smart = p.blocks.filter((x) => x.lines.fabric.sv);
    smart.forEach((sb, i) => {
      const ab = a!.blocks[i], bb = b!.blocks[i];
      if (!ab || !bb || ab.kind !== sb.kind || bb.kind !== sb.kind) return;
      for (const k of LINE_KEYS) if (changed(sb.lines[k].sv?.qty, ab.lines[k].sv?.qty, bb.lines[k].sv?.qty)) out.push(rowKey.line(p, sb, k));
    });
    const key = (e: { sv?: { name: string; variant: string } | null }) => (e.sv ? `${e.sv.name}|${e.sv.variant}` : "");
    const am = new Map(a.extras.map((e) => [key(e), e])), bm = new Map(b.extras.map((e) => [key(e), e]));
    for (const e of p.extras) {
      if (!e.sv) continue;
      const k = key(e);
      if (changed(e.sv.qty, am.get(k)?.sv?.qty, bm.get(k)?.sv?.qty)) out.push(rowKey.extra(p, e));
    }
    if (changed(p.montage.sv, a.montage.sv, b.montage.sv)) out.push(rowKey.montage(p));
  }
  return out;
}
