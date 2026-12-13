import { z } from "zod";
import { and, eq, desc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { route, json, uuidParam } from "@/lib/http";
import { guard, postBusiness, canSetBrandDesign } from "@/lib/content/carousel/guard";
import { HttpError } from "@/lib/auth";
import { cancelCarousel, queueGenerate, submitCarousel, phaseOf } from "@/lib/content/carousel/pipeline";
import { editSlide, editSlides, editCaption, restoreVersion, setSlideBackground, setSlideSource, listVersions, compareVersions, SlideCopyPatch, setDesign, DesignChoice } from "@/lib/content/carousel/versions";
import { postDesignOfLayers } from "@/lib/content/carousel/design-store";
import { ARCHETYPE_OF, PICKABLE_TEMPLATES } from "@/lib/content/carousel/design";
import { postSpentCents, estimateCarousel } from "@/lib/content/carousel/estimate";
import { carouselAltTexts } from "@/lib/content-core/carousel-alt-text";
import { carouselComposition } from "@/lib/content-core";
import { inArray } from "drizzle-orm";
import { generationProgress } from "@/lib/content/carousel/progress";
import { postFormat } from "@/lib/content/carousel/format";
import { rateSlide, ratingsOf, ratingInput } from "@/lib/content/editor/signals";
import { isPoolKey, isPublicMediaKey } from "@/lib/files/keys";

type Ctx = { params: Promise<{ id: string }> };

/** The look of the latest version for the «Дизайн» card: mode, template or archetype and the variant number. */
function designView(layers: { design?: unknown }[] | null) {
  const d = postDesignOfLayers(layers);
  if (!d) return null;
  return { mode: d.mode, ...(d.mode === "template" ? { template: d.template } : {}), ...(d.mode === "unique" ? { variant: d.reroll + 1, archetype: ARCHETYPE_OF(d) } : {}) };
}

export const GET = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  const { s } = await guard(await postBusiness(id));
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  if (!p) return json({ error: "Пост не найден" }, 404);
  // per-slide progress events of a run (up to 2 per slide) must not push its phases out of the window
  const events = await db().select().from(schema.postEvents).where(eq(schema.postEvents.postId, id)).orderBy(desc(schema.postEvents.createdAt)).limit(80);
  const url = new URL(req.url);
  const cmp = url.searchParams.get("compare");
  const versions = await listVersions(id);
  const composition = p.composition ? carouselComposition.parse(p.composition) : null;
  const [ver] = await db().select({ layers: schema.postVersions.layers }).from(schema.postVersions).where(eq(schema.postVersions.postId, id)).orderBy(desc(schema.postVersions.version)).limit(1);
  const [step] = await db().select({ taskId: schema.aiRuns.taskId, reason: schema.aiRuns.reason }).from(schema.aiRuns)
    .where(and(eq(schema.aiRuns.entityType, "post"), eq(schema.aiRuns.entityId, id), eq(schema.aiRuns.status, "manual_pending"))).orderBy(desc(schema.aiRuns.createdAt)).limit(1);
  // URLs of the slides of every version (the version picker shows a past version read-only)
  const outIds = [...new Set([...p.outputAssetIds, ...versions.flatMap((v) => v.outputAssetIds)])];
  const keys = outIds.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey }).from(schema.assets).where(inArray(schema.assets.id, outIds)) : [];
  const urls = Object.fromEntries(keys.flatMap((k) => (isPublicMediaKey(k.key) ? [[k.id, `/api/files/${k.key}`]] : isPoolKey(k.key) ? [[k.id, `/api/pool/${k.id}/preview`]] : [])));
  const layers = (ver?.layers as { layout?: { canvas?: { width: number; height: number } } }[] | null) ?? null;
  return json({
    manualTaskId: step?.taskId ?? null, manualReason: step?.reason ?? null,
    post: { id: p.id, business: p.business, status: p.status, caption: p.caption, hashtags: p.hashtags, language: p.language, currentVersion: p.currentVersion, quality: p.quality, error: p.error, outputAssetIds: p.outputAssetIds, preset: p.preset, brief: p.brief, scheduledAt: p.scheduledAt, format: postFormat(p, layers), seriesId: p.seriesId, storySticker: p.storySticker },
    urls, progress: generationProgress(events.map((e) => ({ type: e.type, message: e.message, at: e.createdAt }))),
    ratings: p.currentVersion ? await ratingsOf(id, p.currentVersion, s.userId) : [],
    design: designView(ver?.layers as { design?: unknown }[] | null), templates: PICKABLE_TEMPLATES,
    composition, alts: composition ? carouselAltTexts(composition) : [], notes: ((ver?.layers as { note?: string }[] | null) ?? []).map((l) => l.note ?? null),
    sources: ((ver?.layers as { origin?: string | null; backgroundAssetId?: string | null }[] | null) ?? []).map((l) => (l.origin === "ai" ? "ai" : l.backgroundAssetId ? "photo" : "design")),
    versions, spent: await postSpentCents(id), estimate: await estimateCarousel({ preset: p.preset ?? undefined, postId: id }),
    events: events.map((e) => ({ type: e.type, phase: phaseOf(e.type), message: e.message, at: e.createdAt })),
    compare: cmp ? await compareVersions(id, Number(cmp.split("..")[0]), Number(cmp.split("..")[1])) : null,
  });
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("revise"), instruction: z.string().trim().min(2).max(1500), slide: z.number().int().min(1).max(12).optional(), manual: z.boolean().optional() }),
  z.object({ action: z.literal("regenerate"), manual: z.boolean().optional() }),
  z.object({ action: z.literal("edit"), slide: z.number().int().min(1).max(12), patch: SlideCopyPatch, version: z.number().int().min(1).optional() }),
  /** Several slides edited by hand, saved as ONE version. */
  z.object({ action: z.literal("edits"), edits: z.array(z.object({ slide: z.number().int().min(1).max(12), patch: SlideCopyPatch })).min(1).max(12), version: z.number().int().min(1).optional() }),
  z.object({ action: z.literal("caption"), caption: z.string().max(4000), hashtags: z.array(z.string().max(60)).max(30).optional(), version: z.number().int().min(1).optional() }),
  z.object({ action: z.literal("background"), slide: z.number().int().min(1).max(12), assetId: z.string().uuid().nullable() }),
  z.object({ action: z.literal("source"), slide: z.number().int().min(1).max(12), source: z.enum(["design", "ai", "brand-photo"]) }),
  z.object({ action: z.literal("restore"), version: z.number().int().min(1) }),
  z.object({ action: z.literal("design"), ...DesignChoice.shape }),
  z.object({ action: z.literal("submit") }),
  z.object({ action: z.literal("cancel") }),
  /** «Оценка слайда» 👍/👎 with reasons on the review screen (the same signal as the layer editor's «Оценка»). */
  z.object({ action: z.literal("rate") }).extend(ratingInput.shape),
]);

