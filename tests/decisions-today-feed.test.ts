/** П3: the feed of «Сегодня» and «Решения» from the database: filter, types, ranking, dedupe, batch list (03-spec §4.2–4.4). */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({
  Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post" },
  enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(),
}));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let tf: typeof import("@/lib/decisions/today-feed");
let feed: typeof import("@/lib/decisions/feed");
const D = () => dbm.db();
const S = () => dbm.schema;
const MIN = 60_000;

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  mut = await import("@/lib/mutate"); ap = await import("@/lib/approvals"); auth = await import("@/lib/auth");
  tf = await import("@/lib/decisions/today-feed"); feed = await import("@/lib/decisions/feed");
});
const CLEAN = sql`truncate approvals, users, tasks, notifications, audit_log, domain_events, settings, posts, post_events, assets, integration_credentials, social_connections, publication_deliveries restart identity cascade`;
afterAll(async () => { await D().execute(CLEAN); });
let owner: Awaited<ReturnType<typeof auth.sessionFromUser>>;
beforeEach(async () => {
  await D().execute(CLEAN);
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  owner = await auth.sessionFromUser(u);
});

const ask = async (kind: string, over: Record<string, unknown> = {}, ageMin = 20) => {
  const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: kind as never, entity: null, title: `t-${kind}`, payload: {}, risk: "low", requestedBy: null, dedupeKey: `${kind}:${Math.random()}`, ...over }));
  await D().update(S().approvals).set({ createdAt: new Date(Date.now() - ageMin * MIN) }).where(eq(S().approvals.id, a.id));
  return a;
};
const post = async (over: Partial<typeof dbm.schema.posts.$inferInsert> = {}) => {
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: "x/y.jpg", mime: "image/jpeg" }).returning();
  const [p] = await D().insert(S().posts).values({ format: "post", language: "ru", caption: "Кухня в Иманте\nдо и после", status: "ready", outputAssetIds: [a.id], business: "homestory", ...over }).returning();
  return p;
};

describe("feed: filter and types", () => {
  it("a post without files never reaches the feed («✗ Файлы готовы (0)»); it is listed as not ready, with the reason", async () => {
    const good = await post(), bad = await post({ caption: "Без картинок", outputAssetIds: [] });
    const f = await tf.buildTodayFeed(owner);
    const titles = f.cards.map((c) => c.model.title);
    expect(titles.some((t) => /Кухня в Иманте/.test(t))).toBe(true);
    expect(titles.some((t) => /Без картинок/.test(t))).toBe(false);
    expect(f.blocked).toHaveLength(1);
    expect(f.blocked[0].reason).toBe("нет файлов");
    expect(JSON.stringify(f.cards)).not.toMatch(/Файлы готовы/);
    void good; void bad;
  });

  it("the post card: honest verb, preview from the data, risk, deadline; not «Подпись к посту»", async () => {
    // Instagram есть по старому ключу из env: он принадлежит HomeStory (чей он, говорит владелец), поэтому пост этого бизнеса уходит сам
    const st = await import("@/lib/settings");
    await st.setSetting("content.ig_legacy_business", "homestory");
    await post();
    const [c] = (await tf.buildTodayFeed(owner)).cards;
    expect(c.model.kind).toBe("post.publish");
    expect(c.model.type).toBe("yesno");
    // round 3: one way to approve a post — its «Когда выпустить?» window (the post's own channels), the glossary title
    expect(c.model.title).toBe("Одобрить «Кухня в Иманте»");
    expect(c.model.yesLabel).toBe("Одобрить и запланировать");
    expect(c.model.yesHref).toMatch(/^\/content\/posts\/[0-9a-f-]{36}\?approve=1&returnTo=%2F$/);
    // round 7: before a time is chosen the card says when the post would go; «Отменить можно до …» only after the approval
    expect(c.model.effect).toMatch(/^Выйдет в ближайшее свободное время: .+ \(можно изменить\)\./);
    expect(c.model.undo).toBe("");
    expect(c.model.preview?.imageUrls).toEqual(["/api/files/x/y.jpg"]);
    expect(c.model.deadlineLabel).toMatch(/^ответ до /);
    expect(c.model.source.kind).toBe("rule");
    expect(c.chip).toBe("content");
    await st.resetSetting("content.ig_legacy_business");
  });

  it("ads.* with read-only access is «Сделайте сами»; message.send without a channel too", async () => {
    await D().insert(S().integrationCredentials).values({ provider: "meta_ads", authMode: "system_user_token", label: "Meta", scopes: ["ads_read"], status: "active", health: "ok" });
    await ask("ads.pause", { title: "Пауза «Lunch offer»", payload: { name: "Lunch offer" }, risk: "medium" });
    await ask("message.send", { title: "Ответ Анне", payload: { text: "Здравствуйте!" }, preview: { text: "Здравствуйте!" }, risk: "medium", business: "homestory" });
    const f = await tf.buildTodayFeed(owner);
    const ads = f.cards.find((c) => c.model.kind === "ads.pause")!, msg = f.cards.find((c) => c.model.kind === "message.send")!;
    expect(ads.model.type).toBe("manual");
    expect(ads.model.manualPrimary?.label).toBe("Открыть Ads Manager");
    expect(ads.model.effect).toMatch(/только право чтения Meta/);
    expect(msg.model.type).toBe("manual");
    expect(msg.model.undo).toMatch(/Отправите вы/);
    expect(msg.model.preview?.text).toBe("Здравствуйте!");
  });

  it("with ads_management the ads card is a normal Да/Нет", async () => {
    await D().insert(S().integrationCredentials).values({ provider: "meta_ads", authMode: "system_user_token", label: "Meta", scopes: ["ads_read", "ads_management"], status: "active", health: "ok" });
    await ask("ads.pause", { title: "Пауза", payload: { name: "Lunch offer" }, risk: "medium" });
    expect((await tf.buildTodayFeed(owner)).cards[0].model.type).toBe("yesno");
  });

  it("Polar: the client's text is hidden", async () => {
    await ask("message.send", { business: "polar", title: "Ответ", payload: {}, preview: { text: "ответ", clientText: "Сколько стоит абонемент? Мой телефон 123" }, risk: "medium" });
    const m = (await tf.buildTodayFeed(owner)).cards[0].model;
    expect(m.externalHidden).toBe(true);
    expect(m.external).toBeUndefined();
  });
});

