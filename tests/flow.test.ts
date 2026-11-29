import { describe, it, expect, beforeAll, vi, afterAll } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();

// ---- mocks: queue (we drive jobs by hand) and AI (no network in tests)
const enqueued: { name: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/queue", () => ({
  Q: {
    ingestAsset: "ingest-asset", generatePost: "generate-post", renderPost: "render-post", processVideo: "process-video",
    publishPost: "publish-post", syncInsights: "sync-insights", syncAds: "sync-ads", syncBookings: "sync-bookings",
    refreshToken: "refresh-ig-token", weeklyReport: "weekly-report", notify: "notify",
  },
  enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { enqueued.push({ name, data }); return "job"; }),
}));
vi.mock("@/lib/ai", async (orig) => {
  const real = await orig<typeof import("@/lib/ai")>();
  return {
    ...real,
    describeImage: vi.fn(async () => ({ description: "Купель со льдом", tags: ["купель"] })),
    generatePost: vi.fn(async (input: Parameters<typeof real.generatePost>[0]) => {
      const byFormat = {
        carousel: [
          { template: "slide_cover", assetIndex: 0, fields: { title: "5 ошибок новичка в ледяной воде", subtitle: "и как их избежать" } },
          { template: "slide_point", assetIndex: 1, fields: { title: "Задерживать дыхание", body: "Сделай длинный выдох." } },
          { template: "slide_cta", assetIndex: null, fields: { title: "Готов?", cta: "Записаться" } },
        ],
        story: [{ template: "story_photo_title", assetIndex: 0, fields: { title: "Rīta ledus 7:00", cta: "Pieraksties" } }],
        post: [{ template: "post_photo_title", assetIndex: 0, fields: { title: "Ledus un elpa" } }],
        reel: [
          { template: "reel_cover", assetIndex: 0, fields: { title: "3 минуты при +4 °C" } },
          { template: "reel_endcard", assetIndex: null, fields: { title: "Твой ритуал", cta: "Записаться" } },
        ],
      } as const;
      return real.validateGenerated({
        pillar: "education", frames: byFormat[input.format].map((f) => ({ ...f })), caption: "Хук.\n\nТекст.", hashtags: ["#polarrecoveryclub"], coverTitle: "3 минуты",
      }, input.format, input.assets);
    }),
  };
});

// ---- fake Instagram + Telegram HTTP
const igCalls: { method: string; path: string; params: Record<string, string> }[] = [];
let igMode: "ok" | "transient" | "fatal" = "ok";
let seq = 0;
async function fakeIgFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const params: Record<string, string> = Object.fromEntries(method === "POST" ? new URLSearchParams(String(init?.body)) : url.searchParams);
  const path = url.pathname.replace(/^\/v[\d.]+\//, "");
  igCalls.push({ method, path, params });
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  if (method === "POST" && path.endsWith("/media")) {
    if (igMode === "transient") return new Response(JSON.stringify({ error: { message: "Service temporarily unavailable", code: 2, is_transient: true } }), { status: 503 });
    if (igMode === "fatal") return new Response(JSON.stringify({ error: { message: "Invalid parameter", code: 100 } }), { status: 400 });
    return ok({ id: `c${++seq}` });
  }
  if (method === "POST" && path.endsWith("/media_publish")) return ok({ id: `m${++seq}` });
  if (params.fields === "status_code,status") return ok({ status_code: "FINISHED" });
  if (params.fields === "permalink") return ok({ permalink: `https://www.instagram.com/p/${path}/` });
  return ok({});
}
const tgCalls: string[] = [];
async function fakeTgFetch(input: RequestInfo | URL) {
  const u = String(input);
  tgCalls.push(u.split("/").pop()!);
  if (u.includes("/file/bot")) return new Response(new Uint8Array(await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#88c" } }).jpeg().toBuffer()));
  if (u.endsWith("/getFile")) return new Response(JSON.stringify({ ok: true, result: { file_path: "photos/x.jpg", file_size: 1000 } }));
  if (u.endsWith("/sendMediaGroup")) return new Response(JSON.stringify({ ok: true, result: [{ message_id: 1 }] }));
  return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }));
}

