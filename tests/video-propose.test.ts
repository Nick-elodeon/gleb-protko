/**
 * Видео из бота → готовый ролик (03-spec §7.5): тишина 10 минут → предложение `video.publish` → монтаж (ИИ-план по кадрам) → рендер воркером →
 * карточка «Опубликовать ролик?» с честной меткой Instagram → «Комментарий» = версия 2 + правило area=video. ffmpeg и модель — заглушки.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";
import { jpeg } from "./pool-helpers";

useTestEnv();
const enq: { name: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/queue", () => ({
  Q: { generateCarousel: "generate-carousel", generatePost: "generate-post", renderPost: "render-post", ingestAsset: "ingest-asset", publishPost: "publish-post", crawlCatalog: "crawl-catalog", aiLoop: "ai-loop" },
  enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { enq.push({ name, data }); return "job"; }), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
let frameJpeg: Buffer;
let analyseCalls: { frames: boolean; audio: boolean }[] = [];
vi.mock("@/lib/video-editor/auto-media", () => ({
  probeVideo: vi.fn(async () => ({ duration: 20, width: 1080, height: 1920, hasAudio: true })),
  analyseVideo: vi.fn(async (_b: Buffer, o: { frames: boolean; audio: boolean }) => {
    analyseCalls.push({ frames: o.frames, audio: o.audio });
    return {
      probe: { duration: 20, width: 1080, height: 1920, hasAudio: true }, spans: [{ start: 1, end: 9 }], keep: [{ start: 1, end: 9 }, { start: 11, end: 18 }], wav: null,
      frames: o.frames ? [0, 4, 8, 12, 16].map((t) => ({ t, jpeg: frameJpeg })) : [],
    };
  }),
}));

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env"), flags: typeof import("@/lib/auth/flags");
let pool: typeof import("@/lib/ai/loop/pool-propose"), pv: typeof import("@/lib/pool/propose-video"), auto: typeof import("@/lib/video-editor/auto"), loop: typeof import("@/lib/ai/loop"), st: typeof import("@/lib/storage");
const D = () => dbm.db();
const S = () => dbm.schema;
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags");
  pool = await import("@/lib/ai/loop/pool-propose"); pv = await import("@/lib/pool/propose-video"); loop = await import("@/lib/ai/loop"); st = await import("@/lib/storage");
  await import("@/lib/pool/propose"); // registers the handler of the worker job
  auto = await import("@/lib/video-editor/auto");
  frameJpeg = await jpeg("#223355", 240, 426);
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate posts, post_events, post_versions, assets, material_items, material_collections, material_collection_items, material_source_files, material_usages, approvals, ai_proposals, design_lessons, automation_rules, publication_deliveries, notifications, video_projects, video_versions, brand restart identity cascade`);
  flags.clearFeatureFlagCache();
  enq.length = 0; analyseCalls = [];
  const { hashPassword } = await import("@/lib/auth");
  [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: await hashPassword("pw-123456"), role: "owner", job: "owner", active: true }).returning();
  client.setFixtureClient(null);
});

let n = 0;
/** A video in the pool (bytes in storage so the montage can read it). `aiAllowed` = the owner let the AI see it. */
async function video(over: { business?: "polar" | "homestory"; aiAllowed?: boolean; sensitive?: boolean; bytes?: number; seconds?: number } = {}) {
  n++;
  const key = `pool/vid-test-${Date.now()}-${n}.mp4`;
  const bytes = Buffer.from("fake-mp4-" + n);
  await st.putObject(key, bytes, "video/mp4");
  const [a] = await D().insert(S().assets).values({ kind: "video", storageKey: key, mime: "video/mp4", bytes: over.bytes ?? bytes.length, durationSec: over.seconds ?? 20, source: "telegram", visibility: "private", dataClass: "C2" }).returning();
  const [m] = await D().insert(S().materialItems).values({
    kind: "video", assetId: a.id, sourceKind: "telegram", business: over.business ?? "polar", capturedAt: new Date(), ingestState: "done", sourceState: "live", state: "inbox",
    aiAllowed: over.aiAllowed ?? true, sensitive: over.sensitive ?? false,
  } as never).returning();
  return { m, a };
}
async function batch(materialIds: string[], lastAt: Date, business: "polar" | "homestory" = "polar") {
  const [c] = await D().insert(S().materialCollections).values({ kind: "auto_batch", business, chatId: "42", sourceRef: `tg:42:win:${Math.random()}`, lastItemAt: lastAt, createdAt: lastAt }).returning();
  for (const [i, id] of materialIds.entries()) await D().insert(S().materialCollectionItems).values({ collectionId: c.id, materialId: id, position: i });
  return c;
}
const proposals = () => D().select().from(S().aiProposals);
const edl = (over: Record<string, unknown> = {}) => ({
  goal: "Ролик", format: "reel", segments: [{ src: 0, in: 1, out: 9, speed: 1, focusX: 0.4 }, { src: 0, in: 11, out: 18, speed: 1, focusX: 0.5 }],
  subtitles: { enabled: false, lines: [], emphasis: [] }, plaques: [], intro: null, outro: null, zooms: [], music: null, cover: { time: 2, title: "" }, notes: "Без пауз", ...over,
});
/** Plays the worker: the render finished, the post is ready with its cover and file. */
async function finishRender(postId: string) {
  const cover = await st.putObject(`out/cover-${postId}.jpg`, frameJpeg, "image/jpeg").then(() => `out/cover-${postId}.jpg`);
  const [vid] = await D().insert(S().assets).values({ kind: "video", storageKey: `out/reel-${postId}.mp4`, mime: "video/mp4", bytes: 10, source: "generated", visibility: "private", dataClass: "C2" }).returning();
  const [img] = await D().insert(S().assets).values({ kind: "image", storageKey: cover, mime: "image/jpeg", bytes: frameJpeg.length, source: "generated", visibility: "private", dataClass: "C2" }).returning();
  await D().update(S().posts).set({ status: "ready", outputAssetIds: [vid.id], coverAssetId: img.id, caption: "Подпись ролика", updatedAt: new Date() }).where(eq(S().posts.id, postId));
}
const pendingCards = () => D().select().from(S().approvals).where(eq(S().approvals.status, "pending"));
const T0 = new Date("2026-11-20T10:00:00Z");
const min = (m: number) => new Date(T0.getTime() + m * 60_000);

