/**
 * «Остановить» really stops a paid carousel run (SA: the job's signal is checked between slides and passed into every paid call), and the
 * «Доработать → Применить» route (controller findings 1–2, office/ui-carousel-review.md). Fixture clients, no network.
 *  - cancel while a picture is being drawn: the provider request is aborted, no further paid call, no version, no «done», status draft,
 *    the creation screen reads «Остановлено» and a late result can never turn it into «Готово»;
 *  - the same for a revision of a finished carousel (the version stays, status ready);
 *  - «Создать заново» while a run is in flight: the old run stops first, one version; a queued job replaced or stopped before it starts does nothing;
 *  - POST /api/content/carousel/[id] {action:"design", choice:"variant", dna} through the route.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
const queued: { postId: string; token?: string }[] = [];
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async (_q: string, data: { postId: string; token?: string }) => { queued.push(data); return "job"; }), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const GEMINI_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs";
let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), build: typeof import("@/lib/content/carousel/build"), progress: typeof import("@/lib/content/carousel/progress");
let store: typeof import("@/lib/content/carousel/design-store"), auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = (id: string) => ({ kind: "user" as const, id });
let ownerId = "", PNG: Buffer;
/** Image calls that reached the provider, and whether each was aborted. */
let imageCalls: { aborted: boolean; run?: number }[] = [];
/** When set, the n-th image call waits until its request is aborted (a long paid request in flight) and calls `onBlock` first. */
let blockAt: number | null = null; let onBlock: (() => Promise<void>) | null = null;
/** When set, the blocked call ignores the abort and hangs until this promise settles (a step deaf to the signal: sharp, the database). */
let deafUntil: Promise<void> | null = null;

let cover = 0;
const SLIDES = [
  { role: "hook", headline: "Тёплый вечер дома", body: "Как создать уют за один вечер", kicker: "", accent: "", cta: "", visual: "generated-context", visualPrompt: "Уютная гостиная вечером" },
  { role: "benefit", headline: "Мягкий свет", body: "Одна лампа меняет всю комнату", kicker: "", accent: "", cta: "", visual: "generated-context", visualPrompt: "Лампа в комнате" },
  { role: "benefit", headline: "Живые материалы", body: "Дерево и лён создают спокойствие", kicker: "", accent: "", cta: "", visual: "generated-context", visualPrompt: "Лён и дерево" },
  { role: "cta", headline: "Приходите к нам", body: "Подберём свет для вашего дома", kicker: "", accent: "", cta: "Записаться", visual: "typographic", visualPrompt: "Фон бренда" },
];
const COVERS = ["Тёплый вечер дома", "Уют за один вечер", "Свет для спальни", "Шторы для гостиной", "Спокойный дом", "Вечер с лампой"];
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Идеи для уютного вечера.", slides: SLIDES.map((s, i) => ({ ...s, ...(i === 0 ? { headline: COVERS[cover++ % COVERS.length]! } : {}), sourceUrl: "", imageUrl: "", claims: [] })) });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); build = await import("@/lib/content/carousel/build"); progress = await import("@/lib/content/carousel/progress");
  store = await import("@/lib/content/carousel/design-store"); auth = await import("@/lib/auth");
  PNG = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335577" } }).png().toBuffer();
});
afterAll(async () => { gem.setGeminiFixture(null); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; process.env.GEMINI_API_KEY = GEMINI_KEY; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id; imageCalls = []; blockAt = null; onBlock = null; deafUntil = null; queued.length = 0;
  client.setFixtureClient(fixture(() => output()).client as never);
  gem.setGeminiFixture({
    async generateContent(_m: string, _r: unknown, opts: { signal?: AbortSignal }) {
      const call = { aborted: false, run: (await import("@/lib/content/carousel/run")).currentRun()?.since.getTime() }; imageCalls.push(call);
      if (blockAt !== null && imageCalls.length === blockAt) {
        if (onBlock) await onBlock();
        if (deafUntil) await deafUntil;
        else await new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => resolve(), 15_000);
          const stop = () => { clearTimeout(t); call.aborted = true; reject(new Error("aborted")); };
          if (opts.signal?.aborted) stop(); else opts.signal?.addEventListener("abort", stop, { once: true });
        });
      }
      return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } };
    },
  } as never);
});