let posts: typeof import("@/lib/posts");
let assets: typeof import("@/lib/assets");
let dbm: typeof import("@/lib/db");
let img1: string, img2: string, vid: string;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  // старый единый ключ Instagram (env) — аккаунт Polar: посты этого теста polar
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
  (await import("@/lib/instagram")).setFetch(fakeIgFetch as typeof fetch);
  (await import("@/lib/telegram")).setTelegramFetch(fakeTgFetch as typeof fetch);
  posts = await import("@/lib/posts");
  assets = await import("@/lib/assets");
  await posts.getBrand();
  const mk = (c: string) => sharp({ create: { width: 1200, height: 1500, channels: 3, background: c } }).jpeg().toBuffer();
  img1 = (await assets.ingestBuffer({ buf: await mk("#3a7ca5"), mime: "image/jpeg", name: "a.jpg" })).id;
  img2 = (await assets.ingestBuffer({ buf: await mk("#0b2238"), mime: "image/jpeg", name: "b.jpg" })).id;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=720x1280:r=30:d=5", "-f", "lavfi", "-i", "sine=f=330:d=5",
    "-c:v", "libx264", "-c:a", "aac", "-shortest", "/tmp/polar-test-vertical.mp4"]);
  vid = (await assets.ingestBuffer({ buf: readFileSync("/tmp/polar-test-vertical.mp4"), mime: "video/mp4", name: "v.mp4" })).id;
  // M1-11: the publication gate wants «людей нет» confirmed by a person for the test material (a real owner answers the bot keyboard).
  await dbm.db().update(dbm.schema.materialItems).set({ peopleState: "none", peopleSource: "human" });
});

afterAll(async () => { await dbm.closeDb(); });