describe("video-propose: тишина 10 минут", () => {
  it("пачка с видео ждёт 10 минут после последнего файла; потом одно предложение video.publish без текста людей в фактах", async () => {
    const v = await video();
    const c = await batch([v.m.id], T0);
    expect(await pool.runPoolPropose(min(9))).toMatchObject({ taken: 0 });
    expect(await proposals()).toHaveLength(0);
    const r = await pool.runPoolPropose(min(11));
    expect(r.taken).toBe(1);
    const ps = await proposals();
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ fn: "video.publish", agentKey: "video_edl", business: "polar", status: "pending", dedupeKey: `pool-video:${c.id}:${v.a.id}` });
    expect(ps[0]!.payload).toMatchObject({ kind: "video_from_pool", state: "queued", assetId: v.a.id });
    expect(JSON.stringify(ps[0]!.facts)).not.toMatch(/fake-mp4/);
    expect(await pendingCards()).toHaveLength(0); // карточки ещё нет: ролика нет
  });

  it("нельзя предлагать одну пачку дважды", async () => {
    const v = await video();
    const c = await batch([v.m.id], T0);
    await pool.runPoolPropose(min(11));
    expect(await pool.runPoolPropose(min(30))).toMatchObject({ taken: 0 });
    const again = await pv.proposeVideoFromPool(c.id);
    expect(again.created).toBe(0);
    expect(await proposals()).toHaveLength(1);
  });

  it("слишком длинное, тяжёлое, особое видео не собирается: честная причина, предложения нет", async () => {
    const long = await video({ seconds: 200 });
    const big = await video({ bytes: 310 * 1024 * 1024 });
    const sens = await video({ sensitive: true });
    expect((await pv.proposeVideoFromPool((await batch([long.m.id], T0)).id)).skipped).toMatch(/180|3 мин/);
    expect((await pv.proposeVideoFromPool((await batch([big.m.id], T0)).id)).skipped).toMatch(/МБ/);
    expect((await pv.proposeVideoFromPool((await batch([sens.m.id], T0)).id)).created).toBe(0);
    expect(await proposals()).toHaveLength(0);
  });
});

