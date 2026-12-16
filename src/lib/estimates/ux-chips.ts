/**
 * One-click chips of a product block (owner 16.12, audit items 11–14): the sewing rate «3,00 · 3,50 · 4,00» of a curtain's work line
 * (the owner picks it «по ситуации» — never automatically), the tulle «−50 %», the «рисунок +0,50» of a patterned fabric and
 * «Сохранить в прайс» for a fabric whose price was typed by hand because the price list does not have it. Pure: browser and server.
 */
import { findItem } from "./calc";
import { itemOfBlock } from "./ui";
import type { BlockInput, CatalogItem, PositionInput } from "./types";

/** Sewing rates of a curtain / blackout / combined curtain, cents per metre of stitching (owner: 3 / 3,5 / 4 «по ситуации»). */
export const WORK_RATES = [300, 350, 400] as const;
/** The work line of this block takes the rate chips: curtains and blackout (tulle and roman have their own rates). */
export const hasRateChips = (b: Pick<BlockInput, "kind">) => b.kind === "curtain" || b.kind === "blackout";

/** The tulle discount of the «−50 %» chip, %. */
export const TULLE_HALF = 50;
export const hasHalfChip = (b: Pick<BlockInput, "kind">) => b.kind === "tulle";

/**
 * «рисунок +0,50» of a block: null — no chip (a typed block, a roman blind, «Citi»: the fill does not count it); else whether the fabric
 * counts as patterned now — said on the item («с рисунком» / «без рисунка»), else what the fill did (its fabric formula has the repeat).
 */
export function patternOf(p: PositionInput, bi: number): boolean | null {
  const b = p.blocks[bi];
  if (!b || b.kind === "roman" || b.kind === "other") return null;
  const item = itemOfBlock(p, bi);
  if (item === null) return null;
  const it = ((p.smart?.input as { items?: { type?: string; patterned?: boolean }[] } | undefined)?.items ?? [])[item];
  if (it?.type !== "curtain") return null;
  if (typeof it.patterned === "boolean") return it.patterned;
  return (b.lines.fabric.fx?.v.r ?? 0) > 0;
}

/**
 * «Сохранить в прайс»: the fabric line has a name and a price typed by hand, and the price list has no price for that fabric
 * (IKS 968A typed in every estimate). The name and price to save; null — nothing to offer.
 */
export function priceToSave(b: BlockInput, catalog: readonly CatalogItem[]): { name: string; price: number } | null {
  const l = b.lines.fabric;
  const name = l.name.trim();
  if (!name || l.price === null || l.price <= 0) return null;
  const it = findItem(catalog, ["fabric"], name);
  return it && it.price ? null : { name, price: l.price };
}
