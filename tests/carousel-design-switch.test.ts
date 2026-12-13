/**
 * «Дизайн» of a carousel changes EVERY slide: slides with the person's own photo, with an AI picture, arranged by hand (custom)
 * and typographic ones; every template, «Авто», «Стиль бренда», «Другой вариант». Fixture clients, no network.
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
let pipe: typeof import("@/lib/content/carousel/pipeline"), ver: typeof import("@/lib/content/carousel/versions"), build: typeof import("@/lib/content/carousel/build"), design: typeof import("@/lib/content/carousel/design");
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
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера дома. Подберём освещение под вашу комнату.", slides: SLIDES.map((s) => ({ ...s, sourceUrl: "", imageUrl: "", claims: [] })) });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); ver = await import("@/lib/content/carousel/versions"); build = await import("@/lib/content/carousel/build"); design = await import("@/lib/content/carousel/design");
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

async function photoAsset(): Promise<string> {
  const st = await import("@/lib/storage");
  const key = `t/${Math.random()}.png`;
  await st.putObject(key, PNG, "image/png");
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass: "C1", visibility: "public" }).returning();
  return a!.id;
}

/** slide 1 = AI picture, slide 2 = arranged by hand (custom), slide 3 = the person's photo, slide 4 = typographic. */
async function mixedPost() {
  const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId });
  await pipe.generateCarousel(post.id, actor(ownerId));
  const layers0 = (await build.currentLayers(post.id))!;
  expect(layers0[0]!.origin).toBe("ai");
  const photo = await photoAsset();
  await ver.setSlideBackground(post.id, 3, photo, actor(ownerId));
  // slide 2 arranged by hand: same layout, flagged custom (what the layer editor does)
  const { composition, post: p } = await ver.editable(post.id);
  const cur = (await build.currentLayers(post.id))!;
  const keep = Object.fromEntries(cur.map((l, i) => [i, { assetId: l.backgroundAssetId, origin: l.origin }]));
  await build.buildVersion({ postId: post.id, composition, caption: p.caption, source: "edit", actorId: ownerId, forced: keep as never, layouts: { 1: cur[1]!.layout } });
  const now = (await build.currentLayers(post.id))!;
  expect(now[1]!.custom).toBe(true);
  expect(now[2]!.origin).toBe("user");
  return { id: post.id, photo };
}

const sameLook = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

describe("design switch reaches every slide", () => {
  it("every template: all 4 slides take the design, photos / AI picture / typography keep their pictures, hand arrangement is dropped", async () => {
    const { id, photo } = await mixedPost();
    const before = (await build.currentLayers(id))!;
    let prevOut = (await D().select().from(S().posts).where(eq(S().posts.id, id)))[0]!.outputAssetIds;
    for (const t of design.PICKABLE_TEMPLATES) {
      await ver.setDesign(id, { choice: t }, actor(ownerId));
      const layers = (await build.currentLayers(id))!;
      expect(layers.length).toBe(4);
      for (const l of layers) {
        expect(l.design, `${t} slide ${l.slide}`).toMatchObject({ mode: "template", template: t });
        expect(l.custom, `${t} slide ${l.slide} custom`).toBeFalsy();
      }
      expect(layers[0]!.origin).toBe("ai"); expect(layers[0]!.backgroundAssetId).toBe(before[0]!.backgroundAssetId);
      expect(layers[2]!.origin).toBe("user"); expect(layers[2]!.backgroundAssetId).toBe(photo);
      expect(layers[1]!.backgroundAssetId).toBeNull();
      const [p] = await D().select().from(S().posts).where(eq(S().posts.id, id));
      expect(p!.outputAssetIds.length).toBe(4); expect(p!.storyAssetIds.length).toBe(4);
      // every slide is a NEW picture (none stayed in the old look)
      p!.outputAssetIds.forEach((a, i) => expect(a, `${t} slide ${i + 1} redrawn`).not.toBe(prevOut[i]));
      prevOut = p!.outputAssetIds;
    }
  }, 240_000);

  it("«Стиль бренда», «Авто», «Другой вариант» also apply to all slides", async () => {
    const { id } = await mixedPost();
    await ver.setDesign(id, { choice: "style" }, actor(ownerId));
    let layers = (await build.currentLayers(id))!;
    expect(layers.every((l) => !l.design || l.design.mode === "style")).toBe(true);
    expect(layers.every((l) => !l.custom)).toBe(true);
    await ver.setDesign(id, { choice: "auto" }, actor(ownerId));
    layers = (await build.currentLayers(id))!;
    expect(layers.every((l) => l.design?.mode === "unique" && !l.custom)).toBe(true);
    const r0 = (layers[0]!.design as { reroll: number }).reroll;
    expect(layers.every((l) => sameLook(l.design, layers[0]!.design))).toBe(true);
    await ver.setDesign(id, { choice: "reroll" }, actor(ownerId));
    layers = (await build.currentLayers(id))!;
    expect(layers.every((l) => l.design?.mode === "unique" && (l.design as { reroll: number }).reroll === r0 + 1)).toBe(true);
    expect(layers.every((l) => sameLook(l.design, layers[0]!.design))).toBe(true);
    expect(layers[2]!.origin).toBe("user");
  }, 240_000);
});

describe("the person changes what is behind one slide", () => {
  it("design / generated picture / brand photo; the other slides keep their pictures", async () => {
    const { id, photo } = await mixedPost();
    const before = (await build.currentLayers(id))!;
    await ver.setSlideSource(id, 4, "ai", actor(ownerId));
    let l = (await build.currentLayers(id))!;
    expect(l[3]!.origin).toBe("ai"); expect(l[3]!.backgroundAssetId).toBeTruthy();
    expect(l[0]!.backgroundAssetId).toBe(before[0]!.backgroundAssetId); expect(l[2]!.backgroundAssetId).toBe(photo);
    await ver.setSlideSource(id, 4, "design", actor(ownerId));
    l = (await build.currentLayers(id))!;
    expect(l[3]!.backgroundAssetId).toBeNull(); expect(l[2]!.backgroundAssetId).toBe(photo);
    await expect(ver.setSlideSource(id, 4, "brand-photo", actor(ownerId))).rejects.toThrow(/нет подходящего по теме фото/);
    const st = await import("@/lib/storage");
    const key = `pool/2026/12/${Math.random()}.png`; await st.putObject(key, PNG, "image/png");
    const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass: "C2", visibility: "private" }).returning();
    await D().insert(S().materialItems).values({ kind: "photo", assetId: a!.id, business: "polar", state: "ready", peopleState: "none", peopleSource: "human", rights: "own" });
    await ver.setSlideSource(id, 4, "brand-photo", actor(ownerId));
    l = (await build.currentLayers(id))!;
    expect(l[3]).toMatchObject({ origin: "user", backgroundAssetId: a!.id });
  }, 120_000);
  it("generation unavailable: a clear refusal, the slide is untouched", async () => {
    const { id } = await mixedPost();
    delete process.env.GEMINI_API_KEY; envm.resetEnvCache(); gem.setGeminiFixture(null);
    await expect(ver.setSlideSource(id, 4, "ai", actor(ownerId))).rejects.toThrow(/сейчас сделать нельзя/);
    expect((await build.currentLayers(id))![3]!.backgroundAssetId).toBeNull();
  }, 120_000);
});