describe("video-propose: монтаж, карточка, метка Instagram", () => {
  it("ИИ-план → пост reel с cut → после рендера одна карточка «Опубликовать ролик?» с меткой «опубликуете сами»", async () => {
    const v = await video();
    const c = await batch([v.m.id], T0);
    await pool.runPoolPropose(min(11));
    const f = fixture(() => edl()); client.setFixtureClient(f.client as never);

    const run = await auto.runMontageJob(min(12));
    expect(run.built).toBe(1);
    expect(analyseCalls[0]).toMatchObject({ frames: true }); // гейт пропустил: кадры идут ИИ
    expect(f.calls).toHaveLength(1);
    const [pr] = await proposals();
    const x = pr!.payload as Record<string, any>;
    expect(x.state).toBe("rendering");
    expect(pr!.subjectType).toBe("post");
    const [post] = await D().select().from(S().posts).where(eq(S().posts.id, pr!.subjectId!));
    expect(post).toMatchObject({ format: "reel", origin: "video", business: "polar" });
    expect(post!.videoOptions?.cut?.segments).toEqual([{ start: 1, end: 9 }, { start: 11, end: 18 }]);
    expect(post!.videoOptions?.captions).toBe(false); // без титров по умолчанию
    expect(post!.sourceAssetIds).toEqual([v.a.id]);
    expect(enq.filter((e) => e.name === "generate-post")).toHaveLength(1);
    expect(await pendingCards()).toHaveLength(0); // пока рендерится, честный статус, не карточка
    expect((await auto.montageStatus(pr!.id))?.state).toBe("rendering");

    await finishRender(post!.id);
    expect((await auto.runMontageJob(min(15))).finished).toBe(1);
    expect((await auto.runMontageJob(min(16))).finished).toBe(0); // вторую карточку не делаем
    const cards = await pendingCards();
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    const pvw = card.preview as Record<string, any>;
    expect(card.kind).toBe("post.publish");
    expect(pvw).toMatchObject({ origin: "video", ig: { connected: false } });
    expect(String(pvw.igLabel)).toContain("опубликуете сами");
    expect(pvw.imageKey).toBeTruthy(); // кадр-превью
    expect(pvw.videoHref).toBe(`/content/video/${x.projectId}?source=${v.a.id}`);
    const [after] = await proposals();
    expect(after).toMatchObject({ approvalId: card.id, status: "pending" });
    expect((after!.payload as any).state).toBe("asked");
    expect((await D().select().from(S().materialCollections).where(eq(S().materialCollections.id, c.id)))[0]!.postId).toBe(post!.id);

    // кнопки карточки: «Другой монтаж» ведёт в редактор с этим планом
    const { sessionFromUser } = await import("@/lib/auth");
    const { approvalViews } = await import("@/lib/approvals");
    const { toCardModel } = await import("@/lib/decisions/card-model");
    const [view] = await approvalViews(await sessionFromUser(owner), [card]);
    const model = toCardModel(view!, { now: new Date(), caps: { adsWrite: false, messageChannel: false, instagram: { polar: false, homestory: false } } });
    expect(model.altLabel).toBe("Другой монтаж");
    expect(model.altHref).toBe(pvw.videoHref);
    expect(await D().select().from(S().publicationDeliveries)).toHaveLength(0); // ничего не опубликовано
  });

  it("метка Instagram: подключён с @ник и без ника, не подключён; на латышском тоже", async () => {
    const { igLabel } = await import("@/lib/video-editor/auto-texts");
    expect(igLabel({ connected: true, handle: "@polar.recovery" }, "ru")).toContain("@polar.recovery");
    expect(igLabel({ connected: true, handle: null }, "ru")).toMatch(/Instagram подключён/);
    expect(igLabel({ connected: false, handle: null }, "ru")).toMatch(/опубликуете сами/);
    expect(igLabel({ connected: false, handle: null }, "lv")).not.toMatch(/[а-яё]/i);
    expect(igLabel({ connected: true, handle: "@x" }, "lv")).toContain("@x");
  });

  it("видео с людьми (гейт не пропускает): ИИ кадры не видит, монтаж по правилам, это сказано в карточке", async () => {
    const v = await video({ aiAllowed: false });
    await batch([v.m.id], T0);
    await pool.runPoolPropose(min(11));
    const f = fixture(() => edl()); client.setFixtureClient(f.client as never);
    await auto.runMontageJob(min(12));
    expect(f.calls).toHaveLength(0);
    expect(analyseCalls[0]).toMatchObject({ frames: false, audio: false });
    const [pr] = await proposals();
    expect((pr!.payload as any).how).toBe("people");
    await finishRender(pr!.subjectId!);
    await auto.runMontageJob(min(15));
    const [card] = await pendingCards();
    expect((card!.preview as any).how).toBe("people");
  });
});