const events = async (postId: string) => (await D().select().from(S().postEvents).where(eq(S().postEvents.postId, postId))).map((e) => ({ type: e.type, message: e.message, at: e.createdAt }));
const post = async (id: string) => (await D().select().from(S().posts).where(eq(S().posts.id, id)))[0]!;
const versions = async (id: string) => (await D().select().from(S().postVersions).where(eq(S().postVersions.postId, id))).length;
const create = () => pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId });

describe("«Остановить» stops the paid run", () => {
  it("cancel while the 2nd picture is drawn: request aborted, no more paid calls, no version, no «done», status draft, screen «Остановлено»", async () => {
    const p = await create();
    await pipe.queueGenerate(p.id, { actorId: ownerId });
    const token = queued.at(-1)!.token!;
    blockAt = 2; onBlock = () => pipe.cancelCarousel(p.id, actor(ownerId));
    const r = await pipe.generateCarousel(p.id, actor(ownerId), { token });
    expect(r.error).toBe("cancelled");
    expect(imageCalls.length).toBe(2);
    expect(imageCalls[1]!.aborted).toBe(true);
    const after = await post(p.id);
    expect(after.currentVersion).toBe(0);
    expect(after.status).toBe("draft");
    expect(await versions(p.id)).toBe(0);
    const ev = await events(p.id);
    expect(ev.map((e) => e.type)).not.toContain("carousel.done");
    expect(ev.map((e) => e.type)).not.toContain("carousel.failed");
    expect(progress.generationProgress(ev).ended).toBe("cancelled");
    // the aborted image run is journalled as cancelled, not as a provider failure; no human task was made
    const runs = await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "slide_image"));
    expect(runs.filter((x) => x.status === "cancelled").length).toBe(1);
    expect((await D().select().from(S().aiRuns).where(eq(S().aiRuns.status, "manual_pending"))).length).toBe(0);
  }, 60_000);

  it("a cancel during a revision of a finished carousel keeps the version and the status «ready»", async () => {
    const p = await create();
    await pipe.generateCarousel(p.id, actor(ownerId));
    const v1 = (await post(p.id)).currentVersion;
    expect(v1).toBe(1);
    // the revision's model call is in flight when «Остановить» is pressed: the request itself is aborted
    let modelAborted = false;
    client.setFixtureClient({
      async create(_params: unknown, opts: { signal?: AbortSignal }) {
        await pipe.cancelCarousel(p.id, actor(ownerId));
        await new Promise<void>((_resolve, reject) => {
          const t = setTimeout(() => reject(new Error("not aborted")), 15_000);
          opts.signal?.addEventListener("abort", () => { clearTimeout(t); modelAborted = true; reject(new Error("aborted")); }, { once: true });
        });
        throw new Error("unreachable");
      },
    } as never);
    await pipe.queueGenerate(p.id, { actorId: ownerId, instruction: "сделай слайд 2 теплее", slide: 2 });
    const r = await pipe.generateCarousel(p.id, actor(ownerId), { instruction: "сделай слайд 2 теплее", slide: 2, token: queued.at(-1)!.token });
    expect(r.error).toBe("cancelled");
    expect(modelAborted).toBe(true);
    // no human task: a stopped run is not «ИИ не справился»
    expect((await D().select().from(S().aiRuns).where(eq(S().aiRuns.status, "manual_pending"))).length).toBe(0);
    expect((await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "carousel_revision")))[0]!.status).toBe("cancelled");
    const after = await post(p.id);
    expect(after.currentVersion).toBe(v1);
    expect(after.status).toBe("ready");
    expect(await versions(p.id)).toBe(1);
    expect(progress.generationProgress(await events(p.id)).ended).toBe("cancelled");
  }, 90_000);

  it("a queued job stopped or replaced before it starts does nothing (no brief, no paid call)", async () => {
    const p = await create();
    await pipe.queueGenerate(p.id, { actorId: ownerId });
    const t1 = queued.at(-1)!.token!;
    await pipe.cancelCarousel(p.id, actor(ownerId));
    expect((await pipe.generateCarousel(p.id, actor(ownerId), { token: t1 })).error).toBe("cancelled");
    await pipe.queueGenerate(p.id, { actorId: ownerId });
    const t2 = queued.at(-1)!.token!;
    await pipe.queueGenerate(p.id, { actorId: ownerId });
    const t3 = queued.at(-1)!.token!;
    expect((await pipe.generateCarousel(p.id, actor(ownerId), { token: t2 })).error).toBe("cancelled");
    expect(imageCalls.length).toBe(0);
    expect((await events(p.id)).filter((e) => e.type === "carousel.brief").length).toBe(0);
    const r = await pipe.generateCarousel(p.id, actor(ownerId), { token: t3 });
    expect(r.error).toBeUndefined();
    expect(await versions(p.id)).toBe(1);
  }, 60_000);

  it("«Создать заново» while a run is in flight: the old run stops first, one paid run, one version", async () => {
    const p = await create();
    await pipe.queueGenerate(p.id, { actorId: ownerId });
    const t1 = queued.at(-1)!.token!;
    let t2 = "";
    let second: Promise<unknown> | null = null;
    blockAt = 1; onBlock = async () => { await pipe.queueGenerate(p.id, { actorId: ownerId }); t2 = queued.at(-1)!.token!; second = pipe.generateCarousel(p.id, actor(ownerId), { token: t2 }); };
    const first = await pipe.generateCarousel(p.id, actor(ownerId), { token: t1 });
    expect(first).toMatchObject({ error: "cancelled" });
    expect(imageCalls[0]!.aborted).toBe(true);
    await second;
    const after = await post(p.id);
    expect(after.currentVersion).toBe(1);
    expect(await versions(p.id)).toBe(1);
    // the old run drew nothing more after its abort; the new run drew its pictures
    const runs = [...new Set(imageCalls.map((c) => c.run))];
    expect(runs.length).toBe(2);
    expect(imageCalls.filter((c) => c.run === runs[0]).length).toBe(1);
    expect(imageCalls.filter((c) => c.run === runs[1]).length).toBeGreaterThanOrEqual(3);
    expect(progress.generationProgress(await events(p.id))).toMatchObject({ ended: "done", percent: 100 });
  }, 90_000);

  it("D1: an old run deaf to the signal does not hold «Создать заново»: the new run goes on after the cap, the old one commits nothing and writes no «failed»", async () => {
    const runm = await import("@/lib/content/carousel/run");
    const old = runm.setPrevRunWaitMs(300);
    try {
      const p = await create();
      await pipe.queueGenerate(p.id, { actorId: ownerId });
      const t1 = queued.at(-1)!.token!;
      let release!: (e?: Error) => void;
      deafUntil = new Promise<void>((resolve, reject) => { release = (e) => (e ? reject(e) : resolve()); });
      let second: Promise<{ error?: string }> | null = null;
      blockAt = 1; onBlock = async () => { await pipe.queueGenerate(p.id, { actorId: ownerId }); second = pipe.generateCarousel(p.id, actor(ownerId), { token: queued.at(-1)!.token! }); };
      let firstSettled = false;
      const first = pipe.generateCarousel(p.id, actor(ownerId), { token: t1 }).finally(() => { firstSettled = true; });
      // wait until the new run is queued, then for it to finish while the old one still hangs
      for (let i = 0; i < 100 && !second; i++) await new Promise((r) => setTimeout(r, 20));
      const t0 = Date.now();
      const r2 = await second!;
      expect(r2.error).toBeUndefined();
      expect(Date.now() - t0).toBeLessThan(30_000);
      expect(firstSettled).toBe(false); // the old run is still hanging
      expect((await post(p.id)).currentVersion).toBe(1);
      // the old run wakes up with an error from its deaf step: it is «stopped», not «failed», and the new version stays
      release(new Error("sharp crashed"));
      const r1 = await first;
      expect(r1.error).toBe("cancelled");
      const after = await post(p.id);
      expect(after.currentVersion).toBe(1);
      expect(after.status).toBe("ready");
      expect(after.error).toBeNull();
      expect(await versions(p.id)).toBe(1);
      const ev = await events(p.id);
      expect(ev.map((e) => e.type)).not.toContain("carousel.failed");
      expect(progress.generationProgress(ev)).toMatchObject({ ended: "done", percent: 100 });
    } finally { runm.setPrevRunWaitMs(old); }
  }, 90_000);

  it("D1: an old run that wakes up after the new one started cannot commit (assertRunAlive under the row lock)", async () => {
    const runm = await import("@/lib/content/carousel/run");
    const p = await create();
    const since = new Date(Date.now() - 1000);
    // a run that started before «Создать заново» / «Остановить»
    await D().insert(S().postEvents).values({ postId: p.id, type: "carousel.cancelled", message: "Заменено новым запуском", actor: "system" });
    const ac = new AbortController(); // its signal was never aborted (another process, or the watcher missed it)
    let threw = false;
    await runm.carouselRun(p.id, async () => {
      // inside a run that started now the cancel is older: alive
      await D().transaction(async (tx) => { await runm.assertRunAlive(p.id, tx as never); });
      return null;
    });
    // a run that started before the cancel: the commit transaction refuses
    await D().transaction(async (tx) => {
      await tx.select().from(S().posts).where(eq(S().posts.id, p.id)).for("update");
      try { await runm.withRunScopeForTest({ postId: p.id, since, signal: ac.signal }, () => runm.assertRunAlive(p.id, tx as never)); } catch (e) { threw = (e as Error).name === "RunCancelled"; }
    });
    expect(threw).toBe(true);
  }, 30_000);
});