export const POST = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  const { s, actor } = await guard(await postBusiness(id));
  const a = Action.parse(await req.json());
  if (a.action === "design" && a.pin && !canSetBrandDesign(s)) throw new HttpError(403, "Дизайн бренда для всех следующих каруселей меняют владелец и менеджер.");
  switch (a.action) {
    case "revise": await queueGenerate(id, { instruction: a.instruction, slide: a.slide, actorId: actor.id ?? null, forceManual: a.manual }); return json({ ok: true, queued: true });
    case "regenerate": await queueGenerate(id, { actorId: actor.id ?? null, forceManual: a.manual }); return json({ ok: true, queued: true });
    case "edits": { const r = await editSlides(id, a.edits, actor, a.version); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "edit": { const r = await editSlide(id, a.slide, a.patch, actor, a.version); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "caption": { const r = await editCaption(id, a.caption, a.hashtags, actor, a.version); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "background": { const r = await setSlideBackground(id, a.slide, a.assetId, actor); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "source": { const r = await setSlideSource(id, a.slide, a.source, actor); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "restore": { const r = await restoreVersion(id, a.version, actor); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "design": { const r = await setDesign(id, { choice: a.choice, pin: a.pin, ...(a.dna ? { dna: a.dna } : {}) }, actor); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "submit": return json({ ok: true, ...(await submitCarousel(id, actor)) });
    case "cancel": await cancelCarousel(id, actor); return json({ ok: true });
    case "rate": { const { action: _a, ...rest } = a; return json({ ok: true, ...(await rateSlide(id, rest, actor)) }); }
  }
});