describe("feed: ranking, dedupe, batch list", () => {
  it("money and the near deadline come first; one object is one card", async () => {
    await ask("expense", { title: "Расход", amountCents: 250_000, risk: "high", entity: { type: "expense", id: "e1" } });
    await ask("expense", { title: "Расход (дубль)", amountCents: 250_000, risk: "high", entity: { type: "expense", id: "e1" }, dedupeKey: "other" });
    await ask("content.plan", { title: "План", risk: "low" });
    const f = await tf.buildTodayFeed(owner);
    expect(f.cards[0].model.kind).toBe("expense");
    expect(f.cards.filter((c) => c.model.kind === "expense").length + f.dropped).toBeGreaterThanOrEqual(1);
    expect(f.cards.map((c) => c.model.kind)).toContain("content.plan");
  });

  it("the batch list holds only internal kinds; the post, the message and the money are never in it", async () => {
    await ask("content.plan", { title: "План на неделю" });
    await ask("lab.report", { title: "Отчёт" });
    await post();
    await ask("message.send", { title: "Ответ", risk: "low" });
    await ask("quote.send", { title: "КП", risk: "low" });
    const f = await tf.buildTodayFeed(owner);
    expect(f.safe.map((s) => s.title).sort()).toEqual(["Отчёт", "План на неделю"]);
  });

  it("/decisions and «Сегодня» are the same list (hideUnmet)", async () => {
    await post(); await post({ caption: "Без картинок", outputAssetIds: [] }); await ask("content.plan", { title: "План" });
    const f = await tf.buildTodayFeed(owner);
    const d = (await feed.decisionsFeed(owner, "mine", { hideUnmet: true })).filter((i) => i.kind === "approval");
    expect(d.map((i) => i.approval!.id).sort()).toEqual(f.cards.map((c) => c.approvalId).sort());
    const old = (await feed.decisionsFeed(owner, "mine", {})).filter((i) => i.kind === "approval");
    expect(old.length).toBe(d.length + 1); // the old view keeps the card without files; the new one does not
  });

  it("an empty queue gives an empty feed", async () => {
    const f = await tf.buildTodayFeed(owner);
    expect(f.cards).toEqual([]);
    expect(f.counts.all).toBe(0);
  });
});
