/**
 * «Фото из материалов» of a slide opens a picker instead of setting a random photo (owner 13.12): the picker lists only THIS business's photos
 * (+ «Общее»), «Поставить» changes ONE slide (no AI), a photo of the other brand is refused, and looking / cancelling saves nothing.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), build: typeof import("@/lib/content/carousel/build"), ver: typeof import("@/lib/content/carousel/versions"), bp: typeof import("@/lib/pool/business-photos");
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = (id: string) => ({ kind: "user" as const, id });
let ownerId = "", PNG: Buffer;

const SLIDES = ["Тёплый вечер дома", "Мягкий свет", "Живые материалы", "Приходите к нам"].map((headline, i) => ({ role: i === 0 ? "hook" : i === 3 ? "cta" : "benefit", headline, body: "Подберём свет для вашего дома", kicker: "", accent: "", cta: i === 3 ? "Записаться" : "", visual: "typographic", visualPrompt: "Светлый фон" }));
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера дома. Подберём освещение под вашу комнату.", slides: SLIDES.map((s) => ({ ...s, sourceUrl: "", imageUrl: "", claims: [] })) });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); build = await import("@/lib/content/carousel/build"); ver = await import("@/lib/content/carousel/versions"); bp = await import("@/lib/pool/business-photos");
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
async function material(o: Mat & { description?: string } = {}) {
  const st = await import("@/lib/storage");
  const key = `pool/2026/12/${crypto.randomUUID()}.png`;
  await st.putObject(key, PNG, "image/png");
  const { description, ...rest } = o;
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass: "C2", visibility: "private", ...(description ? { description } : {}) }).returning();
  const [m] = await D().insert(S().materialItems).values({ kind: "photo", assetId: a!.id, business: "polar", state: "ready", peopleState: "none", peopleSource: "human", rights: "own", ...rest }).returning();
  return { assetId: a!.id, materialId: m!.id };
}
async function carousel() {
  const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId });
  await pipe.generateCarousel(post.id, actor(ownerId));
  return post;
}

describe("slide photo picker", () => {
  it("lists only this business's photos and «Общее», newest first — never the other brand's, trashed or non-photos", async () => {
    const old = await material({ createdAt: new Date("2026-12-01T10:00:00Z") });
    const shared = await material({ business: null, createdAt: new Date("2026-12-05T10:00:00Z") });
    const fresh = await material({ createdAt: new Date("2026-12-10T10:00:00Z"), description: "лампа" });
    await material({ business: "homestory" });
    await material({ state: "trashed" });
    const rows = (await bp.businessPhotoRows("polar")).map(bp.toMaterialPhoto);
    expect(rows.map((p) => p.assetId)).toEqual([fresh.assetId, shared.assetId, old.assetId]);
    expect(rows[0]).toMatchObject({ thumb: `/api/pool/${fresh.materialId}/thumb`, description: "лампа" });
    const other = (await bp.businessPhotoRows("homestory")).map((p) => p.a.id);
    expect(other).not.toContain(fresh.assetId); expect(other).not.toContain(old.assetId);
  });

  it("«Поставить» changes ONE slide, costs nothing, records the usage; looking or cancelling saves nothing", async () => {
    const pick = await material({ description: "уютная гостиная" });
    const post = await carousel();
    const before = (await build.currentLayers(post.id))!;
    const versions = async () => (await D().select().from(S().postVersions).where(eq(S().postVersions.postId, post.id))).length;
    const n0 = await versions();
    // looking (the picker's list + preview) and cancel write nothing
    await bp.businessPhotoRows("polar");
    expect(await versions()).toBe(n0);
    expect((await build.currentLayers(post.id))!.map((l) => l.backgroundAssetId)).toEqual(before.map((l) => l.backgroundAssetId));
    const runs0 = (await D().select().from(S().aiRuns)).length;
    // apply to slide 3 only
    await ver.setSlideBackground(post.id, 3, pick.assetId, actor(ownerId));
    const after = (await build.currentLayers(post.id))!;
    expect(after[2]).toMatchObject({ backgroundAssetId: pick.assetId, origin: "user" });
    expect(after.map((l, i) => (i === 2 ? null : l.backgroundAssetId))).toEqual(before.map((l, i) => (i === 2 ? null : l.backgroundAssetId)));
    expect(await versions()).toBe(n0 + 1);
    expect((await D().select().from(S().aiRuns)).length).toBe(runs0);   // no AI cost
    const u = await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id));
    expect(u.map((x) => [x.role, x.slideIndex, x.assetId])).toContainEqual(["slide_bg", 2, pick.assetId]);
  });

  it("the other brand's photo cannot be put on the slide", async () => {
    const foreign = await material({ business: "homestory" });
    const post = await carousel();
    await expect(ver.setSlideBackground(post.id, 1, foreign.assetId, actor(ownerId))).rejects.toThrow(/нельзя ставить/);
  });

  it("the screen opens the picker (no random pick action), the picker uses the shared grid and the saving path of one slide", () => {
    const panel = readFileSync("src/app/(app)/content/posts/[id]/carousel-panel.tsx", "utf8");
    expect(panel).toContain("<SlidePhotoPicker");
    expect(panel).not.toContain('source: "brand-photo"');
    expect(panel).toContain('action: "background", slide: index + 1');
    expect(panel).toContain('source: "ai" }'); // «Сгенерировать картинку» stays
    const picker = readFileSync("src/components/content/carousel/slide-photo-picker.tsx", "utf8");
    expect(picker).toContain("MaterialPhotoGrid");
    expect(readFileSync("src/app/(app)/content/plan/realise/[id]/realise-screen.tsx", "utf8")).toContain("MaterialPhotoGrid");
  });
});