describe("video-propose: «Комментарий» → версия 2 и правило area=video", () => {
  it("комментарий закрывает карточку, ставит монтаж заново с правкой владельца; правка становится правилом для video_edl", async () => {
    const v = await video();
    await batch([v.m.id], T0);
    await pool.runPoolPropose(min(11));
    const rule = { kind: "preference", rule_text: "Ролики короче: оставлять только самое важное", polarity: "do", area: "video", topic: "content", agent_keys: ["video_edl"], fns: ["video.publish"], constraint: null };
    const f = fixture((p, k) => ((p.tool_choice?.name ?? "") === "submit" || k === 1 ? edl() : p.tool_choice?.name?.includes("rule") ? rule : edl()));
    client.setFixtureClient(f.client as never);
    await auto.runMontageJob(min(12));
    const [pr0] = await proposals();
    await finishRender(pr0!.subjectId!);
    await auto.runMontageJob(min(15));
    const [card] = await pendingCards();
    client.setFixtureClient(fixture((p, k) => (JSON.stringify(p.tools ?? "").includes("rule_text") ? rule : edl({ segments: [{ src: 0, in: 1, out: 6, speed: 1, focusX: 0.5 }] }))).client as never);

    const res = await (await import("@/lib/approvals/revise")).reviseApproval({ userId: owner.id }, card!.id, "Сделай короче, оставь только главное");
    expect(res).toMatchObject({ ok: true, version: 2 });
    const [old] = await D().select().from(S().approvals).where(eq(S().approvals.id, card!.id));
    expect(old!.status).not.toBe("pending");
    const [pr] = await proposals();
    expect(pr!.status).toBe("pending");
    expect(pr!.approvalId).toBeNull();
    expect(pr!.payload).toMatchObject({ state: "queued", revision: { n: 2, comment: "Сделай короче, оставь только главное" } });

    // урок: правка владельца → правило area=video, видимое монтажёру
    const lessons = await loop.lessonsFor("video_edl", "polar", "video.publish");
    expect(lessons.map((l) => l.rule).join(" ")).toMatch(/корот|важн/i);

    // версия 2: монтаж собирается заново, новый рендер, новая карточка
    // монтаж идёт минутами позже первого: окно «не чаще раза в 20 с» у агента к тому времени закрыто
    await D().execute(sql`update ai_runs set created_at = created_at - interval '10 minutes'`);
    const run = await auto.runMontageJob(min(20));
    expect(run.built).toBe(1);
    const [p2] = await D().select().from(S().posts).where(eq(S().posts.id, pr0!.subjectId!));
    expect(p2!.videoOptions?.cut?.segments).toEqual([{ start: 1, end: 6 }]);
    expect(enq.filter((e) => e.name === "render-post")).toHaveLength(1);
    await finishRender(p2!.id);
    await auto.runMontageJob(min(25));
    const cards = await pendingCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.id).not.toBe(card!.id);
    expect((await import("@/lib/video-editor/auto-card").then((m) => m.videoCardInfo(p2!.id)))?.revision).toMatchObject({ n: 2, comment: "Сделай короче, оставь только главное" });
    const vs = await D().select().from(S().videoVersions);
    expect(vs.filter((x) => x.source === "ai_plan").length).toBeGreaterThanOrEqual(2);
  });
});
