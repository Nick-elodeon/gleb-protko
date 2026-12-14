/**
 * Versions and local edits (rows 15, 16, 18, 19). Everything here is free: no `ai_runs` row, no provider call.
 * Editing slide N changes only slide N (the pictures of the others are reused); restore creates a NEW version (`revert`).
 */
import { replaceSlideBackground } from "../../pool/usage";
import { isPoolKey } from "@/lib/files/keys";
import { materialOfAsset } from "@/lib/pool/gate";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { CarouselComposition } from "@/lib/content-core";
import { carouselComposition } from "@/lib/content-core";
import { UserError } from "@/lib/crm/errors";
import { isLocked } from "@/lib/posts";
import type { Actor } from "@/lib/mutate";
import { assertBaseVersion, buildVersion, currentLayers } from "./build";
import { isRunCancelled, throwIfCancelled } from "@/lib/ai/cancel";
import { dropDerivedAlt } from "@/lib/content-core/carousel-alt-text";
import type { SlideLayer } from "./render";
import { getKit } from "./brand";
import { PICKABLE_TEMPLATES, withBrandType, type BrandDesign, type PostDesign } from "./design";
import { parseDna } from "@/lib/content-core/carousel-design/dna/schema";
import type { Dna } from "@/lib/content-core/carousel-design/dna/types";
import { generateSlidePicture, isGeminiImageReady } from "./images";
import { AiUnavailable } from "@/lib/ai";
import { pickBrandPhotos } from "./brand-photos";
import { designForChoice, pinBrandDesign, postDesignOfLayers, SAVED_CHOICE } from "./design-store";

export async function listVersions(postId: string) {
  const rows = await db().select({
    version: schema.postVersions.version, source: schema.postVersions.source, instruction: schema.postVersions.instruction, createdAt: schema.postVersions.createdAt,
    createdBy: schema.postVersions.createdBy, aiRunId: schema.postVersions.aiRunId, caption: schema.postVersions.caption, outputAssetIds: schema.postVersions.outputAssetIds,
    composition: schema.postVersions.composition,
  }).from(schema.postVersions).where(eq(schema.postVersions.postId, postId)).orderBy(desc(schema.postVersions.version));
  return rows.map((r) => ({ ...r, headline: (r.composition as unknown as CarouselComposition | null)?.slides?.[0]?.copy?.headline ?? "", slides: (r.composition as unknown as CarouselComposition | null)?.slides?.length ?? 0, composition: undefined }));
}

export async function editable(postId: string) {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new UserError("Пост не найден.", 404 as never);
  if (isLocked(p.status)) throw new UserError("Пост уже запланирован или опубликован — менять его нельзя.", 409);
  if (!p.composition || !p.currentVersion) throw new UserError("У поста ещё нет собранной карусели.", 409);
  return { post: p, composition: carouselComposition.parse(p.composition) };
}

export const SlideCopyPatch = z.object({
  headline: z.string().trim().min(1).max(120).optional(), body: z.string().trim().max(400).optional(),
  kicker: z.string().trim().max(60).optional(), accent: z.string().trim().max(60).optional(), cta: z.string().trim().max(80).optional(),
}).strict();

/** Edit the copy of one slide by hand. Other slides, their pictures and files stay as they are; the new version records `edit`. */
export async function editSlide(postId: string, slide: number, patch: z.infer<typeof SlideCopyPatch>, actor: Actor, baseVersion?: number) {
  const p = SlideCopyPatch.parse(patch);
  const { composition, post } = await editable(postId);
  if (baseVersion !== undefined) assertBaseVersion(post.currentVersion, baseVersion);
  const s = composition.slides[slide - 1];
  if (!s) throw new UserError(`Слайда ${slide} нет в карусели.`, 400);
  const next: CarouselComposition = structuredClone(composition);
  const copy = next.slides[slide - 1]!.copy as Record<string, unknown>;
  dropDerivedAlt(next.slides[slide - 1]!.copy); // the person's own alt survives a text edit (SA); a derived one follows the new text
  for (const [k, v] of Object.entries(p)) { if (v === "") delete copy[k]; else if (v !== undefined) copy[k] = v; }
  const [cur] = await db().select({ caption: schema.posts.caption }).from(schema.posts).where(eq(schema.posts.id, postId));
  return buildVersion({ postId, composition: carouselComposition.parse(next), caption: cur?.caption ?? "", source: "edit", instruction: `Слайд ${slide}: правка текста вручную`, actorId: actor.id ?? null, ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}) });
}