describe("D5: one-off paid picture calls honour the run's cancel signal", () => {
  it("«новая картинка» and «фон слайда — картинка» inside a run: the request is aborted and the cancel is not turned into «не удалось»; no call after a cancel", async () => {
    const p = await create();
    await pipe.generateCarousel(p.id, actor(ownerId));
    const { withCancel } = await import("@/lib/ai/cancel");
    const regen = await import("@/lib/content/editor/regen");
    const ver = await import("@/lib/content/carousel/versions");
    const v0 = (await post(p.id)).currentVersion;
    // the picture allowance of the post is not what is tested here: the first build's pictures do not count
    const freeAllowance = () => D().delete(S().aiRuns).where(eq(S().aiRuns.agentKey, "slide_image"));
    await freeAllowance();
    // aborted while the picture is drawn
    for (const call of [() => regen.regenerateSlidePicture(p.id, 2, actor(ownerId)), () => ver.setSlideSource(p.id, 2, "ai", actor(ownerId))] as (() => Promise<unknown>)[]) {
      await freeAllowance();
      const ac = new AbortController();
      blockAt = imageCalls.length + 1; onBlock = async () => { ac.abort(); };
      const err = await withCancel(ac.signal, call).then(() => null, (e: Error) => e);
      expect(err?.name, String(err?.message)).toBe("RunCancelled");
      expect(imageCalls.at(-1)!.aborted).toBe(true);
    }
    // already stopped: no paid call at all
    const n = imageCalls.length; blockAt = null;
    const ac = new AbortController(); ac.abort();
    await expect(withCancel(ac.signal, () => regen.regenerateSlidePicture(p.id, 2, actor(ownerId)))).rejects.toMatchObject({ name: "RunCancelled" });
    await expect(withCancel(ac.signal, () => ver.setSlideSource(p.id, 3, "ai", actor(ownerId)))).rejects.toMatchObject({ name: "RunCancelled" });
    expect(imageCalls.length).toBe(n);
    expect((await post(p.id)).currentVersion).toBe(v0);
    // outside a run nothing changed: the same call still works
    await freeAllowance();
    await expect(regen.regenerateSlidePicture(p.id, 2, actor(ownerId))).resolves.toMatchObject({ version: v0 + 1 });
  }, 90_000);

  it("autoRegenerate after a generation stops at the cancel: no picture for the next lost slides", async () => {
    const p = await create();
    // every picture of the first build fails → the AI slides fall back to typography with a note («картинка не получилась»)
    gem.setGeminiFixture({ async generateContent() { imageCalls.push({ aborted: false }); throw new Error("provider down"); } } as never);
    await pipe.generateCarousel(p.id, actor(ownerId));
    const regen = await import("@/lib/content/editor/regen");
    const lost = regen.lostPictures((await build.currentLayers(p.id)) ?? []);
    expect(lost.length).toBeGreaterThanOrEqual(2);
    await D().delete(S().postEvents).where(and(eq(S().postEvents.postId, p.id), eq(S().postEvents.type, `carousel.auto_regen.${(await post(p.id)).currentVersion}`)));
    const ac = new AbortController();
    const calls: { aborted: boolean }[] = [];
    gem.setGeminiFixture({
      async generateContent(_m: string, _r: unknown, opts: { signal?: AbortSignal }) {
        const c = { aborted: false }; calls.push(c); ac.abort();
        await new Promise<void>((_res, rej) => { const t = setTimeout(() => rej(new Error("not aborted")), 15_000); opts.signal?.addEventListener("abort", () => { clearTimeout(t); c.aborted = true; rej(new Error("aborted")); }, { once: true }); if (opts.signal?.aborted) { clearTimeout(t); c.aborted = true; rej(new Error("aborted")); } });
        throw new Error("unreachable");
      },
    } as never);
    const { withCancel } = await import("@/lib/ai/cancel");
    await expect(withCancel(ac.signal, () => regen.autoRegenerate(p.id, actor(ownerId)))).rejects.toMatchObject({ name: "RunCancelled" });
    expect(calls.length).toBe(1);
    expect(calls[0]!.aborted).toBe(true);
  }, 90_000);
});

