/**
 * Saving what the person arranged in the layer editor (package C, rows 23–28). One call = one new version (`edit`); only the
 * slides that really changed are re-rendered, the others keep their files byte for byte. Nothing here calls a provider.
 * Every reference in a layout is checked against the business: photos from ITS library, its logo or the pictures of this post;
 * fonts from the free list or ITS fonts. A layout that points elsewhere is refused.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { slideLayout, type SlideLayout } from "@/lib/content-core/carousel-layout";
import { carouselComposition } from "@/lib/content-core";
import { UserError } from "@/lib/crm/errors";
import type { Actor } from "@/lib/mutate";
import { assertBaseVersion, buildVersion, currentLayers } from "@/lib/content/carousel/build";
import { carouselAltTexts, ALT_TEXT_MAX } from "@/lib/content-core/carousel-alt-text";
import { editable } from "@/lib/content/carousel/versions";
import { getKit } from "@/lib/content/carousel/brand";
import type { SlideLayer } from "@/lib/content/carousel/render";
import { BUNDLED_FONTS, primaryFamily, isBrandAlias } from "./fonts-catalog";
import { listBrandFonts } from "./font-store";
import { dashless, redash } from "./layout-ops";
import { syncCopyFromLayouts } from "./custom-layout";
import { recordEditorTweaks } from "./signals";

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export type EditorState = { layers: SlideLayer[]; version: number };

/** Image ids (dashed) a layout of this post may use. */
export async function allowedAssets(postId: string, business: "polar" | "homestory", layers: SlideLayer[] | null): Promise<Set<string>> {
  const ok = new Set<string>();
  const photos = await db().select({ id: schema.brandPhotos.assetId }).from(schema.brandPhotos).where(and(eq(schema.brandPhotos.business, business), isNull(schema.brandPhotos.deletedAt)));
  photos.forEach((p) => ok.add(p.id));
  const kit = await getKit(business);
  if (kit.logoAssetId) ok.add(kit.logoAssetId);
  const vs = await db().select({ layers: schema.postVersions.layers }).from(schema.postVersions).where(eq(schema.postVersions.postId, postId));
  for (const v of vs) for (const l of (v.layers as SlideLayer[] | null) ?? []) {
    if (l.backgroundAssetId) ok.add(l.backgroundAssetId);
    for (const e of l.layout?.elements ?? []) if (e.kind === "image" || e.kind === "logo") ok.add(redash(e.assetId));
  }
  for (const l of layers ?? []) for (const e of l.layout.elements) if (e.kind === "image" || e.kind === "logo") ok.add(redash(e.assetId));
  return ok;
}

/** Throws a plain-Russian UserError when a layout uses a photo or font that this business may not use. */
export async function assertLayoutAllowed(layout: SlideLayout, business: "polar" | "homestory", postId: string, current: SlideLayer[] | null, cache?: { assets?: Set<string>; fonts?: Set<string> }): Promise<void> {
  const assets = cache?.assets ?? (await allowedAssets(postId, business, current));
  for (const e of layout.elements) if ((e.kind === "image" || e.kind === "logo") && !assets.has(redash(e.assetId))) throw new UserError("На слайде есть фото не из библиотеки этого бренда. Выберите фото из «Фото бренда».", 422);
  const fonts = cache?.fonts ?? new Set([...BUNDLED_FONTS.map((f) => f.family.toLowerCase()), "arial", ...(await listBrandFonts(business)).map((f) => f.alias)]);
  for (const l of current ?? []) for (const e of l.layout.elements) if (e.kind === "text" && e.fontFamily) { const f = primaryFamily(e.fontFamily); if (f) fonts.add(f.toLowerCase()); }
  for (const e of layout.elements) {
    if (e.kind !== "text" || !e.fontFamily) continue;
    const f = primaryFamily(e.fontFamily)?.toLowerCase();
    if (!f || !(fonts.has(f) || (isBrandAlias(f) && fonts.has(f)))) throw new UserError("Выбран шрифт, которого нет у этого бренда. Выберите шрифт из списка.", 422);
  }
}

