/** Everything the editor page needs, in one read (package C). URLs only: no bytes, no storage keys of private files. */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { slideAlt } from "@/lib/content-core/carousel-alt-text";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { isPoolKey, isPublicMediaKey } from "@/lib/files/keys";
import type { SlideLayout } from "@/lib/content-core/carousel-layout";
import { getKit } from "@/lib/content/carousel/brand";
import type { SlideLayer } from "@/lib/content/carousel/render";
import { BUNDLED_FONTS } from "./fonts-catalog";
import { listBrandFonts } from "./font-store";
import { listBrandPhotos } from "./photo-store";
import { redash } from "./layout-ops";
import { lessonsOf } from "./signals";

export type EditorSlide = {
  slide: number; layout: SlideLayout; strategy: string; origin: string | null; custom: boolean; note?: string;
  backgroundUrl: string | null; backgroundAssetId: string | null; outputUrl: string | null; headline: string;
  /** The slide's alt text (stored, else derived from its text; SA `slideAlt`). */
  alt: string;
};

export async function loadEditorView(postId: string, s: Pick<Session, "userId" | "role" | "businesses">) {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post || !post.currentVersion) return null;
  const [ver] = await db().select().from(schema.postVersions).where(and(eq(schema.postVersions.postId, postId), eq(schema.postVersions.version, post.currentVersion)));
  const layers = (ver?.layers as SlideLayer[] | null) ?? null;
  if (!layers?.length) return null;
  const business = post.business;
  const photos = await listBrandPhotos(business);
  const photoIds = new Set(photos.map((p) => p.id));
  const ids = new Set<string>();
  for (const l of layers) { if (l.backgroundAssetId) ids.add(l.backgroundAssetId); for (const e of l.layout.elements) if (e.kind === "image" || e.kind === "logo") ids.add(redash(e.assetId)); }
  const kit = await getKit(business);
  if (kit.logoAssetId) ids.add(kit.logoAssetId);
  const versions = await db().select().from(schema.postVersions).where(eq(schema.postVersions.postId, postId)).orderBy(desc(schema.postVersions.version)).limit(40);
  const outIds = new Set<string>(); for (const v of versions) for (const o of v.outputAssetIds) outIds.add(o);
  const assets = (ids.size || outIds.size) ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey }).from(schema.assets).where(inArray(schema.assets.id, [...ids, ...outIds])) : [];
  const keyOf = new Map(assets.map((a) => [a.id, a.key]));
  const urlOf = (id: string | null | undefined): string | null => {
    if (!id) return null;
    if (photoIds.has(id)) return `/api/content/editor/photos/${id}`;
    const k = keyOf.get(id);
    if (k && isPoolKey(k)) return `/api/pool/${id}/preview`;
    return k && isPublicMediaKey(k) ? `/api/files/${k}` : null;
  };
  const imageUrls: Record<string, string> = {};
  for (const l of layers) for (const e of l.layout.elements) if (e.kind === "image" || e.kind === "logo") { const u = urlOf(redash(e.assetId)); if (u) imageUrls[e.assetId] = u; }
  for (const p of photos) imageUrls[p.id.replace(/-/gu, "")] = `/api/content/editor/photos/${p.id}`;
  const comp = (post.composition as { slides?: { copy: { headline: string; body: string; alt?: string } }[] } | null)?.slides ?? [];
  const slides: EditorSlide[] = layers.map((l, i) => ({
    slide: l.slide, layout: l.layout, strategy: l.strategy, origin: l.origin, custom: Boolean(l.custom), note: l.note, backgroundAssetId: l.backgroundAssetId,
    backgroundUrl: urlOf(l.backgroundAssetId), outputUrl: urlOf(post.outputAssetIds[i]), headline: comp[i]?.copy.headline ?? "", alt: comp[i] ? slideAlt(comp[i]!) : "",
  }));
  const quality = post.quality as { pass: boolean; blocks: unknown[]; warns: unknown[] } | null;
  const snapshot = (post.lessonSnapshot as { lessons?: { id: string; rule: string; scope: string }[] } | null)?.lessons ?? [];
  return {
    post: { id: post.id, business, status: post.status, format: post.format, caption: post.caption, locked: ["scheduled", "publishing", "published"].includes(post.status) },
    version: post.currentVersion, slides, imageUrls,
    brand: { name: kit.name, palette: kit.palette, logoUrl: urlOf(kit.logoAssetId) },
    fonts: { bundled: BUNDLED_FONTS.map((f) => ({ family: f.family, dir: f.dir, kind: f.kind })), brand: (await listBrandFonts(business)).map((f) => ({ id: f.id, family: f.family, alias: f.alias, weight: f.weight, italic: f.italic, scripts: f.scripts, missing: f.missing })) },
    photos: photos.map((p) => ({ id: p.id, title: p.title, width: p.width, height: p.height, aiAllowed: p.aiAllowed, hasPeople: p.hasPeople, url: `/api/content/editor/photos/${p.id}` })),
    versions: versions.map((v) => ({ version: v.version, source: v.source, instruction: v.instruction, createdAt: v.createdAt, outputUrls: v.outputAssetIds.map((o) => urlOf(o)) })),
    quality: quality ? { pass: quality.pass, blocks: quality.blocks, warns: quality.warns } : null,
    appliedLessons: snapshot, activeLessons: await lessonsOf(business),
    perms: { owner: can(s as Session, "content.publish", { business }), lessons: can(s as Session, "content.lesson", { business }) },
  };
}
export type EditorView = NonNullable<Awaited<ReturnType<typeof loadEditorView>>>;
