/**
 * Composition → pictures → layers → rendered JPEGs → a new `post_versions` row (rows 8–12, 15). The only writer of versions
 * besides restore (versions.ts). An unchanged slide (same picture signature) keeps its picture, so a text edit costs nothing.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { withTx, mutate, emit, diff } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import type { CarouselComposition } from "@/lib/content-core";
import { withDerivedAlt } from "@/lib/content-core/carousel-alt-text";
import { newKey, putObject } from "@/lib/storage";
import { getAsset, assetBuffer } from "@/lib/assets";
import { generateSlidePicture, downloadProductPicture, isGeminiImageReady, imageUnavailableReason } from "./images";
import { drawWithCheck } from "./picture-check";
import { VISION_REDRAW_HINT, imageVisionCheckEnabled, visionBatches, visionProblems, type PictureVisionInput, type PictureVisionOutput } from "./picture-vision";
import { runAgent } from "@/lib/ai";
import { userActor } from "@/lib/mutate";
import { imageAllowance, AiUnavailable } from "@/lib/ai";
import { setCommitter, loadBrief, toComposition, qualityBriefOf, type ComposerOutput, type Brief } from "./composer";
import { buildLayers, renderLayer, toJpeg, toStoryJpeg, slideSignature, type SlideLayer } from "./render";
import { assessVersion, type PostQuality } from "./checks";
import type { SlideLayout } from "@/lib/content-core/carousel-layout";
import { patchCopyIntoLayout, applyTitleScale } from "@/lib/content/editor/custom-layout";
import { withPhotoBackground } from "@/lib/content-core/carousel-layout";
import { photoFill } from "./photo-fill";
import { pickBrandPhotos } from "./brand-photos";
import { recordPostUsage } from "@/lib/pool/usage";
import { defaultPostDesign, postDesignOfLayers, requestedPostDesign } from "./design-store";
import { formatOfLayers, postFormat, type CanvasFormat } from "./format";
import { logEvent } from "@/lib/posts";
import { canvasOf } from "@/lib/content-core/carousel-layout";
import { isRunCancelled, throwIfCancelled } from "@/lib/ai/cancel";
import { assertRunAlive } from "./run";
import type { PostDesign } from "./design";
import { gateSlide } from "./pixel-qa";
import { metricsFontResolver } from "@/lib/content-core/font-metrics";
import { checkLayout } from "@/lib/content-core/carousel-design/layout-qa";
import { createHash } from "node:crypto";

export type BuildInput = {
  postId: string; composition: CarouselComposition; caption: string; source: "ai" | "edit" | "manual" | "revert";
  instruction?: string; aiRunId?: string | null; actorId: string | null;
  /** Layers of the version the pictures may be taken from (matching signature). Default: the current version. */
  prevLayers?: SlideLayer[] | null;
  /** Explicit pictures per slide index (restore / «своё фото»): wins over reuse and generation. */
  forced?: Record<number, { assetId: string | null; origin: SlideLayer["origin"] }>;
  brief?: Brief;
  /** Layer editor: the exact layout of some slides (by index). Such slides are marked `custom`. */
  layouts?: Record<number, SlideLayout>;
  /** The look to build with («Дизайн»). Default: the look of the previous version; a new carousel gets the look asked at creation, else the brand's default. */
  design?: PostDesign;
  /** Slide canvas. Default: the format of the previous version; a new carousel gets the format asked at creation (`carousel_options.format`), else 4:5. */
  format?: CanvasFormat;
  /** Hand edits: the version the person edited. Another save in between (a second tab, the AI, a colleague) → 409, never a silent overwrite (SA `version`). */
  expectedVersion?: number;
  /** Caption edit: the hashtags are written in the same transaction as the version (after the base-version check). */
  hashtags?: string[];
  /** The first build of a generation: write progress events (`carousel.progress` «n/m», `carousel.redraw`) for the creation screen. */
  progress?: boolean;
};

const PLACEHOLDER_RE = /^(заголовок|virsraksts|headline)(\s+\d+)?$/iu;
/** Есть ли в карусели хоть один настоящий текст (не «Заголовок 2»). */
export function hasRealText(c: CarouselComposition, caption: string): boolean {
  if (caption.trim()) return true;
  return c.slides.some((s) => (s.copy.body ?? "").trim() || ((s.copy.headline ?? "").trim() && !PLACEHOLDER_RE.test(s.copy.headline.trim())));
}