/** Hand edits of several slides saved together (SA: «Сохранить как новую версию» = one version for all edited slides). */
/** `baseVersion`: the version the person edited; another save in between → 409, nothing written (SA `version` / conflict). */
export async function editSlides(postId: string, edits: { slide: number; patch: z.infer<typeof SlideCopyPatch> }[], actor: Actor, baseVersion?: number) {
  if (!edits.length) throw new UserError("Нечего сохранять: изменений нет.", 400);
  const { composition, post } = await editable(postId);
  if (baseVersion !== undefined) assertBaseVersion(post.currentVersion, baseVersion);
  const next: CarouselComposition = structuredClone(composition);
  for (const e of edits) {
    const p = SlideCopyPatch.parse(e.patch);
    const s = next.slides[e.slide - 1];
    if (!s) throw new UserError(`Слайда ${e.slide} нет в карусели.`, 400);
    const copy = s.copy as Record<string, unknown>;
    dropDerivedAlt(s.copy);
    for (const [k, v] of Object.entries(p)) { if (v === "") delete copy[k]; else if (v !== undefined) copy[k] = v; }
  }
  const nums = [...new Set(edits.map((e) => e.slide))].sort((a, b) => a - b);
  const [cur] = await db().select({ caption: schema.posts.caption }).from(schema.posts).where(eq(schema.posts.id, postId));
  return buildVersion({ postId, composition: carouselComposition.parse(next), caption: cur?.caption ?? "", source: "edit", instruction: `${nums.length === 1 ? `Слайд ${nums[0]}` : `Слайды ${nums.join(", ")}`}: правка текста вручную`, actorId: actor.id ?? null, ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}) });
}

export async function editCaption(postId: string, caption: string, hashtags: string[] | undefined, actor: Actor, baseVersion?: number) {
  const { composition, post } = await editable(postId);
  if (baseVersion !== undefined) assertBaseVersion(post.currentVersion, baseVersion);
  if (caption.length > 2200) throw new UserError("Подпись длиннее 2200 знаков — Instagram её не примет.", 422);
  // hashtags go into the version's own transaction: a 409 under the row lock leaves them untouched too
  return buildVersion({ postId, composition, caption, source: "edit", instruction: "Подпись: правка вручную", actorId: actor.id ?? null, ...(hashtags ? { hashtags: hashtags.slice(0, 30) } : {}), ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}) });
}

/** The person's own photo as the picture of a slide (local, nothing goes to a provider). Any image asset of the library. */
export async function setSlideBackground(postId: string, slide: number, assetId: string | null, actor: Actor) {
  const { composition, post } = await editable(postId);
  if (!composition.slides[slide - 1]) throw new UserError(`Слайда ${slide} нет в карусели.`, 400);
  if (assetId) {
    const [a] = await db().select().from(schema.assets).where(eq(schema.assets.id, assetId));
    if (!a || a.kind !== "image") throw new UserError("Нужен файл-картинка из библиотеки.", 400);
    // review-5b: only a picture of the content library (public, not deleted, C0–C2). A private attachment (`att/…`, health,
    // documents) must never become a public slide by its id.
    // M0-1: or a private pool material of this post's business (or «Общее»): the slide is rendered locally into a public `out/`
    // file — the only public copy of a raw material is the published one.
    const poolOk = isPoolKey(a.storageKey) && ["C0", "C1", "C2"].includes(a.dataClass)
      && await materialOfAsset(a.id).then((m) => !!m && (m.business === null || m.business === post.business) && m.state !== "hold" && m.state !== "trashed");
    if (a.deletedAt || (!poolOk && (a.visibility !== "public" || !["C0", "C1", "C2"].includes(a.dataClass)))) throw new UserError("Эту картинку нельзя ставить на слайд: возьмите фото из медиатеки.", 400);
  }
  const prev = await currentLayers(postId);
  const keep = Object.fromEntries((prev ?? []).map((l, i) => [i, { assetId: l.backgroundAssetId, origin: l.origin }]));
  keep[slide - 1] = { assetId, origin: assetId ? "user" : null };
  const built = await buildVersion({
    postId, composition, caption: post.caption, source: "edit", instruction: assetId ? `Слайд ${slide}: своё фото` : `Слайд ${slide}: без картинки`,
    actorId: actor.id ?? null, forced: keep as never,
  });
  // M1-6: the pool material under this slide is recorded as used (`slide_bg`); the previous one stops being used by this slide.
  await replaceSlideBackground(db(), postId, slide - 1, assetId);
  return built;
}