describe("content pipeline", () => {
  it("carousel: generate → render → preview → approve → publish", async () => {
    const p = await posts.createPost({ format: "carousel", language: "ru", brief: "ошибки новичков", assetIds: [img1, img2], telegramChatId: "777" });
    expect(enqueued.at(-1)).toMatchObject({ name: "generate-post", data: { postId: p.id } });
    await posts.runGenerate(p.id);
    let cur = await posts.getPost(p.id);
    expect(cur.status).toBe("pending_approval");
    expect(cur.outputAssetIds).toHaveLength(3);
    expect(tgCalls).toContain("sendMediaGroup");

    const r = await posts.approvePost(p.id, "now");
    expect(r.future).toBe(false);
    expect(enqueued.at(-1)?.name).toBe("publish-post");
    igCalls.length = 0;
    await posts.publishPost(p.id);
    cur = await posts.getPost(p.id);
    expect(cur.status).toBe("published");
    expect(cur.igPermalink).toMatch(/instagram\.com/);
    const creates = igCalls.filter((c) => c.method === "POST" && c.path.endsWith("/media"));
    expect(creates.filter((c) => c.params.is_carousel_item === "true")).toHaveLength(3);
    expect(creates.find((c) => c.params.media_type === "CAROUSEL")?.params.caption).toContain("#polarrecoveryclub");
    expect(creates[0].params.image_url).toMatch(/^https:\/\/polar\.example\.com\/api\/files\/out\//);
  });

  it("reel: video is cut, normalised, gets a cover and NO end card by default, publishes as REELS", async () => {
    const p = await posts.createPost({ format: "reel", language: "ru", assetIds: [vid] });
    await posts.runGenerate(p.id);
    const cur = await posts.getPost(p.id);
    expect(cur.status).toBe("ready");
    const [out] = await assets.getAssets(cur.outputAssetIds);
    expect(out.kind).toBe("video");
    expect(out.durationSec!).toBeLessThan(6); // 5 s, no static end card unless the person turns it on (owner, 29.11)
    expect(cur.coverAssetId).toBeTruthy();
    await posts.approvePost(p.id, "now");
    igCalls.length = 0;
    await posts.publishPost(p.id);
    const create = igCalls.find((c) => c.method === "POST" && c.path.endsWith("/media"))!;
    expect(create.params.media_type).toBe("REELS");
    expect(create.params.cover_url).toMatch(/\/api\/files\/out\//);
    expect((await posts.getPost(p.id)).status).toBe("published");
  });

  it("story: image frame + video story are published as separate STORIES", async () => {
    const p = await posts.createPost({ format: "story", language: "lv", assetIds: [img1, vid] });
    await posts.runGenerate(p.id);
    const cur = await posts.getPost(p.id);
    expect(cur.outputAssetIds).toHaveLength(2);
    await posts.approvePost(p.id, "now");
    igCalls.length = 0;
    await posts.publishPost(p.id);
    const creates = igCalls.filter((c) => c.method === "POST" && c.path.endsWith("/media"));
    expect(creates.map((c) => c.params.media_type)).toEqual(["STORIES", "STORIES"]);
    expect(creates[1].params.video_url).toBeTruthy();
    expect(creates.every((c) => !c.params.caption)).toBe(true);
  });

  it("scheduling picks a future brand slot", async () => {
    const p = await posts.createPost({ format: "post", assetIds: [img1] });
    await posts.runGenerate(p.id);
    const r = await posts.approvePost(p.id, "slot");
    expect(r.future).toBe(true);
    expect((await posts.getPost(p.id)).status).toBe("scheduled");
    // a job firing early must not publish
    await posts.publishPost(p.id);
    expect((await posts.getPost(p.id)).status).toBe("scheduled");
  });

  it("transient Instagram errors are retried, fatal ones fail and notify", async () => {
    const p = await posts.createPost({ format: "post", assetIds: [img2], telegramChatId: "777" });
    await posts.runGenerate(p.id);
    await posts.approvePost(p.id, "now");
    igMode = "transient";
    await expect(posts.publishPost(p.id)).rejects.toThrow(/temporarily/);
    // the retry waits (backoff): the post is «scheduled» until the new time, which the test brings forward
    expect((await posts.getPost(p.id)).status).toBe("scheduled");
    await dbm.db().update(dbm.schema.publicationDeliveries).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(dbm.schema.publicationDeliveries.postId, p.id));
    igMode = "fatal";
    tgCalls.length = 0;
    await posts.publishPost(p.id);
    expect((await posts.getPost(p.id)).status).toBe("failed");
    expect(tgCalls).toContain("sendMessage");
    igMode = "ok";
  });

  it("concurrent publish jobs post only once; a retry after success does not re-publish", async () => {
    const p = await posts.createPost({ format: "post", assetIds: [img1] });
    await posts.runGenerate(p.id);
    await posts.approvePost(p.id, "now");
    igCalls.length = 0;
    await Promise.all([posts.publishPost(p.id), posts.publishPost(p.id)]);
    expect(igCalls.filter((c) => c.path.endsWith("/media_publish"))).toHaveLength(1);
    expect((await posts.getPost(p.id)).status).toBe("published");

    // Simulate: IG publish succeeded, then a later step crashed and the job is retried.
    const q = await posts.createPost({ format: "post", assetIds: [img2] });
    await posts.runGenerate(q.id);
    await posts.approvePost(q.id, "now");
    await dbm.db().update(dbm.schema.posts).set({ igMediaIds: ["m-already"] }).where(eq(dbm.schema.posts.id, q.id));
    igCalls.length = 0;
    await posts.publishPost(q.id);
    expect(igCalls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect((await posts.getPost(q.id)).status).toBe("published");
  });

  it("transient error on the final attempt fails the post and notifies", async () => {
    const p = await posts.createPost({ format: "post", assetIds: [img1], telegramChatId: "777" });
    await posts.runGenerate(p.id);
    await posts.approvePost(p.id, "now");
    igMode = "transient";
    tgCalls.length = 0;
    await posts.publishPost(p.id, { finalAttempt: true });
    expect((await posts.getPost(p.id)).status).toBe("failed");
    expect(tgCalls).toContain("sendMessage");
    igMode = "ok";
  });

  it("regenerate/render are no-ops on scheduled or published posts", async () => {
    const p = await posts.createPost({ format: "post", assetIds: [img1] });
    await posts.runGenerate(p.id);
    await posts.approvePost(p.id, "slot");
    await posts.runGenerate(p.id, "другой вариант");
    await posts.runRender(p.id);
    expect((await posts.getPost(p.id)).status).toBe("scheduled");
  });
});

describe("telegram bot", () => {
  it("collects a photo, then creates a post from the format button", async () => {
    const bot = await import("@/lib/bot");
    await bot.handleUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 777 }, photo: [{ file_id: "f1", file_size: 1000 }], caption: "утренний лёд" } });
    const [s] = await dbm.db().select().from(dbm.schema.telegramSessions);
    expect(s.pendingAssetIds).toHaveLength(1);
    expect(s.pendingBrief).toBe("утренний лёд");
    const before = enqueued.length;
    await bot.handleUpdate({ update_id: 2, callback_query: { id: "cb", data: "fmt:story:lv", message: { chat: { id: 777 }, message_id: 5 } } });
    expect(enqueued.slice(before).map((e) => e.name)).toContain("generate-post");
    const [s2] = await dbm.db().select().from(dbm.schema.telegramSessions);
    expect(s2.pendingAssetIds).toHaveLength(0);
  });
  it("ignores chats that are not allow-listed", async () => {
    const bot = await import("@/lib/bot");
    tgCalls.length = 0;
    await bot.handleUpdate({ update_id: 3, message: { message_id: 1, chat: { id: 999 }, text: "привет" } });
    expect(tgCalls).toHaveLength(0);
  });
});