describe("«Доработать → Применить к этой карусели» through the route", () => {
  it("POST {action:'design', choice:'variant', dna} makes a new version in that look", async () => {
    const p = await pipe.createCarouselPost({ business: "polar", request: "Карусель про уют", language: "ru", userId: ownerId, design: "unique" });
    await pipe.generateCarousel(p.id, actor(ownerId));
    const cur = store.postDesignOfLayers(await build.currentLayers(p.id)) as { dna: import("@/lib/content-core/carousel-design/dna/types").Dna };
    const { refineVariants } = await import("@/lib/content-core/carousel-design/refine");
    const dna = refineVariants(cur.dna, { chips: ["layout"] })[0]!;
    const flags = await import("@/lib/auth/flags"); await flags.setFeatureFlag("content.carousel", true); flags.clearFeatureFlagCache();
    const spy = vi.spyOn(auth, "requireSession").mockResolvedValue({ userId: ownerId, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: {}, approveLimitCents: null, features: {} } as never);
    try {
      const route = await import("@/app/api/content/carousel/[id]/route");
      const res = await route.POST(new Request(`http://x/api/content/carousel/${p.id}`, { method: "POST", body: JSON.stringify({ action: "design", choice: "variant", dna }) }), { params: Promise.resolve({ id: p.id }) });
      expect(res.status, await res.clone().text()).toBe(200);
      const look = store.postDesignOfLayers(await build.currentLayers(p.id)) as { dna: { composition: { archetype: string } } };
      expect(look.dna.composition.archetype).toBe(dna.composition.archetype);
      expect((await post(p.id)).currentVersion).toBe(2);
    } finally { spy.mockRestore(); }
  }, 90_000);
});
void and;
