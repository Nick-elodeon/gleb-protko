/**
 * Carousel designs with the database: the brand's default look (`brand.kit_assets.carouselDesign`) and the look of a carousel
 * (stored on its version layers). Never mixes brands: a brand's design is built from that brand's kit only; the other brand is
 * read only to keep the two looks apart.
 */
import { eq } from "drizzle-orm";
import { schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { BUSINESSES, brandRowId, getKit, loadBrand, type Kit } from "./brand";
import { brandDesign, readPostDesign, resolveBrandDesign, type BrandDesign, type DesignBrand, type PostDesign } from "./design";

export const designBrandOf = (k: Kit): DesignBrand => ({
  business: k.business, name: k.name, palette: k.palette, style: k.style, hasLogo: Boolean(k.logoAssetId), websiteUrl: k.websiteUrl, nicheKeywords: k.nicheKeywords,
});

/** The other brand (only to keep the looks apart); null when it cannot be read. */
export async function otherDesignBrand(business: Business): Promise<DesignBrand | null> {
  const other = BUSINESSES.find((b) => b !== business);
  if (!other) return null;
  try { return designBrandOf(await getKit(other)); } catch { return null; }
}

/** The look a new carousel of the brand gets («Авто»). */
export async function defaultPostDesign(kit: Kit): Promise<PostDesign> {
  return resolveBrandDesign(kit.carouselDesign, designBrandOf(kit), await otherDesignBrand(kit.business));
}

/** The look of an existing carousel: from its layers; a carousel made before designs keeps the brand style layout. */
export function postDesignOfLayers(layers: Array<{ design?: unknown }> | null | undefined): PostDesign | null {
  if (!layers?.length) return null;
  return readPostDesign(layers[0]?.design) ?? { mode: "style" };
}

/** «Сделать дизайном бренда»: the default look of the brand for every new carousel (audit-logged like any kit change). */
export async function pinBrandDesign(business: Business, choice: BrandDesign, actor: Actor): Promise<void> {
  const value = brandDesign.parse(choice);
  const before = await loadBrand(business);
  const prev = (before.kitAssets as { carouselDesign?: unknown }).carouselDesign ?? null;
  await withTx(async (tx) => {
    await tx.update(schema.brand).set({ kitAssets: { ...before.kitAssets, carouselDesign: value }, updatedAt: new Date() }).where(eq(schema.brand.id, brandRowId(business)));
    await mutate(tx, { entityType: "brand", entityId: String(brandRowId(business)), actor, changes: { carouselDesign: [prev, value] } });
  });
}