describe("metrics", () => {
  // Обновлено в W2 fx2: с П4 W2 (7047fa4) «Получено» = журнал платежей (не цены записей Altegio), визиты Altegio без оплаты —
  // отдельной строкой «ожидается» (`unpaidVisits`), заявки с рекламы — люди в CRM, цена заявки — от 5 заявок (решения §12).
  // Старый тест ждал revenue = сумму цен записей (50) и cpl по результатам кабинета — это прежнее, отменённое поведение.
  it("aggregates bookings, payments and ads for a period", async () => {
    const { periodMetrics } = await import("@/lib/metrics");
    const d = dbm.db(), s = dbm.schema;
    const now = new Date();
    await d.insert(s.bookings).values([
      { id: "1", startsAt: now, status: "attended", isFirstVisit: true, amount: "25" },
      { id: "2", startsAt: now, status: "booked", amount: "25" },
      { id: "3", startsAt: now, status: "cancelled", amount: "25" },
      { id: "4", startsAt: now, status: "attended", amount: "30" },
      // удалённая в Altegio запись хранится отменённой, но отменой клиента не считается
      { id: "5", startsAt: now, status: "cancelled", amount: "25", raw: { deleted: true } },
    ]);
    const [c] = await d.insert(s.contacts).values({ name: "Гость" } as never).returning();
    await d.insert(s.payments).values({ business: "polar", contactId: c.id, amount: "30", bookingId: "4", paidAt: now } as never);
    await d.insert(s.payments).values({ business: "homestory", contactId: c.id, amount: "20", paidAt: now } as never);
    const day = now.toISOString().slice(0, 10);
    await d.insert(s.adInsightsDaily).values({ id: `${day}:c1`, day, campaignId: "c1", campaignName: "Test", spend: "30", leads: 3, clicks: 40 });
    const m = await periodMetrics(new Date(now.getTime() - 86_400_000), new Date(now.getTime() + 86_400_000));
    expect(m.bookings).toBe(3);
    expect(m.firstVisits).toBe(1);
    expect(m.cancelled).toBe(1);
    expect(m.revenue).toBe(50); // платежи Polar 30 + HomeStory 20; цены записей не складываются
    expect(m.unpaidVisits).toBe(25); // посещение «1» без оплаты — ожидается, в revenue не входит
    expect(m.adSpend).toBe(30);
    expect(m.cpl).toBeNull(); // заявок с рекламы в CRM нет (меньше 5) — цену заявки не показываем
    expect(m.published.carousel).toBe(1);
  });
});
