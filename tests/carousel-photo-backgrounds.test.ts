/**
 * Photos as slide backgrounds: (1) photos picked in the studio fill the first slides; (2) when pictures cannot be made (no key / limit),
 * slides take photos of the brand's materials — only the right ones (this business or «Общее», ready, no people, no minors, own rights).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), build: typeof import("@/lib/content/carousel/build"), pool: typeof import("@/lib/content/carousel/brand-photos");
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = (id: string) => ({ kind: "user" as const, id });
let ownerId = "", PNG: Buffer;

const SLIDES = [
  { role: "hook", headline: "Тёплый вечер дома", body: "Как создать уют за один вечер", kicker: "Идея", accent: "Тёплый", cta: "", visual: "generated-context", visualPrompt: "Уютная гостиная вечером, мягкий свет" },
  { role: "benefit", headline: "Мягкий свет", body: "Одна лампа меняет всю комнату", kicker: "", accent: "", cta: "", visual: "infographic", visualPrompt: "Схема освещения комнаты" },
  { role: "benefit", headline: "Живые материалы", body: "Дерево и лён создают спокойствие", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Светлый фон" },
  { role: "cta", headline: "Приходите к нам", body: "Подберём свет для вашего дома", kicker: "", accent: "", cta: "Записаться", visual: "typographic", visualPrompt: "Фон бренда" },
];
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера дома. Подберём освещение под вашу комнату.", slides: SLIDES.map((s) => ({ ...s, sourceUrl: "", imageUrl: "", claims: [] })) });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); build = await import("@/lib/content/carousel/build"); pool = await import("@/lib/content/carousel/brand-photos");
  PNG = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335577" } }).png().toBuffer();
});
afterAll(async () => { gem.setGeminiFixture(null); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  gem.setGeminiFixture(null); client.setFixtureClient(fixture(() => output()).client as never);
});

type Mat = Partial<typeof import("@/lib/db/schema/pool").materialItems.$inferInsert>;
async function material(o: Mat & { dataClass?: string; description?: string } = {}): Promise<{ assetId: string; materialId: string }> {
  const st = await import("@/lib/storage");
  const key = `pool/2026/12/${Math.random()}.png`;
  await st.putObject(key, PNG, "image/png");
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass: o.dataClass ?? "C2", visibility: "private" }).returning();
  const { dataClass: _d, ...rest } = o;
  const [m] = await D().insert(S().materialItems).values({ kind: "photo", assetId: a!.id, business: "polar", state: "ready", peopleState: "none", peopleSource: "human", rights: "own", ...rest }).returning();
  return { assetId: a!.id, materialId: m!.id };
}
async function publicPhoto(): Promise<string> {
  const st = await import("@/lib/storage");
  const key = `t/${Math.random()}.png`;
  await st.putObject(key, PNG, "image/png");
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass: "C1", visibility: "public" }).returning();
  return a!.id;
}

describe("photos picked in the studio become backgrounds (planned layout)", () => {
  it("2 photos of 4 slides: the cover has the first, the second goes to a middle slide (spread, not in a row); the closing slide stays design", async () => {
    const [p1, p2] = [await publicPhoto(), await publicPhoto()];
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, assetIds: [p1, p2] });
    await pipe.generateCarousel(post.id, actor(ownerId));
    const layers = (await build.currentLayers(post.id))!;
    expect(layers.length).toBe(4);
    expect(layers[0]).toMatchObject({ backgroundAssetId: p1, origin: "user" });
    expect(layers[2]).toMatchObject({ backgroundAssetId: p2, origin: "user" });
    expect(layers[1]!.backgroundAssetId).toBeNull();   // generation is off: a designed slide, and the slide SAYS why (no silent fallback)
    expect(layers[1]!.note).toMatch(/нарисовать не удалось.*не подключён.*типографикой/s);
    expect(layers[3]!.backgroundAssetId).toBeNull();
  });
  it("generation available: the slides without a photo that are not design slides get a generated picture, the closing slide stays design", async () => {
    process.env.GEMINI_API_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs"; envm.resetEnvCache();
    gem.setGeminiFixture({ async generateContent() { return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } }; } } as never);
    const [p1, p2] = [await publicPhoto(), await publicPhoto()];
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, assetIds: [p1, p2] });
    await pipe.generateCarousel(post.id, actor(ownerId));
    const layers = (await build.currentLayers(post.id))!;
    expect(layers.map((l) => l.origin)).toEqual(["user", "ai", "user", null]);
    expect(layers[3]!.backgroundAssetId).toBeNull();
  });
  it("generation fails: the slide falls back to design and says why", async () => {
    process.env.GEMINI_API_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs"; envm.resetEnvCache();
    gem.setGeminiFixture({ async generateContent() { throw new Error("boom"); } } as never);
    const p1 = await publicPhoto();
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, assetIds: [p1] });
    await pipe.generateCarousel(post.id, actor(ownerId));
    const layers = (await build.currentLayers(post.id))!;
    expect(layers[0]!.origin).toBe("user");
    expect(layers.slice(1).every((l) => l.backgroundAssetId === null)).toBe(true);
    expect(layers[1]!.note).toMatch(/нарисовать не удалось/);   // the generated slide that failed says so
    expect(layers[3]!.note).toBeUndefined();                    // the closing slide is design by plan: never meant to have a picture
  });
  it("«Пост из фото»: slide N = photo N", async () => {
    const [p1, p2] = [await publicPhoto(), await publicPhoto()];
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, assetIds: [p1, p2], origin: "photo" });
    await pipe.generateCarousel(post.id, actor(ownerId));
    const layers = (await build.currentLayers(post.id))!;
    expect([layers[0]!.backgroundAssetId, layers[1]!.backgroundAssetId]).toEqual([p1, p2]);
  });
});

describe("no pictures available: brand materials stand in", () => {
  it("takes only a ready, peopleless, own-rights photo of this business or «Общее»", async () => {
    const good = await material({ description: "уютная гостиная вечером" });
    const shared = await material({ business: null, description: "схема освещения комнаты, лампа" });
    await material({ peopleState: "present" });                 // client faces
    await material({ peopleState: "unknown", peopleSource: null });
    await material({ minorsPossible: true });
    await material({ sensitive: true });
    await material({ state: "hold" });
    await material({ state: "inbox" });
    await material({ rights: "client_ugc_permission" });
    await material({ business: "homestory" });                  // the other brand
    await material({ dataClass: "C3" });
    await material({ peopleState: "present", aiAllowed: true });  // the owner's «AI may see» never opens people for a public slide
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId });
    await pipe.generateCarousel(post.id, actor(ownerId));
    const layers = (await build.currentLayers(post.id))!;
    const bgs = layers.map((l) => l.backgroundAssetId);
    expect(layers[0]).toMatchObject({ origin: "user", backgroundAssetId: good.assetId });      // best match for the slide's request
    expect(layers[1]).toMatchObject({ origin: "user", backgroundAssetId: shared.assetId });    // the only other allowed one
    expect(bgs[2]).toBeNull(); expect(bgs[3]).toBeNull();                                        // typographic slides stay typographic
    expect(new Set(bgs.filter(Boolean)).size).toBe(2);
    // the usage is recorded for the pool
    const u = await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id));
    expect(u.map((x) => [x.role, x.slideIndex, x.assetId]).sort()).toEqual([["slide_bg", 0, good.assetId], ["slide_bg", 1, shared.assetId]].sort());
    // a text edit later keeps the same photos (no new pick)
    const { editSlide } = await import("@/lib/content/carousel/versions");
    await editSlide(post.id, 3, { headline: "Живые материалы дома" }, actor(ownerId));
    expect((await build.currentLayers(post.id))!.map((l) => l.backgroundAssetId)).toEqual(bgs);
  });

  it("nothing eligible: the slides stay typographic with the usual explanation", async () => {
    await material({ peopleState: "present" }); await material({ business: "homestory" });
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId });
    await pipe.generateCarousel(post.id, actor(ownerId));
    const layers = (await build.currentLayers(post.id))!;
    expect(layers[0]!.backgroundAssetId).toBeNull();
    expect(layers[0]!.note).toMatch(/Слайд оформлен типографикой/);   // a designed slide, and the person is told why
  });

  it("pickBrandPhotos: one photo per slide, never the excluded ones", async () => {
    const a = await material({ description: "уютная гостиная вечером" }), b = await material({ description: "уютная комната, свет лампы" });
    const r = await pool.pickBrandPhotos("polar", ["гостиная вечером", "уют комнаты", "свет"], [a.assetId]);
    expect(r[0]?.assetId).toBe(b.assetId); expect(r[1]).toBeNull(); expect(r[2]).toBeNull();
  });

  it("a photo that does not fit the topic is never taken (an awning for a curtain-cleaning slide), in any post language", async () => {
    const awning = await material({ description: "маркиза над террасой кафе", tagsAi: ["маркиза", "терраса"] });
    const curtains = await material({ description: "чистка штор: лёгкий тюль на окне", tagsAi: ["шторы", "чистка"] });
    // Latvian slide text, Russian description: the concepts (curtain, cleaning) match across languages
    const r = await pool.pickBrandPhotos("polar", ["Aizkaru tīrīšana mājās: kā mazgāt tīklus", "Aizkaru tīrīšana"], []);
    expect(r[0]?.assetId).toBe(curtains.assetId);
    expect(r[1]).toBeNull();                       // the awning is not offered for the second slide: nothing else fits
    expect(awning.assetId).not.toBe(r[0]?.assetId);
  });
});
