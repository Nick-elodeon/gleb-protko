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
import { brandDesign, brandDna, readPostDesign, resolveBrandDesign, rerollDesign, PICKABLE_TEMPLATES, cleanStyleName, normaliseStyleText, savedStylesOf, STYLES_MAX, withBrandType, type BrandDesign, type DesignBrand, type PostDesign, type SavedStyle } from "./design";
import { parseDna } from "@/lib/content-core/carousel-design/dna/schema";
import { UserError } from "@/lib/crm/errors";

export const designBrandOf = (k: Kit): DesignBrand => ({
  business: k.business, name: k.name, palette: k.palette, style: k.style, hasLogo: Boolean(k.logoAssetId), websiteUrl: k.websiteUrl, nicheKeywords: k.nicheKeywords,
  styles: k.carouselStyles ?? [], styleText: k.carouselStyleText ?? "",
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

/** `saved:<hash>` — one of «Мои стили» as a «Дизайн» choice. */
export const SAVED_CHOICE = /^saved:[0-9a-z]{4,40}$/u;

/**
 * A «Дизайн» choice → the look to build with: «Авто» (the brand's default), «Стиль бренда», a template, «Другой вариант» (next own look),
 * `current` (keep the carousel's look) or a saved style. The same rules for a carousel being changed and a new one being created.
 */
export async function designForChoice(choice: string, kit: Kit, current: PostDesign | null): Promise<PostDesign> {
  const brand = designBrandOf(kit), other = await otherDesignBrand(kit.business);
  if (choice === "style") return { mode: "style" };
  // «Уникальный»: the brand's own design (its default own look; when the brand's default is a template or the style layout, own look no. 1)
  if (choice === "unique") return kit.carouselDesign.mode === "unique" || kit.carouselDesign.mode === "saved" ? resolveBrandDesign(kit.carouselDesign, brand, other) : { mode: "unique", reroll: 0, dna: brandDna(brand, 0, other) };
  if (choice === "current") return current ?? resolveBrandDesign(kit.carouselDesign, brand, other);
  if (choice === "reroll") return rerollDesign(current, brand, kit.carouselDesign, other);
  if (SAVED_CHOICE.test(choice)) return resolveBrandDesign({ mode: "saved", hash: choice.slice(6) }, brand, other);
  if ((PICKABLE_TEMPLATES as string[]).includes(choice)) return { mode: "template", template: choice as (typeof PICKABLE_TEMPLATES)[number] };
  return resolveBrandDesign(kit.carouselDesign, brand, other);
}

/** The look a new carousel was asked to have at creation (`posts.carousel_options.design`); unknown → the brand's default. */
export async function requestedPostDesign(kit: Kit, choice: string): Promise<PostDesign> {
  return designForChoice(choice, kit, null);
}

/** One change of «Мои стили» or of the style description, written like any kit change (audit-logged). */
async function writeStyles(business: Business, actor: Actor, patch: (assets: Record<string, unknown>) => Record<string, unknown>) {
  const before = await loadBrand(business);
  const assets = (before.kitAssets ?? {}) as Record<string, unknown>;
  const next = patch(assets);
  await withTx(async (tx) => {
    await tx.update(schema.brand).set({ kitAssets: { ...assets, ...next }, updatedAt: new Date() }).where(eq(schema.brand.id, brandRowId(business)));
    await mutate(tx, { entityType: "brand", entityId: String(brandRowId(business)), actor, changes: Object.fromEntries(Object.keys(next).map((k) => [k, [assets[k] ?? null, next[k]]])) });
  });
}

/** «Сохранить стиль» (SA saveStyle): the DNA under a name, at most twelve; the same look saved twice stays one entry. */
export async function saveStyle(business: Business, input: { dna: unknown; name?: string }, actor: Actor): Promise<SavedStyle> {
  let dna;
  try { dna = withBrandType(parseDna(input.dna).dna, (await getKit(business)).style); } catch { throw new UserError("Стиль не прочитан. Обновите страницу.", 400); }
  const before = savedStylesOf((await loadBrand(business)).kitAssets);
  const same = before.find((x) => x.hash === dna.hash);
  if (same) return same;
  if (before.length >= STYLES_MAX) throw new UserError(`В «Моих стилях» уже ${STYLES_MAX}. Удалите один, чтобы сохранить новый.`, 409);
  const item: SavedStyle = { hash: dna.hash, name: cleanStyleName(input.name ?? "") || defaultStyleName(dna, before.map((x) => x.name)), at: new Date().toISOString(), dna };
  await writeStyles(business, actor, () => ({ carouselStyles: [...before, item] }));
  return item;
}

export async function renameStyle(business: Business, hash: string, name: string, actor: Actor): Promise<void> {
  const clean = cleanStyleName(name);
  if (!clean) throw new UserError("Название не может быть пустым.", 400);
  const list = savedStylesOf((await loadBrand(business)).kitAssets);
  if (!list.some((x) => x.hash === hash)) throw new UserError("Стиль не найден. Обновите страницу.", 404 as never);
  await writeStyles(business, actor, () => ({ carouselStyles: list.map((x) => (x.hash === hash ? { ...x, name: clean } : x)) }));
}

/** Delete a saved style; when it was the brand's default for new carousels, the brand's own design takes over. */
export async function removeStyle(business: Business, hash: string, actor: Actor): Promise<void> {
  const brandRow = await loadBrand(business);
  const list = savedStylesOf(brandRow.kitAssets);
  const pinned = (brandRow.kitAssets as { carouselDesign?: { mode?: string; hash?: string } }).carouselDesign;
  await writeStyles(business, actor, () => ({
    carouselStyles: list.filter((x) => x.hash !== hash),
    ...(pinned?.mode === "saved" && pinned.hash === hash ? { carouselDesign: { mode: "unique", reroll: 0 } } : {}),
  }));
}

/** «Опишите стиль» (SA setUniqueStyle): guides every next own look of the brand; nothing is drawn now. */
export async function setStyleText(business: Business, text: string, actor: Actor): Promise<string> {
  const clean = normaliseStyleText(text);
  await writeStyles(business, actor, () => ({ carouselStyleText: clean }));
  return clean;
}

const ARCH_NAME: Record<string, string> = {
  masthead: "Журнал", "poster-stack": "Плакат", "split-field": "Две панели", "arch-window": "Арка", "giant-numeral": "Крупная цифра", "card-float": "Карточки",
  "center-axis": "По центру", "sticker-collage": "Стикеры", "frame-print": "Рамка", "diagonal-band": "Диагональ", ledger: "Таблица", "halftone-hero": "Растр",
};
const SCHEME_NAME: Record<string, string> = { "brand-surface": "фирменный", "signal-field": "яркий", paper: "светлый", "ink-dark": "тёмный", "duo-split": "двухцветный", "gradient-wash": "градиент", "mono-tonal": "мягкий" };
/** SA defaultStyleName: a readable name from the layout and the colours; a number is added when the name is taken. */
export function defaultStyleName(dna: { composition?: { archetype?: string }; color?: { scheme?: string } }, taken: readonly string[] = []): string {
  const layout = ARCH_NAME[dna.composition?.archetype ?? ""] ?? ARCH_NAME.masthead!;
  const scheme = SCHEME_NAME[dna.color?.scheme ?? ""];
  const base = (scheme ? `${layout} · ${scheme}` : layout).slice(0, 56);
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; n < 100; n++) if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  return base;
}