export async function editorState(postId: string): Promise<EditorState | null> {
  const layers = await currentLayers(postId);
  const [p] = await db().select({ v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, postId));
  return layers && p ? { layers, version: p.v } : null;
}

/** `layout`: the slide as arranged (unchanged ones may be sent too); `alt`: the slide's alt text when the person changed it (SA TextPane). */
export type SaveSlide = { slide: number; layout?: unknown; alt?: string };

/**
 * Save the changed slides as a new version. Returns the new version, or `unchanged` when nothing differs.
 * `baseVersion` = the version the person edited (SA `version`): another save in between → 409 «Карусель уже изменилась», nothing written.
 */
export async function saveLayers(postId: string, slides: SaveSlide[], actor: Actor, baseVersion?: number) {
  const { post, composition } = await editable(postId);
  if (!slides.length) throw new UserError("Нечего сохранять: изменений нет.", 400);
  if (baseVersion !== undefined) assertBaseVersion(post.currentVersion, baseVersion);
  const current = await currentLayers(postId);
  if (!current) throw new UserError("У поста ещё нет слоёв: соберите карусель.", 409);
  const parsed: Record<number, SlideLayout> = {};
  const alts: Record<number, string> = {};
  const oldAlts = carouselAltTexts(composition);
  const cache = { assets: await allowedAssets(postId, post.business, current), fonts: new Set([...BUNDLED_FONTS.map((f) => f.family.toLowerCase()), "arial", ...(await listBrandFonts(post.business)).map((f) => f.alias)]) };
  for (const s of slides) {
    const idx = s.slide - 1;
    if (!current[idx]) throw new UserError(`Слайда ${s.slide} нет в карусели.`, 400);
    if (s.alt !== undefined) {
      const alt = s.alt.replace(/\s+/gu, " ").trim();
      if (alt.length > ALT_TEXT_MAX) throw new UserError(`Слайд ${s.slide}: альтернативный текст длиннее ${ALT_TEXT_MAX} знаков.`, 422);
      if (alt && alt !== oldAlts[idx]) alts[idx] = alt;
    }
    if (s.layout === undefined) continue;
    const r = slideLayout.safeParse(s.layout);
    if (!r.success) throw new UserError(`Слайд ${s.slide}: макет не принят (${r.error.issues[0]?.message ?? "ошибка"}).`, 422);
    await assertLayoutAllowed(r.data, post.business, postId, current, cache);
    if (canon(r.data) !== canon(current[idx]!.layout)) parsed[idx] = r.data;
  }
  if (!Object.keys(parsed).length && !Object.keys(alts).length) return { unchanged: true as const, version: post.currentVersion };
  const kit = await getKit(post.business);
  let next;
  try {
    const synced = syncCopyFromLayouts(composition, parsed, kit.name);
    // the alt text the person wrote wins over the one derived from the (possibly new) slide text
    for (const [k, alt] of Object.entries(alts)) (synced.slides[Number(k)]!.copy as Record<string, unknown>).alt = alt;
    next = carouselComposition.parse(synced);
  } catch { throw new UserError("Текст на слайде не подходит: проверьте длину заголовка и текста.", 422); }
  const numbers = [...new Set([...Object.keys(parsed), ...Object.keys(alts)])].map((k) => Number(k) + 1).sort((a, b) => a - b);
  const r = await buildVersion({
    postId, composition: next, caption: post.caption, source: "edit", instruction: `Редактор слайда: ${numbers.length === 1 ? `слайд ${numbers[0]}` : `слайды ${numbers.join(", ")}`}`,
    actorId: actor.id ?? null, layouts: parsed, ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}),
  });
  for (const [k, after] of Object.entries(parsed)) await recordEditorTweaks({ postId, version: r.version, business: post.business, slide: Number(k) + 1, before: current[Number(k)]!.layout, after, userId: actor.id ?? null });
  return { unchanged: false as const, version: r.version, quality: r.quality };
}

export { dashless };