/** Back to an older version as a NEW version (history stays). Pictures are taken from that version, nothing is regenerated. */
export async function restoreVersion(postId: string, version: number, actor: Actor) {
  await editable(postId);
  const [v] = await db().select().from(schema.postVersions).where(and(eq(schema.postVersions.postId, postId), eq(schema.postVersions.version, version)));
  if (!v?.composition) throw new UserError("Такой версии нет.", 404 as never);
  const layers = (v.layers as SlideLayer[] | null) ?? [];
  const forced = Object.fromEntries(layers.map((l, i) => [i, { assetId: l.backgroundAssetId, origin: l.origin }]));
  return buildVersion({
    postId, composition: carouselComposition.parse(v.composition), caption: v.caption, source: "revert", instruction: `Возврат к версии ${version}`,
    actorId: actor.id ?? null, prevLayers: layers, forced: forced as never,
  });
}

export type SlideDiff = { slide: number; changed: boolean; a?: { headline: string; body: string }; b?: { headline: string; body: string } };
export async function compareVersions(postId: string, a: number, b: number): Promise<{ captionChanged: boolean; slides: SlideDiff[] }> {
  const rows = await db().select().from(schema.postVersions).where(eq(schema.postVersions.postId, postId)).orderBy(asc(schema.postVersions.version));
  const A = rows.find((r) => r.version === a), B = rows.find((r) => r.version === b);
  if (!A || !B) throw new UserError("Такой версии нет.", 404 as never);
  const sa = (A.composition as unknown as CarouselComposition).slides, sb = (B.composition as unknown as CarouselComposition).slides;
  const n = Math.max(sa.length, sb.length);
  const slides: SlideDiff[] = [];
  for (let i = 0; i < n; i++) {
    const x = sa[i]?.copy, y = sb[i]?.copy;
    slides.push({ slide: i + 1, changed: JSON.stringify(x) !== JSON.stringify(y), a: x && { headline: x.headline, body: x.body }, b: y && { headline: y.headline, body: y.body } });
  }
  return { captionChanged: A.caption !== B.caption, slides };
}

/** «Дизайн» of a carousel: «Авто» (the brand's default look), `current` (keep it; with `pin` = make it the brand's default), «Стиль бренда» (the style pack layout), a template, or «Другой вариант». */
export const DesignChoice = z.object({
  choice: z.union([
    z.literal("auto"), z.literal("unique"), z.literal("style"), z.literal("reroll"), z.literal("current"), z.enum(PICKABLE_TEMPLATES as [string, ...string[]]),
    /** One of «Мои стили». */
    z.string().regex(SAVED_CHOICE),
    /** «Стиль этой карусели» → «Доработать»: a variant of the carousel's own look (the DNA travels in `dna`). */
    z.literal("variant"),
  ]),
  /** Also make it the brand's default for new carousels. */
  pin: z.boolean().optional(),
  dna: z.record(z.string(), z.unknown()).optional(),
}).strict();

// The template is stored by its id; the version list shows it by its human name (`versionNoteLabel`).
const designLabel = (d: PostDesign): string => (d.mode === "unique" ? `свой дизайн бренда, вариант ${d.reroll + 1}` : d.mode === "template" ? `шаблон ${d.template}` : "стиль бренда");

/**
 * Re-lays the slides in another look. Free and local: the text and the pictures stay (same picture signatures), only the
 * arrangement changes; slides arranged by hand in the layer editor keep their layout. A new version records it (`edit`).
 */
export async function setDesign(postId: string, input: z.infer<typeof DesignChoice>, actor: Actor) {
  // One switch per carousel at a time: a second click while the slides are being redrawn would build a second version over the first.
  if (designing.has(postId)) throw new UserError("Дизайн этой карусели уже меняется — подождите несколько секунд.", 409);
  designing.add(postId);
  try { return await setDesignNow(postId, input, actor); } finally { designing.delete(postId); }
}
const designing = new Set<string>();

