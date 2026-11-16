/** Review 5b (package B): «своё фото» on a slide takes only a public library picture (C0–C2), never a private attachment or a C3 file. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const GEMINI_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs";
let dbm: typeof import("@/lib/db"), ai: typeof import("@/lib/ai"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), ver: typeof import("@/lib/content/carousel/versions"), comp: typeof import("@/lib/content/carousel/composer");
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = (id: string) => ({ kind: "user" as const, id });
let ownerId = "";
let PNG: Buffer;

const SLIDES = [
  { role: "hook", headline: "Тёплый вечер дома", body: "Как создать уют за один вечер", kicker: "Идея", accent: "Тёплый", cta: "", visual: "generated-context", visualPrompt: "Уютная гостиная вечером, мягкий свет" },
  { role: "benefit", headline: "Мягкий свет", body: "Одна лампа меняет всю комнату", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Тёмный фон с тёплым градиентом" },
  { role: "benefit", headline: "Живые материалы", body: "Дерево и лён создают спокойствие", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Светлый фон" },
  { role: "cta", headline: "Приходите к нам", body: "Подберём свет для вашего дома", kicker: "", accent: "", cta: "Записаться", visual: "typographic", visualPrompt: "Фон бренда" },
];
const output = (headline = "Тёплый вечер дома") => ({
  language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона",
  caption: "Простые идеи для уютного вечера дома. Подберём освещение под вашу комнату.",
  slides: SLIDES.map((s, i) => ({ ...s, headline: i === 0 ? headline : s.headline, sourceUrl: "", imageUrl: "", claims: [] })),
});
const gfix = () => {
  const calls: unknown[] = [];
  return { calls, client: { async generateContent(_m: string, req: unknown) { calls.push(req); return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } }; } } };
};
const runs = async () => Number(((await D().execute(sql`select count(*)::int as n from ai_runs`)) as unknown as { n: number }[])[0]!.n);

async function newPost(request = "Сделай карусель про уютный вечер дома", business: "polar" | "homestory" = "polar") {
  return pipe.createCarouselPost({ business, request, language: "ru", userId: ownerId });
}

beforeAll(async () => {
  dbm = await import("@/lib/db"); ai = await import("@/lib/ai"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); ver = await import("@/lib/content/carousel/versions"); comp = await import("@/lib/content/carousel/composer");
  PNG = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335577" } }).png().toBuffer();
});
afterAll(async () => { gem.setGeminiFixture(null); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; process.env.GEMINI_API_KEY = GEMINI_KEY; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  gem.setGeminiFixture(null); client.setFixtureClient(null);
});

describe("review 5b: slide background from the library only", () => {
  it("a private attachment, a C3 picture or a deleted one is refused; a public library photo is used", async () => {
    const f = fixture(() => output()); client.setFixtureClient(f.client as never);
    const g = gfix(); gem.setGeminiFixture(g.client as never);
    const post = await newPost();
    await pipe.generateCarousel(post.id, actor(ownerId));
    const mk = async (over: Partial<typeof import("@/lib/db/schema").assets.$inferInsert>) =>
      (await D().insert(S().assets).values({ kind: "image", storageKey: `img/r5b-${Math.random().toString(36).slice(2)}.png`, mime: "image/png", bytes: PNG.length, width: 1080, height: 1350, source: "web", ...over }).returning())[0]!;
    const priv = await mk({ visibility: "private", storageKey: "att/r5b-waiver.png", dataClass: "C2" });
    const c3 = await mk({ visibility: "public", dataClass: "C3" });
    const gone = await mk({ visibility: "public", dataClass: "C2", deletedAt: new Date() });
    for (const a of [priv, c3, gone]) await expect(ver.setSlideBackground(post.id, 2, a.id, actor(ownerId))).rejects.toThrow(/нельзя ставить на слайд/);
    const { putObject } = await import("@/lib/storage");
    const ok = await mk({ visibility: "public", dataClass: "C2" });
    await putObject(ok.storageKey, PNG, "image/png");
    const r = await ver.setSlideBackground(post.id, 2, ok.id, actor(ownerId));
    expect(r.version).toBe(2);
  });
});
