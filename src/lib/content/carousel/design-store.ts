/**
 * Carousel designs with the database: the brand's default look (`brand.kit_assets.carouselDesign`) and the look of a carousel
 * (stored on its version layers). Never mixes brands: a brand's design is built from that brand's kit only; the other brand is
 * read only to keep the two looks apart.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { BUSINESSES, brandRowId, getKit, loadBrand, type Kit } from "./brand";
import { PICKABLE_TEMPLATES, brandDesign, readPostDesign, resolveBrandDesign, type BrandDesign, type DesignBrand, type PostDesign } from "./design";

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

/** Post event that carries the look chosen before creation (home composer «Дизайн»). */
export const DESIGN_REQUEST_EVENT = "design.request";
export const isRequestableDesign = (v: string) => v === "style" || (PICKABLE_TEMPLATES as readonly string[]).includes(v);

/** The look of a new carousel: the one asked for at creation (`style` or a template), else the brand default («Авто»). */
export async function requestedPostDesign(postId: string, kit: Kit): Promise<PostDesign> {
  const [ev] = await db().select({ message: schema.postEvents.message }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, DESIGN_REQUEST_EVENT))).orderBy(desc(schema.postEvents.createdAt)).limit(1);
  const want = ev?.message ?? "";
  if (want === "style") return { mode: "style" };
  if ((PICKABLE_TEMPLATES as readonly string[]).includes(want)) return { mode: "template", template: want as (typeof PICKABLE_TEMPLATES)[number] };
  return defaultPostDesign(kit);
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