/** SA layout editor `conflict`: the carousel changed since the person opened it. The edits stay in their tab. */
export const VERSION_CONFLICT = "version_conflict";
export function assertBaseVersion(current: number, base: number): void {
  if (current !== base) throw new UserError("Карусель уже изменилась (например, ИИ или коллега сохранили новую версию). Ваши правки не потеряны: откройте актуальную версию с ними или скопируйте тексты.", 409, { code: VERSION_CONFLICT, version: current });
}

export async function currentLayers(postId: string): Promise<SlideLayer[] | null> {
  const [p] = await db().select({ v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p?.v) return null;
  const [row] = await db().select({ layers: schema.postVersions.layers }).from(schema.postVersions).where(and(eq(schema.postVersions.postId, postId), eq(schema.postVersions.version, p.v)));
  return (row?.layers as SlideLayer[] | null) ?? null;
}

/** Slides after `idx` that will ask the image model for a picture. */
const generatedAfter = (slides: CarouselComposition["slides"], idx: number) => slides.slice(idx + 1).filter((s) => s.visual.strategy === "generated-context" || s.visual.strategy === "infographic").length;
/** A redraw is allowed only when the post and the day keep room for the slides that still need a picture. */
async function redrawFits(postId: string, still: number): Promise<boolean> {
  const left = await imageAllowance({ type: "post", id: postId });
  return left.todayLeft >= still + 1 && (left.perPostLeft === null || left.perPostLeft >= still + 1);
}

type Bg = { assetId: string | null; origin: SlideLayer["origin"]; note?: string; /** A photo of the brand's materials stands in for the picture that could not be made. */ fromPool?: boolean };


/** What the person reads on a slide whose AI picture could not be made (the provider's own words, then what the slide got instead). */
export function pictureNote(why: string | undefined, photo: boolean): string {
  const reason = (why ?? "картинка не нарисована").replace(/\s*—\s*(шаг делает человек|возьмите своё фото или типографику)\.?$/u, "").replace(/\.$/u, "");
  return `Картинку для слайда нарисовать не удалось: ${reason}. ${photo ? "Взято фото из ваших материалов (по теме)." : "Слайд оформлен типографикой: свой фон можно выбрать вручную."}`;
}

async function resolveBackgrounds(i: BuildInput, brief: Brief, prev: SlideLayer[] | null): Promise<Bg[]> {
  /** undefined = not asked yet; null = pictures can be drawn; text = why they cannot (no money, no key, limit): said on the slide, never silent. */
  let noPicture: string | null | undefined;
  const whyMissing = new Map<number, string>();
  const out: Bg[] = [];
  /** Slides whose picture could not be made: they get a photo of the brand's materials after the loop (typography when there is none). */
  const missing: number[] = [];
  /** Difference hashes of the pictures drawn for this carousel (picture-check.ts: a repeated picture is drawn again once). */
  const drawn: string[] = [];
  /** Pictures drawn in this build (not reused): the vision check looks at them after the loop. */
  const drewNow: { idx: number; assetId: string; subject: string }[] = [];
  for (let idx = 0; idx < i.composition.slides.length; idx++) {
    throwIfCancelled();
    const s = i.composition.slides[idx]!;
    const sig = slideSignature(s.visual as never, i.composition.artDirection);
    const forced = i.forced?.[idx];
    if (forced) { out.push({ assetId: forced.assetId, origin: forced.origin }); continue; }
    const old = prev?.[idx];
    if (old && old.signature === sig && old.strategy === s.visual.strategy && (old.backgroundAssetId || old.origin === null)) {
      out.push({ assetId: old.backgroundAssetId, origin: old.origin, note: old.note }); continue;
    }
    const v = s.visual;
    if (v.strategy === "typographic") { out.push({ assetId: null, origin: null }); continue; }
    if (v.strategy === "catalog-image") {
      const r = await downloadProductPicture(v.imageUrl, i.actorId);
      out.push("asset" in r ? { assetId: r.asset.id, origin: "product" } : { assetId: null, origin: null, note: `${r.error} Слайд сделан типографикой.` });
      continue;
    }
    // generated-context / infographic: Gemini through the gateway
    if (noPicture === undefined) noPicture = await imageUnavailableReason(i.postId);
    if (noPicture) { missing.push(idx); whyMissing.set(idx, noPicture); out.push({ assetId: null, origin: null }); continue; }   // no picture to make: a designed slide with the reason, not an error
    try {
      let reference: string | null = null;
      if (v.strategy === "generated-context" && v.referenceProduct) {
        const r = await downloadProductPicture(v.referenceProduct.imageUrl, i.actorId);
        if ("asset" in r) reference = r.asset.id;
      }
      const { picture: a } = await drawWithCheck(
        (hint) => generateSlidePicture({ prompt: hint ? `${v.prompt}\n${hint}` : v.prompt, artDirection: i.composition.artDirection, referenceAssetId: reference, postId: i.postId, business: brief.business, createdBy: i.actorId, infographic: v.strategy === "infographic" }),
        (asset) => assetBuffer(asset), drawn, () => redrawFits(i.postId, generatedAfter(i.composition.slides, idx)));
      out.push({ assetId: a.id, origin: "ai" });
      drewNow.push({ idx, assetId: a.id, subject: `${s.copy.headline}. ${v.prompt}`.slice(0, 300) });
      if (i.progress) await logEvent(i.postId, "carousel.progress", `pictures ${idx + 1}/${i.composition.slides.length}`).catch(() => undefined);
    } catch (e) {
      if (isRunCancelled(e)) throw e;
      // generation failed: the slide stays a designed slide (type and template graphics); the reason (no money, a limit, a refusal) is said on the slide
      missing.push(idx);
      whyMissing.set(idx, e instanceof AiUnavailable ? e.message : "картинка не получилась с первого раза");
      out.push({ assetId: null, origin: null });
    }
  }
  if (drewNow.length && imageVisionCheckEnabled()) await visionRecheck(i, brief, out, drewNow);
  if (missing.length) {
    try {
      const used = [...out.map((b) => b.assetId), ...(prev ?? []).map((l) => l.backgroundAssetId), ...Object.values(i.forced ?? {}).map((f) => f.assetId)].filter((x): x is string => Boolean(x));
      const picks = await pickBrandPhotos(brief.business, missing.map((k) => { const v = i.composition.slides[k]!.visual; return `${v.prompt} ${i.composition.slides[k]!.copy.headline}`; }), used);
      missing.forEach((k, j) => { const ph = picks[j]; if (ph) out[k] = { assetId: ph.assetId, origin: "user", fromPool: true, note: pictureNote(whyMissing.get(k), true) }; });
    } catch (e) { if (isRunCancelled(e)) throw e; /* no materials to take: the slides stay typographic */ }
    for (const k of missing) if (!out[k]!.note) out[k] = { ...out[k]!, note: pictureNote(whyMissing.get(k), false) };
  }
  return out;
}

/**
 * SA vision check (picture-vision.ts): the pictures drawn in this build, 4 per call; a picture with text, a cut or wrong subject, a frame,
 * a slab or a defect is drawn once more with the reason, only within the image allowance. Any fault keeps the pictures as they are.
 */
async function visionRecheck(i: BuildInput, brief: Brief, out: Bg[], drewNow: { idx: number; assetId: string; subject: string }[]): Promise<void> {
  for (const [b, batch] of visionBatches(drewNow).entries()) {
    let problems: Map<number, string[]>;
    try {
      const input: PictureVisionInput = { postId: i.postId, pictures: batch.map((p) => ({ slide: p.idx + 1, assetId: p.assetId, subject: p.subject })) };
      const r = await runAgent<PictureVisionInput, PictureVisionOutput>("slide_picture_check", { type: "post", id: i.postId }, input, userActor(i.actorId),
        { business: brief.business, idempotencyKey: `pic-check:${i.postId}:${batch.map((p) => p.assetId).join(",")}:${b}`, noManualStep: true });
      if (r.mode !== "ai" || !r.output) continue;
      problems = visionProblems(r.output, input.pictures.map((p) => p.slide));
    } catch (e) { if (isRunCancelled(e)) throw e; console.warn("[carousel] vision check skipped", (e as Error).message); continue; }
    for (const p of batch) {
      const list = (problems.get(p.idx + 1) ?? []) as (keyof typeof VISION_REDRAW_HINT)[];
      if (!list.length || out[p.idx]?.assetId !== p.assetId) continue;
      try {
        if (!(await redrawFits(i.postId, 0))) continue;
        if (i.progress) await logEvent(i.postId, "carousel.redraw", `slide ${p.idx + 1}`).catch(() => undefined);
        const v = i.composition.slides[p.idx]!.visual as { prompt: string; strategy: string };
        const a = await generateSlidePicture({ prompt: `${v.prompt}\n${list.map((k) => VISION_REDRAW_HINT[k]).join(" ")}`, artDirection: i.composition.artDirection, referenceAssetId: null, postId: i.postId, business: brief.business, createdBy: i.actorId, infographic: v.strategy === "infographic" });
        out[p.idx] = { assetId: a.id, origin: "ai" };
      } catch (e) { if (isRunCancelled(e)) throw e; /* the first picture stays */ }
    }
  }
}

/** jsonb does not keep key order: compare layouts with sorted keys. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

const layoutKey = (layout: SlideLayout) => createHash("sha1").update(canon(layout)).digest("hex").slice(0, 20);

async function storeSlide(png: Buffer, name: string, createdBy: string | null, size: { width: number; height: number } = { width: 1080, height: 1350 }): Promise<string> {
  const jpg = await toJpeg(png);
  const key = newKey("out", "jpg");
  await putObject(key, jpg, "image/jpeg");
  const [row] = await db().insert(schema.assets).values({
    kind: "image", storageKey: key, mime: "image/jpeg", bytes: jpg.length, width: size.width, height: size.height, source: "render", originalName: name,
    dataClass: "C1", visibility: "public", createdBy,
  }).returning({ id: schema.assets.id });
  return row!.id;
}

/** The stored picture of a rendered slide (null when it cannot be read: the caller draws the slide again). */
async function storedSlideBuffer(assetId: string): Promise<Buffer | null> {
  try { const a = await getAsset(assetId); return a ? await assetBuffer(a) : null; } catch { return null; }
}

/** The 9:16 frame of a rendered slide (`posts.story_asset_ids`, used by package E for stories). */
async function storeStory(png: Buffer, name: string, createdBy: string | null, safe?: { safeTop: number; safeBottom: number }): Promise<string> {
  const jpg = await toStoryJpeg(png, safe);
  const key = newKey("out", "jpg");
  await putObject(key, jpg, "image/jpeg");
  const [row] = await db().insert(schema.assets).values({
    kind: "image", storageKey: key, mime: "image/jpeg", bytes: jpg.length, width: 1080, height: 1920, source: "render", originalName: name,
    dataClass: "C1", visibility: "public", createdBy,
  }).returning({ id: schema.assets.id });
  return row!.id;
}

export async function buildVersion(i: BuildInput): Promise<{ version: number; quality: PostQuality; layers: SlideLayer[]; outputAssetIds: string[] }> {
  const brief = i.brief ?? await loadBrief({ postId: i.postId });
  const prev = i.prevLayers === undefined ? await currentLayers(i.postId) : i.prevLayers;
  const composition = withDerivedAlt(i.composition);
  const backgrounds = await resolveBackgrounds({ ...i, composition }, brief, prev);
  const asked = (brief.post.carouselOptions ?? null) as { format?: string; design?: string } | null;
  const design: PostDesign | null = i.design ?? (prev?.length ? postDesignOfLayers(prev) : asked?.design ? await requestedPostDesign(brief.kit, asked.design) : await defaultPostDesign(brief.kit));
  const format: CanvasFormat = i.format ?? formatOfLayers(prev) ?? postFormat(brief.post);
  const poolPhotos = backgrounds.flatMap((b, idx) => (b.fromPool && b.assetId ? [{ idx, assetId: b.assetId }] : []));
  const layerInput = { composition, kit: brief.kit, preset: brief.preset, evidence: brief.evidence, backgrounds, design, format };
  const built = buildLayers(layerInput);
  const designed = (l: SlideLayer) => Boolean(l.design && l.design.mode !== "style" && !l.custom);
  const titleScale = Number((brief.kit.typography as { titleScale?: unknown }).titleScale) || undefined;
  const layers = built.map((l, idx): SlideLayer => {
    const ov = i.layouts?.[idx];
    if (ov) return { ...l, layout: ov, custom: true, overflow: undefined, note: backgrounds[idx]?.note };
    const old = prev?.[idx];
    if (old?.custom) {
      // A slide arranged by hand keeps its layout; only the text follows the composition.
      try {
        let lay = patchCopyIntoLayout(old.layout, composition.slides[idx]!.copy, brief.kit.name);
        if (l.backgroundAssetId && !old.backgroundAssetId && l.origin === "user") lay = withPhotoBackground(lay);
        return { ...l, layout: lay, custom: true };
      } catch { return { ...l, note: "Текст не поместился в ваш макет слайда — слайд собран заново по шаблону." }; }
    }
    if (titleScale && designed(l)) {
      // A designed slide was fitted by its design: the owner's title scale only shrinks it, and only when the layout QA stays clean.
      if (titleScale >= 1) return l;
      const scaled = applyTitleScale(l.layout, titleScale);
      return checkLayout(scaled, { fonts: metricsFontResolver, contrast: false }).some((x) => x.severity === "error") ? l : { ...l, layout: scaled };
    }
    return titleScale ? { ...l, layout: applyTitleScale(l.layout, titleScale) } : l;
  });
  // Pictures of unchanged slides are reused as-is (same layout + same background) so a copy edit on slide 2 leaves the others byte-identical.
  const outputIds: string[] = [];
  const storyIds: string[] = [];
  const prevPost = await db().select({ out: schema.posts.outputAssetIds, story: schema.posts.storyAssetIds }).from(schema.posts).where(eq(schema.posts.id, i.postId));
  const prevOut = prevPost[0]?.out ?? [];
  const prevStory = prevPost[0]?.story ?? [];
  // slides are drawn 3 at a time (a design switch redraws all of them: one by one it took a minute and looked frozen)
  const outArr: string[] = new Array(layers.length), storyArr: string[] = new Array(layers.length);
  const drawOne = async (idx: number) => {
    throwIfCancelled();
    let l = layers[idx]!;
    const o = prev?.[idx];
    // A slide the pixel gate changed last time is unchanged when it would be built the same way again (`gatedFrom`): it keeps its look.
    const same = o && (canon(o.layout) === canon(l.layout) || (o.gatedFrom && o.gatedFrom === layoutKey(l.layout)));
    if (o && same && o.gatedFrom && canon(o.layout) !== canon(l.layout)) l = layers[idx] = { ...l, layout: o.layout, gatedFrom: o.gatedFrom, qa: o.qa ?? l.qa };
    if (o && prevOut[idx] && same && o.backgroundAssetId === l.backgroundAssetId) {
      outArr[idx] = prevOut[idx]!;
      // The 9:16 frame of an unchanged slide: kept, or cut from its stored picture (no second render of the layout).
      storyArr[idx] = prevStory.length === prevOut.length && prevStory[idx] ? prevStory[idx]! : await storeStory(await storedSlideBuffer(prevOut[idx]!) ?? await renderLayer(l, { business: brief.business }), `story-${idx + 1}.jpg`, i.actorId, brief.kit.style?.story);
      return;
    }
    let png = await renderLayer(l, { business: brief.business });
    if (designed(l)) {
      // G2, the pixel gate: copy that cannot be read on the real picture gets a plate, then the design's safe variant.
      const gate = await gateSlide({
        slide: idx + 1, layout: l.layout, png, classic: false, fonts: metricsFontResolver,
        render: (layout) => renderLayer({ ...l, layout }, { business: brief.business }),
        alternatives: l.design?.mode === "unique" ? [() => ({ stage: "safe" as const, layout: buildLayers({ ...layerInput, safe: [idx] })[idx]!.layout })] : [],
      });
      if (gate.stage !== "ok" && gate.stage !== "skipped") {
        layers[idx] = { ...l, layout: gate.layout, gatedFrom: layoutKey(l.layout), qa: { ...(l.qa ?? { ok: true, issues: 0, fixes: 0 }), fallback: `pixel-${gate.stage}` } };
        png = gate.png;
      }
    }
    outArr[idx] = await storeSlide(png, `slide-${idx + 1}.jpg`, i.actorId, canvasOf(layers[idx]!.layout));
    if (i.progress) await logEvent(i.postId, "carousel.progress", `slides ${outArr.filter(Boolean).length}/${layers.length}`).catch(() => undefined);
    storyArr[idx] = await storeStory(png, `story-${idx + 1}.jpg`, i.actorId, brief.kit.style?.story);
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, layers.length) }, async () => { while (next < layers.length) await drawOne(next++); }));
  outputIds.push(...outArr);
  storyIds.push(...storyArr);
  if (i.progress) await logEvent(i.postId, "carousel.checks").catch(() => undefined);
  const manual = i.source !== "ai";
  const quality = assessVersion({
    composition, caption: i.caption, layers, version: 0, manual, brandColors: brief.kit.palette,
    brief: qualityBriefOf(brief, i.instruction ?? ""),
  });
  throwIfCancelled();
  const version = await withTx(async (tx) => {
    const [cur] = await tx.select({ v: schema.posts.currentVersion, caption: schema.posts.caption, status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, i.postId)).for("update");
    // «Остановить» wins over a late result: a cancelled run commits no version (checked under the post's row lock)
    await assertRunAlive(i.postId, tx);
    if (i.expectedVersion !== undefined) assertBaseVersion(cur?.v ?? 0, i.expectedVersion);
    const [last] = await tx.select({ v: schema.postVersions.version }).from(schema.postVersions).where(eq(schema.postVersions.postId, i.postId)).orderBy(desc(schema.postVersions.version)).limit(1);
    const v = Math.max(cur?.v ?? 0, last?.v ?? 0) + 1;
    quality.version = v;
    await tx.insert(schema.postVersions).values({
      postId: i.postId, version: v, caption: i.caption, language: composition.language, composition: composition as never, layers: layers as never,
      outputAssetIds: outputIds, source: i.source, instruction: i.instruction ?? null, aiRunId: i.aiRunId ?? null, createdBy: i.actorId,
    });
    await tx.update(schema.posts).set({
      composition: composition as never, caption: i.caption, language: composition.language, outputAssetIds: outputIds, storyAssetIds: storyIds, coverAssetId: outputIds[0] ?? null,
      currentVersion: v, preset: brief.preset, quality: quality as never, error: null, updatedAt: new Date(), ...(i.hashtags ? { hashtags: i.hashtags } : {}),
      ...(["draft", "generating", "rejected", "failed", "pending_approval"].includes(cur?.status ?? "")
        // Заготовка без единого своего слова не становится «Готов»: иначе она попадает в «На проверке» и в счётчики.
        ? { status: hasRealText(composition, i.caption) ? "ready" as const : "draft" as const } : {}),
      lessonSnapshot: { lessons: brief.lessons, at: new Date().toISOString() } as never,
    }).where(eq(schema.posts.id, i.postId));
    const actor = i.actorId ? { kind: "user" as const, id: i.actorId } : { kind: "system" as const };
    await mutate(tx, {
      entityType: "post", entityId: i.postId, actor, action: "update", aiRunId: i.aiRunId ?? null,
      changes: { ...diff({ caption: cur?.caption }, { caption: i.caption }), currentVersion: [v - 1, v] },
    });
    await emit(tx, "post.version_created", { data: { postId: i.postId, version: v, source: i.source }, entity: { type: "post", id: i.postId }, business: brief.business, actor, dedupeKey: `post.version:${i.postId}:${v}` });
    return v;
  });
  // The brand's photos that stood in for pictures are recorded as used by these slides (the pool shows where a material went).
  for (const p of poolPhotos) await recordPostUsage(db(), i.postId, [p.assetId], "slide_bg", p.idx).catch(() => undefined);
  return { version, quality, layers, outputAssetIds: outputIds };
}

setCommitter(async (out: ComposerOutput, o) => {
  const composition = toComposition(out);
  await logEvent(o.postId, "carousel.images").catch(() => undefined);
  // «Пост из фото» (origin `photo`): the person's own photos are the backgrounds of the first slides.
  const fill = o.instruction ? null : await photoFill(o.postId, composition, { canGenerate: await isGeminiImageReady(o.postId) });
  await buildVersion({
    postId: o.postId, composition: fill?.composition ?? composition, caption: out.caption, source: o.source === "ai" ? "ai" : "manual",
    instruction: o.instruction, aiRunId: o.aiRunId, actorId: o.actorId, ...(fill ? { forced: fill.forced } : {}), progress: true,
  });
});