async function setDesignNow(postId: string, input: z.infer<typeof DesignChoice>, actor: Actor) {
  const { choice, pin, dna } = DesignChoice.parse(input);
  const { composition, post } = await editable(postId);
  const kit = await getKit(post.business);
  const prev = await currentLayers(postId);
  const current = postDesignOfLayers(prev);
  let design: PostDesign;
  if (choice === "variant") {
    if (current?.mode !== "unique") throw new UserError("Вариант стиля применяется только к карусели в своём дизайне бренда.", 409);
    let parsed: Dna;
    try { parsed = parseDna(dna).dna; } catch { throw new UserError("Вариант стиля не прочитан. Обновите страницу.", 400); }
    design = { mode: "unique", reroll: current.reroll, dna: withBrandType(parsed, kit.style) };
  } else design = await designForChoice(choice, kit, current);
  if (pin) {
    const saved = SAVED_CHOICE.test(choice) ? choice.slice(6) : null;
    const value: BrandDesign = saved ? { mode: "saved", hash: saved } : design.mode === "unique" ? { mode: "unique", reroll: design.reroll } : design;
    await pinBrandDesign(post.business, value, actor);
  }
  // A new design applies to EVERY slide (owner, 06.12): slides arranged by hand or with a swapped photo keep their pictures, not their old layout.
  const prevLayers = prev ? prev.map((l) => ({ ...l, custom: false })) : prev;
  return buildVersion({ postId, composition, caption: post.caption, source: "edit", instruction: `Дизайн: ${designLabel(design)}`, actorId: actor.id ?? null, design, prevLayers });
}

/**
 * «Что за фоном слайда»: the person changes the planned source of one slide. `design` — a designed slide without a photo;
 * `ai` — a generated picture (only when generation is available, otherwise a plain refusal); `brand-photo` — the next suitable photo of the
 * brand's materials (same rules as the automatic fallback: this brand or «Общее», no people or people who consented, ready). The other slides keep their pictures.
 */
export async function setSlideSource(postId: string, slide: number, source: "design" | "ai" | "brand-photo", actor: Actor) {
  const { composition, post } = await editable(postId);
  const s = composition.slides[slide - 1];
  if (!s) throw new UserError(`Слайда ${slide} нет в карусели.`, 400);
  if (source === "design") return setSlideBackground(postId, slide, null, actor);
  const prev = await currentLayers(postId);
  const keep: Record<number, { assetId: string | null; origin: SlideLayer["origin"] }> = Object.fromEntries((prev ?? []).map((l, i) => [i, { assetId: l.backgroundAssetId, origin: l.origin }]));
  let next = composition;
  if (source === "ai") {
    if (!(await isGeminiImageReady(postId))) throw new UserError("Картинки сейчас сделать нельзя: нет ключа или исчерпан лимит. Слайд остаётся дизайнерским.", 409);
    const visual = s.visual.strategy === "generated-context" || s.visual.strategy === "infographic" ? s.visual : { strategy: "generated-context" as const, depictsExactProduct: false as const, prompt: `${s.copy.headline}. ${s.copy.body}`.trim().slice(0, 400) };
    next = carouselComposition.parse({ ...composition, slides: composition.slides.map((x, i) => (i === slide - 1 ? { ...x, visual } : x)) });
    throwIfCancelled(); // in a run: no paid call after «Остановить»
    try {
      const a = await generateSlidePicture({ prompt: visual.prompt, artDirection: composition.artDirection, referenceAssetId: null, postId, business: post.business, createdBy: actor.id ?? null, infographic: visual.strategy === "infographic" });
      keep[slide - 1] = { assetId: a.id, origin: "ai" };
    } catch (e) { if (isRunCancelled(e)) throw e; throw new UserError(`Картинку сделать не удалось${e instanceof AiUnavailable ? `: ${e.message}` : ""} — слайд остаётся как был.`, 409); }
  } else {
    const used = Object.values(keep).map((k) => k.assetId).filter((x): x is string => Boolean(x));
    const [pick] = await pickBrandPhotos(post.business, [`${s.copy.headline} ${s.copy.body}`], used, { anyFits: true });
    if (!pick) throw new UserError("В материалах бренда нет подходящего по теме фото (без людей или с согласием людей на съёмку).", 409);
    keep[slide - 1] = { assetId: pick.assetId, origin: "user" };
  }
  const built = await buildVersion({ postId, composition: next, caption: post.caption, source: "edit", instruction: `Слайд ${slide}: фон — ${source === "ai" ? "картинка" : "фото из материалов"}`, actorId: actor.id ?? null, forced: keep as never });
  if (source === "brand-photo") await replaceSlideBackground(db(), postId, slide - 1, keep[slide - 1]!.assetId);
  return built;
}
