/**
 * Package B (wave 5): carousel studio. Fixture Claude and Gemini clients, no network.
 * Full cycle with a key and without, local edit = 0 ai_runs, other slides unchanged, restore, C2/C3 reference block, rights, quality, 10 requests.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { scenePng } from "./scene-png";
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
let SCENES: Buffer[] = [];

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
  return { calls, client: { async generateContent(_m: string, req: unknown) { calls.push(req); return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: SCENES[calls.length % SCENES.length]!.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } }; } } };
};
const runs = async () => Number(((await D().execute(sql`select count(*)::int as n from ai_runs`)) as unknown as { n: number }[])[0]!.n);

async function newPost(request = "Сделай карусель про уютный вечер дома", business: "polar" | "homestory" = "polar") {
  return pipe.createCarouselPost({ business, request, language: "ru", userId: ownerId });
}

beforeAll(async () => {
  dbm = await import("@/lib/db"); ai = await import("@/lib/ai"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); ver = await import("@/lib/content/carousel/versions"); comp = await import("@/lib/content/carousel/composer");
  PNG = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335577" } }).png().toBuffer();
  SCENES = await Promise.all(Array.from({ length: 12 }, (_, i) => scenePng(i)));
});
afterAll(async () => { gem.setGeminiFixture(null); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; process.env.GEMINI_API_KEY = GEMINI_KEY; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  gem.setGeminiFixture(null); client.setFixtureClient(null);
});

describe("vision check of drawn pictures (SA carousel-image-check)", () => {
  it("a picture with text in it is drawn once more with the reason; a fault of the check keeps the picture", async () => {
    process.env.CAROUSEL_IMAGE_CHECK = "1";
    try {
      const f = fixture((params) => (JSON.stringify(params.system ?? "").includes("You check pictures for a social media carousel")
        ? { pictures: [{ slide: 1, showsSubject: true, text: true, cut: false, box: null, framed: false, slab: false, defect: "none" }] }
        : output()));
      client.setFixtureClient(f.client as never);
      const g = gfix(); gem.setGeminiFixture(g.client as never);
      const post = await newPost();
      await pipe.generateCarousel(post.id, actor(ownerId));
      const checks = f.calls.filter((c) => JSON.stringify(c.params.system ?? "").includes("You check pictures"));
      expect(checks).toHaveLength(1);
      expect((checks[0]!.params.messages[0].content as { type: string }[]).filter((b) => b.type === "image")).toHaveLength(1);
      expect(g.calls).toHaveLength(2);
      expect(JSON.stringify(g.calls[1])).toContain("никакого читаемого текста");
      // the check is down: the first picture stays, no redraw
      const f2 = fixture((params) => { if (JSON.stringify(params.system ?? "").includes("You check pictures")) throw new Error("down"); return output("Другой вечер дома"); });
      client.setFixtureClient(f2.client as never);
      const g2 = gfix(); gem.setGeminiFixture(g2.client as never);
      const post2 = await newPost("Сделай карусель про вечер дома ещё раз");
      const r2 = await pipe.generateCarousel(post2.id, actor(ownerId));
      expect(r2).toMatchObject({ mode: "ai" });
      expect(g2.calls).toHaveLength(1);
    } finally { process.env.CAROUSEL_IMAGE_CHECK = "0"; }
  });
});

describe("full cycle with a key", () => {
  it("request → composition → pictures → checks → version → local edit with 0 ai_runs → approval", async () => {
    const f = fixture(() => output()); client.setFixtureClient(f.client as never);
    const g = gfix(); gem.setGeminiFixture(g.client as never);
    const post = await newPost();
    const r = await pipe.generateCarousel(post.id, actor(ownerId));
    expect(r).toMatchObject({ mode: "ai", version: 1 });
    expect(f.calls.length).toBe(1);
    expect(g.calls.length).toBe(1);                                   // only the generated-context slide
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
    expect(p!.outputAssetIds.length).toBe(4);
    expect(p!.storyAssetIds.length).toBe(4); // 9:16 frames for stories (package E)
    expect(p!.status).toBe("ready");
    expect((p!.quality as { pass: boolean }).pass).toBe(true);
    const before = await runs();
    // headline edit: free, other slides unchanged
    const e = await ver.editSlide(post.id, 2, { headline: "Мягкий свет вечером" }, actor(ownerId));
    expect(e.version).toBe(2);
    expect(await runs()).toBe(before);
    expect(f.calls.length).toBe(1); expect(g.calls.length).toBe(1);
    const [p2] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
    expect(p2!.outputAssetIds[0]).toBe(p!.outputAssetIds[0]);
    expect(p2!.outputAssetIds[2]).toBe(p!.outputAssetIds[2]);
    expect(p2!.outputAssetIds[3]).toBe(p!.outputAssetIds[3]);
    expect(p2!.storyAssetIds[0]).toBe(p!.storyAssetIds[0]); // unchanged slides keep their story frame too
    expect(p2!.storyAssetIds[1]).not.toBe(p!.storyAssetIds[1]);
    expect(p2!.outputAssetIds[1]).not.toBe(p!.outputAssetIds[1]);
    // restore = new version with the old text
    const rs = await ver.restoreVersion(post.id, 1, actor(ownerId));
    expect(rs.version).toBe(3);
    const vs = await ver.listVersions(post.id);
    expect(vs.map((v) => v.source)).toEqual(["revert", "edit", "ai"]);
    expect(await runs()).toBe(before);
    // approval
    const { approvalId } = await pipe.submitCarousel(post.id, actor(ownerId));
    expect(approvalId).toBeTruthy();
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.id, approvalId!));
    expect(a!.status).toBe("pending");
    expect(a!.checks.every((c) => c.ok)).toBe(true);
    expect(a!.entityVersion).toBeTruthy();
  });

  it("exports ZIP with slides, caption and alt texts", async () => {
    client.setFixtureClient(fixture(() => output()).client as never); gem.setGeminiFixture(gfix().client as never);
    const post = await newPost(); await pipe.generateCarousel(post.id, actor(ownerId));
    const { exportPost } = await import("@/lib/content/carousel/export");
    const z = await exportPost(post.id, "zip");
    expect(z.mime).toBe("application/zip");
    expect(z.data.subarray(0, 2).toString()).toBe("PK");
    expect(z.alts.length).toBe(4);
    expect(z.data.toString("latin1")).toContain("alt-teksty.txt");
    expect((await exportPost(post.id, "png", 1)).data.subarray(1, 4).toString()).toBe("PNG");
  });
});

describe("rejected answer → one automatic retry with the reasons", () => {
  it("first answer fails validation, the retry carries the reasons and succeeds; no stale manual task stays open", async () => {
    const f = fixture((_p, n) => (n === 1 ? { slides: "oops" } : output())); client.setFixtureClient(f.client as never);
    const g = gfix(); gem.setGeminiFixture(g.client as never);
    const post = await newPost();
    const r = await pipe.generateCarousel(post.id, actor(ownerId));
    expect(r).toMatchObject({ mode: "ai", version: 1 });
    expect(f.calls.length).toBe(2);
    expect(JSON.stringify(f.calls[1]!.params)).toContain("отклонён проверкой");
    const open = await D().select().from(S().tasks).where(eq(S().tasks.kind, "ai_step"));
    expect(open.every((t) => t.done)).toBe(true);
  });
});

describe("without a key (manual mode)", () => {
  it("the same call becomes a task for a human; submitting it builds the version with no provider call", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    const post = await newPost();
    const r = await pipe.generateCarousel(post.id, actor(ownerId));
    expect(r.mode).toBe("manual");
    expect(r.reason).toBe("no_key");
    expect(r.taskId).toBeTruthy();
    const out = output(); out.slides[0]!.visual = "typographic";
    await ai.submitManualStep(r.taskId!, out, actor(ownerId));
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
    expect(p!.currentVersion).toBe(1);
    expect(p!.outputAssetIds.length).toBe(4);
    const vs = await ver.listVersions(post.id);
    expect(vs[0]!.source).toBe("manual");
  });

  it("no Gemini key: picture slides fall back to typography with an explanation", async () => {
    delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
    client.setFixtureClient(fixture(() => output()).client as never);
    const post = await newPost(); await pipe.generateCarousel(post.id, actor(ownerId));
    const [v] = await D().select().from(S().postVersions).where(eq(S().postVersions.postId, post.id));
    const layers = v!.layers as { note?: string; backgroundAssetId: string | null }[];
    expect(layers[0]!.backgroundAssetId).toBeNull();
    expect(layers[0]!.note).toMatch(/нарисовать не удалось.*не подключён/s);   // a designed slide, and the person is told why
  });
});

describe("rights on pictures", () => {
  it("C2 / C3 / private assets are never a reference for Gemini (gateway asset_class)", async () => {
    const g = gfix(); gem.setGeminiFixture(g.client as never);
    const { generateSlidePicture } = await import("@/lib/content/carousel/images");
    const st = await import("@/lib/storage");
    const mk = async (dataClass: string) => { const key = `t/${Math.random()}.png`; await st.putObject(key, PNG, "image/png"); const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass, visibility: "public" }).returning(); return a!.id; };
    const post = await newPost();
    for (const c of ["C2", "C3"]) {
      await expect(generateSlidePicture({ prompt: "сцена", referenceAssetId: await mk(c), postId: post.id, business: "polar", createdBy: ownerId })).rejects.toBeInstanceOf(ai.AiUnavailable);
    }
    expect(g.calls.length).toBe(0);
    const ok = await generateSlidePicture({ prompt: "сцена", referenceAssetId: await mk("C1"), postId: post.id, business: "polar", createdBy: ownerId });
    expect(ok.source).toBe("ai"); expect(g.calls.length).toBe(1);
  });
});

describe("quality checks (no AI)", () => {
  it("placeholder text and a medical promise block; the model answer is repaired or refused", async () => {
    const post = await newPost();
    const brief = await comp.loadBrief({ postId: post.id });
    const bad = output(); bad.slides[1]!.body = "Lorem ipsum dolor"; 
    expect(comp.checkAnswer(bad as never, brief).issues.join(" ")).toMatch(/PLACEHOLDER/);
    const med = output(); med.caption = "Лампа вылечит бессонницу и избавит от болезней.";
    expect(comp.checkAnswer(med as never, brief).issues.join(" ")).toMatch(/MEDICAL/);
    expect(comp.checkAnswer(output() as never, brief).issues).toEqual([]);
  });
  it("в запрос карусели попадают только правила дизайна и подписи, не правила рекламы и ответов (0025)", async () => {
    const post = await newPost();
    const L = (area: string, rule: string) => D().insert(S().designLessons).values({ business: "polar", scope: "brand", area, rule, status: "active", evidence: {} } as never);
    await L("design", "Крупный заголовок на первом слайде"); await L("caption", "Подпись без восклицаний");
    await L("ads", "Не поднимать бюджет без вашего Да"); await L("reply", "Отвечать на «вы»"); await L("plan", "Не в субботу");
    const brief = await comp.loadBrief({ postId: post.id });
    const own = brief.lessons.filter((l) => !l.id.startsWith("seed:")).map((l) => l.rule).sort();
    expect(own).toEqual(["Крупный заголовок на первом слайде", "Подпись без восклицаний"]);
    // the neutral starting lessons stand behind the owner's approved ones
    expect(brief.lessons.slice(0, 2).every((l) => !l.id.startsWith("seed:"))).toBe(true);
    expect(brief.lessons.some((l) => l.id.startsWith("seed:"))).toBe(true);
  });
  it("submit is refused while a blocking check is open", async () => {
    client.setFixtureClient(fixture(() => output()).client as never); gem.setGeminiFixture(gfix().client as never);
    const post = await newPost(); await pipe.generateCarousel(post.id, actor(ownerId));
    await ver.editSlide(post.id, 3, { body: "Lorem ipsum dolor" }, actor(ownerId));
    await expect(pipe.submitCarousel(post.id, actor(ownerId))).rejects.toThrow(/стоп/i);
  });
});

describe("rights and scope", () => {
  it("guard: flag off → 404; staff without content.write → 403; wrong business → 403", async () => {
    const { guard } = await import("@/lib/content/carousel/guard");
    const auth = await import("@/lib/auth");
    const spy = vi.spyOn(auth, "requireSession");
    const flags = await import("@/lib/auth/flags");
    const base = { userId: ownerId, role: "manager", name: "M", job: "smm", businesses: ["polar"], flags: {}, approveLimitCents: null, features: {} } as never;
    spy.mockResolvedValue(base);
    await flags.setFeatureFlag("content.carousel", false); flags.clearFeatureFlagCache();
    await expect(guard("polar")).rejects.toMatchObject({ status: 404 });
    await flags.setFeatureFlag("content.carousel", true); flags.clearFeatureFlagCache();
    await expect(guard("polar")).resolves.toBeTruthy();
    await expect(guard("homestory")).rejects.toMatchObject({ status: 403 });
    spy.mockResolvedValue({ ...(base as object), role: "viewer" } as never);
    await expect(guard("polar")).rejects.toMatchObject({ status: 403 });
    spy.mockRestore();
  });
});

describe("10 fixture requests", () => {
  it("none of them ends with a blocking check", async () => {
    const topics = ["уютный вечер", "выбор лампы", "подарок маме", "зимний декор", "свет в спальне", "домашний текстиль", "ароматы дома", "утро без спешки", "порядок в шкафу", "тёплый плед"];
    let n = 0;
    client.setFixtureClient(fixture(() => { const t = topics[n++ % topics.length]!; const o = output(`${t[0]!.toUpperCase()}${t.slice(1)} дома`); o.slides[1]!.headline = `Идея про ${t}`; return o; }).client as never);
    gem.setGeminiFixture(gfix().client as never);
    for (const t of topics) {
      const post = await newPost(`Карусель про ${t}`, t.length % 2 ? "polar" : "homestory");
      const r = await pipe.generateCarousel(post.id, actor(ownerId));
      expect(r.error, t).toBeUndefined();
      const [p] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
      expect((p!.quality as { blocks: unknown[] }).blocks, t).toEqual([]);
    }
  }, 120_000);
});
