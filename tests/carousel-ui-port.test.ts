/**
 * SA → panel port of the carousel screens (office/ui-carousel.md, WP2–WP5), checked end to end with fixture clients (no network):
 *  WP2 «Формат» 4:5 / 1:1 / 9:16 travels from the request to the layouts, the rendered JPEGs (1080×1350 / 1080×1080 / 1080×1920),
 *      the story frames and the default delivery format (Stories 9:16 → story only); every look of the gallery builds in every format.
 *  WP3 «Дизайн» gallery: live layouts for «Уникальный» (3 slides), «Стиль бренда», every template and «Мои стили» in both kinds, no AI run;
 *      «Мои стили»: save, rename, «для следующих», delete; a saved style and a «Доработать» variant become new versions.
 *  WP4 creation screen: the run's events give stages and a percent (100 % when done), «Остановлено» after cancel.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const GEMINI_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs";
let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), ver: typeof import("@/lib/content/carousel/versions"), build: typeof import("@/lib/content/carousel/build");
let gallery: typeof import("@/lib/content/carousel/gallery"), store: typeof import("@/lib/content/carousel/design-store"), progress: typeof import("@/lib/content/carousel/progress");
let deliveries: typeof import("@/lib/content/publish/deliveries"), render: typeof import("@/lib/content/carousel/render"), refine: typeof import("@/lib/content-core/carousel-design/refine");
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = (id: string) => ({ kind: "user" as const, id });
let ownerId = "", PNG: Buffer;

const SLIDES = [
  { role: "hook", headline: "Тёплый вечер дома", body: "Как создать уют за один вечер", kicker: "Идея", accent: "Тёплый", cta: "", visual: "generated-context", visualPrompt: "Уютная гостиная вечером, мягкий свет" },
  { role: "benefit", headline: "Мягкий свет", body: "Одна лампа меняет всю комнату", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Тёмный фон с тёплым градиентом" },
  { role: "benefit", headline: "Живые материалы", body: "Дерево и лён создают спокойствие", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Светлый фон" },
  { role: "cta", headline: "Приходите к нам", body: "Подберём свет для вашего дома", kicker: "", accent: "", cta: "Записаться", visual: "typographic", visualPrompt: "Фон бренда" },
];
// every carousel gets its own cover headline (the composer check refuses a repeat of a recent carousel of the brand)
const COVERS = ["Тёплый вечер дома", "Уют за один вечер", "Свет для спальни", "Шторы для гостиной", "Спокойный дом"];
let made_n = 0;
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера дома.", slides: SLIDES.map((s, i) => ({ ...s, ...(i === 0 ? { headline: COVERS[made_n % COVERS.length]! } : {}), sourceUrl: "", imageUrl: "", claims: [] })) });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); ver = await import("@/lib/content/carousel/versions"); build = await import("@/lib/content/carousel/build");
  gallery = await import("@/lib/content/carousel/gallery"); store = await import("@/lib/content/carousel/design-store"); progress = await import("@/lib/content/carousel/progress");
  deliveries = await import("@/lib/content/publish/deliveries"); render = await import("@/lib/content/carousel/render"); refine = await import("@/lib/content-core/carousel-design/refine");
  PNG = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335577" } }).png().toBuffer();
});
afterAll(async () => { gem.setGeminiFixture(null); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; process.env.GEMINI_API_KEY = GEMINI_KEY; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  client.setFixtureClient(fixture(() => output()).client as never);
  gem.setGeminiFixture({ async generateContent() { return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } }; } } as never);
});

const SIZE = { "4:5": 1350, "1:1": 1080, "9:16": 1920 } as const;

async function made(format: "4:5" | "1:1" | "9:16", design?: string) {
  const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, format, ...(design ? { design } : {}) });
  const r = await pipe.generateCarousel(post.id, actor(ownerId));
  made_n++;
  if (r.mode !== "ai") console.log("GEN", JSON.stringify(r));
  expect(r.error).toBeUndefined();
  expect(r.mode).toBe("ai");
  const [p] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
  return p!;
}

describe("WP2 «Формат»: from the request to the files and the delivery", () => {
  for (const format of ["4:5", "1:1", "9:16"] as const) {
    it(`${format}: layouts, rendered slides and story frames have the format's size`, async () => {
      const p = await made(format);
      expect(p.carouselOptions?.format).toBe(format);
      const layers = (await build.currentLayers(p.id))!;
      for (const l of layers) expect(l.layout.canvas?.height ?? 1350).toBe(SIZE[format]);
      const assets = await D().select().from(S().assets);
      const byId = new Map(assets.map((a) => [a.id, a]));
      for (const id of p.outputAssetIds) expect([byId.get(id)!.width, byId.get(id)!.height]).toEqual([1080, SIZE[format]]);
      for (const id of p.storyAssetIds) expect([byId.get(id)!.width, byId.get(id)!.height]).toEqual([1080, 1920]);
      // the real JPEG has the size too (not only the row)
      const st = await import("@/lib/storage");
      const meta = await sharp(await st.getObject(byId.get(p.outputAssetIds[0]!)!.storageKey)).metadata();
      expect([meta.width, meta.height]).toEqual([1080, SIZE[format]]);
      expect(deliveries.defaultFormat(p)).toBe(format === "9:16" ? "story" : "feed");
      // a later design switch keeps the format
      await ver.setDesign(p.id, { choice: "steps" }, actor(ownerId));
      for (const l of (await build.currentLayers(p.id))!) expect(l.layout.canvas?.height ?? 1350).toBe(SIZE[format]);
    }, 120_000);
  }

  it("every look builds in every format, Stories keep text out of the app bars", async () => {
    const kit = await (await import("@/lib/content/carousel/brand")).getKit("homestory");
    const looks = [{ mode: "style" as const }, { mode: "template" as const, template: "editorial" as const }, { mode: "template" as const, template: "steps" as const }, (await store.designForChoice("unique", kit, null))];
    const composition = { language: "ru", artDirection: "", slides: SLIDES.map((s) => ({ role: s.role, copy: { headline: s.headline, body: s.body, ...(s.cta ? { cta: s.cta } : {}) }, visual: { strategy: "typographic", prompt: "x" } })) } as never;
    for (const format of ["1:1", "9:16"] as const) for (const design of looks) {
      const layers = render.buildLayers({ composition, kit, preset: "auto" as never, evidence: [], backgrounds: SLIDES.map(() => ({ assetId: null, origin: null })), design, format });
      for (const l of layers) {
        expect(l.layout.canvas?.height, `${design.mode} ${format}`).toBe(SIZE[format]);
        expect(l.overflow ?? false, `${design.mode} ${format}`).toBe(false);
        if (format === "9:16") for (const e of l.layout.elements) if (e.kind === "text" && !e.hidden && (e.id === "headline" || e.id === "body")) expect(e.y, `${design.mode} ${e.id}`).toBeGreaterThan(250);
      }
      const png = await render.renderLayer(layers[1]!);
      const m = await sharp(png).metadata();
      expect([m.width, m.height]).toEqual([1080, SIZE[format]]);
    }
  }, 120_000);
});

describe("WP3 «Дизайн» gallery and «Мои стили»", () => {
  it("lays out every look in the brand's colours for the chosen format, both kinds, without any AI run", async () => {
    const before = (await D().select().from(S().aiRuns)).length;
    const v = await gallery.galleryView({ business: "polar", format: "9:16", language: "ru", request: "Скидки на криотерапию" });
    expect(v.unique.slides.P.cover && v.unique.slides.P.middle && v.unique.slides.P.closing && v.unique.slides.S.cover).toBeTruthy();
    expect(v.unique.slides.P.cover!.canvas?.height).toBe(1920);
    expect(v.templates.length).toBeGreaterThanOrEqual(8);
    for (const look of [v.style, ...v.templates]) { expect(look.slides.P.cover, look.key).toBeTruthy(); expect(look.slides.S.cover, look.key).toBeTruthy(); }
    expect(v.faces).toContain("@font-face");
    expect((await D().select().from(S().aiRuns)).length).toBe(before);
    // the headline of the sample is the first sentence of the request (SA sampleCopy)
    const heads = (v.unique.slides.S.cover!.elements as { id: string; text?: string }[]).filter((x) => x.text).map((x) => x.text!.toLowerCase());
    expect(heads.join(" ")).toContain("скидки");
  }, 60_000);

  it("save → rename → use for the next → a new carousel gets it → delete falls back to the own design", async () => {
    const p = await made("4:5", "unique");
    const cur = store.postDesignOfLayers(await build.currentLayers(p.id));
    expect(cur?.mode).toBe("unique");
    const dna = (cur as { dna: { hash: string } }).dna;
    const saved = await store.saveStyle("polar", { dna, name: "" }, actor(ownerId));
    expect(saved.name.length).toBeGreaterThan(0);
    expect((await store.saveStyle("polar", { dna }, actor(ownerId))).hash).toBe(saved.hash); // the same look twice = one entry
    await store.renameStyle("polar", saved.hash, "Тёплый журнал", actor(ownerId));
    const view = await gallery.galleryView({ business: "polar", format: "4:5", current: cur });
    expect(view.saved.map((s) => s.name)).toEqual(["Тёплый журнал"]);
    expect(view.current?.savedHash).toBe(saved.hash);
    await store.pinBrandDesign("polar", { mode: "saved", hash: saved.hash }, actor(ownerId));
    const next = await made("1:1");
    const look = store.postDesignOfLayers(await build.currentLayers(next.id)) as { mode: string; dna: { hash: string } };
    expect(look.mode).toBe("unique");
    expect(look.dna.hash).toBe(saved.hash);
    await store.removeStyle("polar", saved.hash, actor(ownerId));
    const kit = await (await import("@/lib/content/carousel/brand")).getKit("polar");
    expect(kit.carouselStyles).toEqual([]);
    expect(kit.carouselDesign).toEqual({ mode: "unique", reroll: 0 });
  }, 180_000);

  it("a saved style and a «Доработать» variant are applied as new versions; text and pictures stay", async () => {
    const p = await made("4:5", "unique");
    const layers0 = (await build.currentLayers(p.id))!;
    const cur = store.postDesignOfLayers(layers0) as { dna: import("@/lib/content-core/carousel-design/dna/types").Dna };
    const variants = refine.refineVariants(cur.dna, { chips: ["layout"] });
    expect(variants.length).toBeGreaterThan(0);
    const r = await ver.setDesign(p.id, { choice: "variant", dna: variants[0] as never }, actor(ownerId));
    const after = (await build.currentLayers(p.id))!;
    expect(r.version).toBeGreaterThan(p.currentVersion);
    expect(after.map((l) => l.backgroundAssetId)).toEqual(layers0.map((l) => l.backgroundAssetId));
    expect((store.postDesignOfLayers(after) as { dna: { composition: { archetype: string } } }).dna.composition.archetype).not.toBe(cur.dna.composition.archetype);
    const st = await store.saveStyle("polar", { dna: cur.dna, name: "Первый" }, actor(ownerId));
    await ver.setDesign(p.id, { choice: `saved:${st.hash}` }, actor(ownerId));
    expect((store.postDesignOfLayers(await build.currentLayers(p.id)) as { dna: { hash: string } }).dna.hash).toBe(st.hash);
  }, 180_000);
});

describe("WP4 creation screen: stages and percent from the run's own events", () => {
  it("a finished run is at «Готово» 100 %, with picture and slide progress on the way", async () => {
    const p = await made("4:5");
    const ev = await D().select().from(S().postEvents).where(eq(S().postEvents.postId, p.id));
    const types = ev.map((e) => e.type);
    for (const t of ["carousel.brief", "carousel.compose", "carousel.images", "carousel.progress", "carousel.checks", "carousel.done"]) expect(types).toContain(t);
    const g = progress.generationProgress(ev.map((e) => ({ type: e.type, message: e.message, at: e.createdAt })));
    expect(g).toMatchObject({ stage: 3, percent: 100, ended: "done" });
  }, 120_000);

  it("pure: stages, creeping percent, redraw, cancel and the ETA / error hints", () => {
    const at = (s: number) => new Date(1_000_000 + s * 1000).toISOString();
    const e = (type: string, s: number, message = "") => ({ type: `carousel.${type}`, message, at: at(s) });
    expect(progress.generationProgress([]).stage).toBe(0);
    const run = [e("brief", 0), e("compose", 1)];
    expect(progress.generationProgress(run, Date.parse(at(1)))).toMatchObject({ stage: 1, percent: 10 });
    expect(progress.generationProgress(run, Date.parse(at(71))).percent).toBe(40);
    const pics = [...run, e("images", 40), e("progress", 50, "pictures 2/4")];
    expect(progress.generationProgress(pics)).toMatchObject({ stage: 2, percent: 60 });
    expect(progress.generationProgress([...pics, e("progress", 60, "slides 4/4")]).percent).toBe(95);
    expect(progress.generationProgress([...pics, e("redraw", 55, "slide 2")]).redraw).toBe(true);
    expect(progress.generationProgress([...pics, e("cancelled", 70)])).toMatchObject({ ended: "cancelled" });
    // an older finished run does not count: the run starts at its last «brief»
    expect(progress.generationProgress([e("brief", 0), e("done", 5), e("brief", 10)]).ended).toBeNull();
    expect([progress.etaKind(60_000), progress.etaKind(130_000), progress.etaKind(250_000)]).toEqual(["usual", "minute", "long"]);
    expect(progress.errorHintKind("Дневной лимит расходов на ИИ исчерпан")).toBe("limit");
    expect(progress.errorHintKind("Сборка прервалась (сервер перезапускался).")).toBe("interrupted");
  });

  it("«Остановить» ends the run as cancelled and the post keeps its request", async () => {
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, format: "9:16" });
    await pipe.queueGenerate(post.id, { actorId: ownerId });
    await (await import("@/lib/posts")).logEvent(post.id, "carousel.brief");
    await pipe.cancelCarousel(post.id, actor(ownerId));
    const ev = await D().select().from(S().postEvents).where(eq(S().postEvents.postId, post.id));
    expect(progress.generationProgress(ev.map((x) => ({ type: x.type, message: x.message, at: x.createdAt }))).ended).toBe("cancelled");
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
    expect(p!.status).toBe("draft");
    expect(p!.brief).toBe("Карусель про уют");
  });
});

describe("controller fixes: one version per save, Stories only as stories", () => {
  it("hand edits of two slides are saved as ONE version", async () => {
    const p = await made("4:5");
    const r = await ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Мягкий тёплый свет" } }, { slide: 3, patch: { body: "Лён и дерево дают покой" } }], actor(ownerId));
    expect(r.version).toBe(p.currentVersion + 1);
    const c = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!.composition as { slides: { copy: { headline: string; body: string } }[] };
    expect(c.slides[1]!.copy.headline).toBe("Мягкий тёплый свет");
    expect(c.slides[2]!.copy.body).toBe("Лён и дерево дают покой");
  }, 120_000);

  it("a Stories 9:16 carousel cannot be forced into the feed", async () => {
    const p = await made("9:16");
    const posts = await import("@/lib/posts");
    await expect(posts.approvePost(p.id, new Date(Date.now() + 3 * 3600_000), "owner", { format: "feed", userId: ownerId })).rejects.toThrow(/только как сторис/);
  }, 120_000);
});

describe("re-check fixes: alt text in the slide editor (D2) and no silent overwrite between tabs (D4)", () => {
  it("D2: the alt text typed in «Текст» is saved with the version and goes into the editor view, the ZIP and the publish package", async () => {
    const p = await made("4:5");
    const ed = await import("@/lib/content/editor/edit");
    const r = await ed.saveLayers(p.id, [{ slide: 2, alt: "  Лампа на столе   у окна, тёплый свет " }], actor(ownerId), p.currentVersion);
    expect(r).toMatchObject({ unchanged: false, version: p.currentVersion + 1 });
    const c = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!.composition as { slides: { copy: { alt?: string } }[] };
    expect(c.slides[1]!.copy.alt).toBe("Лампа на столе у окна, тёплый свет");
    const view = await (await import("@/lib/content/editor/view")).loadEditorView(p.id, { userId: ownerId, role: "owner", businesses: ["polar", "homestory"] } as never);
    expect(view!.slides[1]!.alt).toBe("Лампа на столе у окна, тёплый свет");
    const zip = await (await import("@/lib/content/carousel/export")).exportPost(p.id, "zip");
    expect(zip.alts[1]).toBe("Лампа на столе у окна, тёплый свет");
    const { carouselAltTexts } = await import("@/lib/content-core/carousel-alt-text");
    expect(carouselAltTexts(c as never)[1]).toBe("Лампа на столе у окна, тёплый свет");
    // the same alt again = nothing to save; a text change without an alt edit derives the alt from the new text
    expect(await ed.saveLayers(p.id, [{ slide: 2, alt: "Лампа на столе у окна, тёплый свет" }], actor(ownerId))).toMatchObject({ unchanged: true });
    const layers = await build.currentLayers(p.id);
    const { updateLayoutElement } = await import("@/lib/content-core/carousel-layout");
    const l3 = updateLayoutElement(layers![2]!.layout, "headline", { text: "Лён и дуб" });
    await ed.saveLayers(p.id, [{ slide: 3, layout: l3 }], actor(ownerId));
    const c2 = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!.composition as { slides: { copy: { alt?: string } }[] };
    expect(c2.slides[2]!.copy.alt?.startsWith("Лён и дуб")).toBe(true);
    expect(c2.slides[1]!.copy.alt).toBe("Лампа на столе у окна, тёплый свет");
    await expect(ed.saveLayers(p.id, [{ slide: 1, alt: "x".repeat(301) }], actor(ownerId))).rejects.toThrow(/длиннее 300/);
  }, 120_000);

  it("D4: a save from a tab that edited an older version is refused with «Карусель уже изменилась», nothing is written", async () => {
    const p = await made("4:5");
    const base = p.currentVersion;
    const ed = await import("@/lib/content/editor/edit");
    // tab A saves first
    await ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Из вкладки А" } }], actor(ownerId), base);
    const after = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!;
    expect(after.currentVersion).toBe(base + 1);
    // tab B still shows `base`: its text save, layer save and caption save are refused
    const conflict = { httpStatus: 409, extra: { code: "version_conflict", version: base + 1 } };
    await expect(ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Из вкладки Б" } }], actor(ownerId), base)).rejects.toMatchObject(conflict);
    await expect(ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Из вкладки Б" } }], actor(ownerId), base)).rejects.toThrow(/Карусель уже изменилась/);
    const layers = await build.currentLayers(p.id);
    const { updateLayoutElement } = await import("@/lib/content-core/carousel-layout");
    await expect(ed.saveLayers(p.id, [{ slide: 2, layout: updateLayoutElement(layers![1]!.layout, "headline", { fontSize: 70 }) }], actor(ownerId), base)).rejects.toMatchObject(conflict);
    await expect(ed.saveLayers(p.id, [{ slide: 2, alt: "Из вкладки Б" }], actor(ownerId), base)).rejects.toMatchObject(conflict);
    await expect(ver.editCaption(p.id, "Подпись из вкладки Б", undefined, actor(ownerId), base)).rejects.toMatchObject(conflict);
    const now = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!;
    expect(now.currentVersion).toBe(base + 1);
    expect((now.composition as { slides: { copy: { headline: string } }[] }).slides[1]!.copy.headline).toBe("Из вкладки А");
    expect(now.caption).toBe(after.caption);
    // with the latest version the same save goes through
    await expect(ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Из вкладки Б" } }], actor(ownerId), base + 1)).resolves.toMatchObject({ version: base + 2 });
  }, 120_000);

  it("D4: a race of two saves from the same base: the row lock lets exactly one through", async () => {
    const p = await made("4:5");
    const base = p.currentVersion;
    const rs = await Promise.allSettled([
      ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Первая вкладка" } }], actor(ownerId), base),
      ver.editSlides(p.id, [{ slide: 3, patch: { headline: "Вторая вкладка" } }], actor(ownerId), base),
    ]);
    expect(rs.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect((rs.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ httpStatus: 409 });
    expect((await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!.currentVersion).toBe(base + 1);
  }, 120_000);

  it("D4: through the route: POST {action:'edits', version: stale} → 409 with code version_conflict", async () => {
    const p = await made("4:5");
    await ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Из вкладки А" } }], actor(ownerId));
    const flags = await import("@/lib/auth/flags"); await flags.setFeatureFlag("content.carousel", true); flags.clearFeatureFlagCache();
    const auth = await import("@/lib/auth");
    const spy = vi.spyOn(auth, "requireSession").mockResolvedValue({ userId: ownerId, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: {}, approveLimitCents: null, features: {} } as never);
    try {
      const route = await import("@/app/api/content/carousel/[id]/route");
      const res = await route.POST(new Request(`http://x/api/content/carousel/${p.id}`, { method: "POST", body: JSON.stringify({ action: "edits", version: p.currentVersion, edits: [{ slide: 2, patch: { headline: "Из вкладки Б" } }] }) }), { params: Promise.resolve({ id: p.id }) });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "version_conflict", error: expect.stringMatching(/Карусель уже изменилась/) });
    } finally { spy.mockRestore(); }
  }, 120_000);
});

describe("third check: the person's alt survives later edits (F1), caption conflict writes nothing (F2)", () => {
  const comp = async (id: string) => ((await D().select().from(S().posts).where(eq(S().posts.id, id)))[0]!.composition as { slides: { copy: { headline: string; body: string; alt?: string } }[] }).slides.map((x) => x.copy);

  it("F1: own alt kept after moving / resizing the headline and after a text edit of the SAME slide; a derived alt follows the new text", async () => {
    const p = await made("4:5");
    const ed = await import("@/lib/content/editor/edit");
    const { updateLayoutElement, moveLayoutElement } = await import("@/lib/content-core/carousel-layout");
    const OWN = "Лампа на столе у окна";
    await ed.saveLayers(p.id, [{ slide: 2, alt: OWN }], actor(ownerId));
    expect((await comp(p.id))[1]!.alt).toBe(OWN);
    // canvas: size and position of the headline of slide 2
    let l = (await build.currentLayers(p.id))![1]!.layout;
    l = moveLayoutElement(updateLayoutElement(l, "headline", { fontSize: 60 }), "headline", 0, 20);
    const rr = await ed.saveLayers(p.id, [{ slide: 2, layout: l }], actor(ownerId));
    expect(rr.unchanged).toBe(false);
    expect((await comp(p.id))[1]!.alt).toBe(OWN);
    // canvas: the text of the same slide
    l = updateLayoutElement((await build.currentLayers(p.id))![1]!.layout, "headline", { text: "Свет по-новому" });
    await ed.saveLayers(p.id, [{ slide: 2, layout: l }], actor(ownerId));
    expect((await comp(p.id))[1]!.alt).toBe(OWN);
    // text form: one slide and several slides
    await ver.editSlide(p.id, 2, { body: "Одна лампа — и вечер другой" }, actor(ownerId));
    expect((await comp(p.id))[1]!.alt).toBe(OWN);
    await ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Мягкий вечерний свет" } }, { slide: 3, patch: { headline: "Лён и дуб" } }], actor(ownerId));
    const c = await comp(p.id);
    expect(c[1]!.alt).toBe(OWN);
    // slide 3 had the derived alt: it follows the new text
    expect(c[2]!.alt?.startsWith("Лён и дуб")).toBe(true);
    // canvas text change of a slide with a derived alt: re-derived too
    l = updateLayoutElement((await build.currentLayers(p.id))![3]!.layout, "headline", { text: "Ждём вас" });
    await ed.saveLayers(p.id, [{ slide: 4, layout: l }], actor(ownerId));
    expect((await comp(p.id))[3]!.alt?.startsWith("Ждём вас")).toBe(true);
  }, 180_000);

  it("F2: a caption save that loses the race under the row lock writes neither the caption nor the hashtags", async () => {
    const p = await made("4:5");
    const base = p.currentVersion;
    const before = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!;
    // another tab saves between the early check and the locked commit: simulated by the version moving while the caption renders
    const rs = await Promise.allSettled([
      ver.editSlides(p.id, [{ slide: 2, patch: { headline: "Из вкладки А" } }], actor(ownerId), base),
      ver.editCaption(p.id, "Подпись из вкладки Б", ["#вкладкаБ"], actor(ownerId), base),
    ]);
    expect(rs.filter((r) => r.status === "fulfilled").length).toBe(1);
    const now = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!;
    if (rs[1]!.status === "rejected") {
      expect((rs[1] as PromiseRejectedResult).reason).toMatchObject({ httpStatus: 409 });
      expect(now.caption).toBe(before.caption);
      expect(now.hashtags).toEqual(before.hashtags);
    } else {
      expect(now.hashtags).toEqual(["#вкладкаБ"]);
    }
    // stale base on its own: nothing written at all
    await expect(ver.editCaption(p.id, "Ещё подпись", ["#другой"], actor(ownerId), base)).rejects.toMatchObject({ httpStatus: 409 });
    const after = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!;
    expect(after.hashtags).toEqual(now.hashtags);
    expect(after.caption).toBe(now.caption);
    // with the current version caption and hashtags go in together with the new version
    const r = await ver.editCaption(p.id, "Новая подпись", ["#новый"], actor(ownerId), after.currentVersion);
    const fin = (await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0]!;
    expect(fin.currentVersion).toBe(r.version);
    expect(fin.hashtags).toEqual(["#новый"]);
    expect(fin.caption).toBe("Новая подпись");
  }, 180_000);
});

