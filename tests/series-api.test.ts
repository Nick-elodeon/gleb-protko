/**
 * Stage 2 «Повторять»: a series makes one post per day (each its own post), approves them through approvePost, the window job makes the next
 * ones, «Удалить» with three scopes never touches published posts; sticker stories get a Telegram reminder instead of the Instagram API.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { jar, enqueued, freshDb, mkUsers, mkPost, loginAs, FixtureAdapter, type Users } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", async () => {
  const s = await import("./e5-setup");
  return {
    Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post", notify: "notify", ingestAsset: "ingest-asset", seriesExtend: "series-extend" },
    enqueue: vi.fn(async (name: string, data: Record<string, unknown>, opts?: unknown) => { s.enqueued.push({ name, data, opts }); return "job"; }),
    boss: vi.fn(), stopBoss: vi.fn(),
  };
});
vi.mock("next/headers", async () => {
  const s = await import("./e5-setup");
  return {
    cookies: async () => ({ get: (n: string) => (s.jar.has(n) ? { name: n, value: s.jar.get(n)! } : undefined), set: (n: string, v: string) => { s.jar.set(n, v); }, delete: (n: string) => { s.jar.delete(n); } }),
    headers: async () => new Headers(),
  };
});
const tgSent: { kind: string; chat: string; text?: string; keyboard?: unknown }[] = [];
vi.mock("@/lib/telegram", async (orig) => {
  const real = await orig<typeof import("@/lib/telegram")>();
  return {
    ...real,
    sendText: vi.fn(async (chat: string, text: string, keyboard?: unknown) => { tgSent.push({ kind: "text", chat, text, keyboard }); return { message_id: 1 }; }),
    sendPhotoBuffer: vi.fn(async (chat: string) => { tgSent.push({ kind: "photo", chat }); return { message_id: 2 }; }),
    sendAlbum: vi.fn(async (chat: string) => { tgSent.push({ kind: "album", chat }); return []; }),
    sendVideoBuffer: vi.fn(async (chat: string) => { tgSent.push({ kind: "video", chat }); return { message_id: 3 }; }),
  };
});

let dbm: typeof import("@/lib/db");
let ad: typeof import("@/lib/content/publish/adapters");
let svc: typeof import("@/lib/content/series/service");
let rule: typeof import("@/lib/content/series/rule");
let U: Users;
let igFx: InstanceType<typeof FixtureAdapter>;
const D = () => dbm.db();
const S = () => dbm.schema;
const sess = async (userId: string) => {
  const auth = await import("@/lib/auth");
  const [u] = await D().select().from(S().users).where(eq(S().users.id, userId));
  return auth.sessionFromUser(u);
};
const seriesPosts = async (seriesId: string) => D().select().from(S().posts).where(eq(S().posts.seriesId, seriesId)).orderBy(S().posts.seriesDate);
const deliveries = (postId: string) => D().select().from(S().publicationDeliveries).where(eq(S().publicationDeliveries.postId, postId));
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Riga" }).format(new Date());
/** Every Monday and Wednesday from the coming week for four weeks, 08:00. */
const weekly = () => {
  const start = rule.addDaysYmd(today(), 2);
  return { mode: "rule" as const, rule: { freq: "weekly" as const, interval: 1, byWeekday: [1, 3], time: "08:00", startDate: start, untilDate: rule.addDaysYmd(start, 27) } };
};

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  ad = await import("@/lib/content/publish/adapters");
  svc = await import("@/lib/content/series/service");
  rule = await import("@/lib/content/series/rule");
});
afterAll(async () => { ad.setAdapterOverride("instagram", null); ad.setAdapterOverride("facebook", null); ad.setAdapterOverride("threads", null); await freshDb(); await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate posts, post_series, post_events, post_versions, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account, settings, content_ideas, brand restart identity cascade`);
  enqueued.length = 0; tgSent.length = 0; jar.clear();
  U = await mkUsers();
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
  igFx = new FixtureAdapter("instagram");
  ad.setAdapterOverride("instagram", igFx);
  ad.setAdapterOverride("facebook", new FixtureAdapter("facebook"));
  ad.setAdapterOverride("threads", new FixtureAdapter("threads"));
});

describe("create a series", () => {
  it("the source is the first post; one approved post per day; each has its own deliveries and publish job", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: true });
    const days = rule.expandSeries(weekly()).map((o) => o.date);
    expect(r.total).toBe(days.length);
    expect(r.created).toBe(days.length);
    expect(r.approved).toBe(days.length);
    const posts = await seriesPosts(r.seriesId);
    expect(posts.map((p) => p.seriesDate)).toEqual(days);
    expect(posts[0].id).toBe(src.id);
    expect(new Set(posts.map((p) => p.id)).size).toBe(days.length);
    for (const p of posts) {
      expect(p.status).toBe("scheduled");
      expect(rule.instantToWall(p.scheduledAt!).time).toBe("08:00");
      expect((await deliveries(p.id)).map((d) => d.status)).toEqual(["queued"]);
      expect(p.caption).toBe(src.caption);
    }
    expect(enqueued.filter((j) => j.name === "publish-post").length).toBe(days.length);
    const [row] = await D().select().from(S().postSeries).where(eq(S().postSeries.id, r.seriesId));
    expect(row.approvedBy).toBe(U.owner);
  });

  it("without approval the posts wait for it (ready + an approval card each)", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: false });
    const posts = await seriesPosts(r.seriesId);
    expect(posts.every((p) => p.status === "ready")).toBe(true);
    const cards = await D().select().from(S().approvals).where(and(eq(S().approvals.kind, "post.publish"), eq(S().approvals.status, "pending")));
    expect(cards.length).toBeGreaterThanOrEqual(posts.length - 1);
    // approving the series once approves every waiting post
    const a = await svc.approveSeries(await sess(U.owner), posts[2].id);
    expect(a.approved).toBe(posts.length);
    expect((await seriesPosts(r.seriesId)).every((p) => p.status === "scheduled")).toBe(true);
  });

  it("a staff member cannot approve a series; limits are checked", async () => {
    const src = await mkPost();
    await expect(svc.createSeries(await sess(U.staff), src.id, { spec: weekly(), approve: true })).rejects.toMatchObject({ status: 403 });
    const bad = weekly(); bad.rule.untilDate = rule.addDaysYmd(bad.rule.startDate, 200);
    await expect(svc.createSeries(await sess(U.owner), src.id, { spec: bad, approve: true })).rejects.toThrow(/6 месяцев/);
  });

  it("the window: only 60 days are made; the daily job makes the next ones (idempotent)", async () => {
    const src = await mkPost();
    const start = rule.addDaysYmd(today(), 1);
    const spec = { mode: "rule" as const, rule: { freq: "weekly" as const, interval: 1, byWeekday: [rule.isoWeekday(start)], time: "09:00", startDate: start, untilDate: rule.addDaysYmd(start, 120) } };
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec, approve: true });
    expect(r.later).toBeGreaterThan(0);
    const before = (await seriesPosts(r.seriesId)).length;
    expect(before).toBe(r.created);
    const later = new Date(Date.now() + 14 * 86_400_000);
    const m = await svc.extendAllSeries(later);
    expect(m.created).toBeGreaterThan(0);
    expect(m.approved).toBe(m.created);
    expect((await svc.extendAllSeries(later)).created).toBe(0);
    expect((await seriesPosts(r.seriesId)).length).toBe(before + m.created);
  });

  it("an occurrence edited later needs its own approval; new days are not approved when the source changed", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: true });
    const posts = await seriesPosts(r.seriesId);
    await loginAs(U.owner);
    const { PATCH } = await import("@/app/api/posts/[id]/route");
    const res = await PATCH(new Request("http://x/api", { method: "PATCH", body: JSON.stringify({ caption: "Другая подпись" }) }), { params: Promise.resolve({ id: posts[1].id }) });
    expect(res.status).toBe(200);
    const edited = (await seriesPosts(r.seriesId)).find((p) => p.id === posts[1].id)!;
    expect(edited.status).toBe("ready");
    expect((await deliveries(edited.id)).every((d) => d.status === "cancelled")).toBe(true);
    // the others keep their approval
    expect((await seriesPosts(r.seriesId)).filter((p) => p.status === "scheduled").length).toBe(posts.length - 1);
  });
});

describe("«Удалить»: only this / this and following / the whole series; published posts are never touched", () => {
  it("only this: one post soft-deleted, its deliveries cancelled, the day is never made again", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: true });
    const posts = await seriesPosts(r.seriesId);
    const info = await svc.seriesInfo(await sess(U.owner), posts[2].id);
    expect(info.counts).toEqual({ one: 1, following: posts.length - 2, all: posts.length });
    const out = await svc.deleteInSeries(await sess(U.owner), posts[2].id, "one");
    expect(out.removed).toBe(1);
    const after = await seriesPosts(r.seriesId);
    expect(after.find((p) => p.id === posts[2].id)!.deletedAt).not.toBeNull();
    expect((await deliveries(posts[2].id)).every((d) => d.status === "cancelled")).toBe(true);
    expect(after.filter((p) => !p.deletedAt).length).toBe(posts.length - 1);
    const [row] = await D().select().from(S().postSeries).where(eq(S().postSeries.id, r.seriesId));
    expect(row.exdates).toContain(posts[2].seriesDate);
    expect((await svc.materializeSeries(r.seriesId)).created).toBe(0);
    // the Library «Отменить» brings it back (as a draft that needs approval)
    const lib = await import("@/lib/content/d/library");
    expect((await lib.organize(await sess(U.owner), [posts[2].id], { op: "restore" })).changed).toBe(1);
  });

  it("this and following: earlier posts and a published one stay; the series ends the day before", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: true });
    const posts = await seriesPosts(r.seriesId);
    // the 5th post is already out
    await D().update(S().posts).set({ status: "published", publishedAt: new Date() }).where(eq(S().posts.id, posts[4].id));
    await D().update(S().publicationDeliveries).set({ status: "published" }).where(eq(S().publicationDeliveries.postId, posts[4].id));
    const out = await svc.deleteInSeries(await sess(U.owner), posts[2].id, "following");
    expect(out.removed).toBe(posts.length - 3);
    expect(out.kept).toBe(1);
    const after = await seriesPosts(r.seriesId);
    expect(after.slice(0, 2).every((p) => !p.deletedAt && p.status === "scheduled")).toBe(true);
    const pub = after.find((p) => p.id === posts[4].id)!;
    expect(pub.deletedAt).toBeNull();
    expect(pub.status).toBe("published");
    const [row] = await D().select().from(S().postSeries).where(eq(S().postSeries.id, r.seriesId));
    expect(row.untilDate).toBe(rule.addDaysYmd(posts[2].seriesDate!, -1));
  });

  it("the whole series: every not-published post goes, the series ends; a published one stays", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: true });
    const posts = await seriesPosts(r.seriesId);
    await D().update(S().posts).set({ status: "published", publishedAt: new Date() }).where(eq(S().posts.id, posts[0].id));
    const out = await svc.deleteInSeries(await sess(U.owner), posts[3].id, "all");
    expect(out.removed).toBe(posts.length - 1);
    const after = await seriesPosts(r.seriesId);
    expect(after.find((p) => p.id === posts[0].id)!.deletedAt).toBeNull();
    expect(after.filter((p) => p.deletedAt).length).toBe(posts.length - 1);
    const [row] = await D().select().from(S().postSeries).where(eq(S().postSeries.id, r.seriesId));
    expect(row.deletedAt).not.toBeNull();
    expect((await svc.extendAllSeries(new Date(Date.now() + 30 * 86_400_000))).created).toBe(0);
  });

  it("retime following: the same days at a new time, published ones untouched", async () => {
    const src = await mkPost();
    const r = await svc.createSeries(await sess(U.owner), src.id, { spec: weekly(), approve: true });
    const posts = await seriesPosts(r.seriesId);
    const out = await svc.retimeInSeries(await sess(U.owner), posts[1].id, "following", "18:30");
    expect(out.moved).toBe(posts.length - 1);
    const after = await seriesPosts(r.seriesId);
    expect(rule.instantToWall(after[0].scheduledAt!).time).toBe("08:00");
    expect(after.slice(1).every((p) => rule.instantToWall(p.scheduledAt!).time === "18:30" && p.status === "scheduled")).toBe(true);
    expect(after.slice(1).every((p) => p.seriesDate === rule.instantToWall(p.scheduledAt!).date)).toBe(true);
  });

  it("the API route: create, info, delete one", async () => {
    const src = await mkPost();
    await loginAs(U.owner);
    const route = await import("@/app/api/posts/[id]/series/route");
    const ctx = { params: Promise.resolve({ id: src.id }) };
    const res = await route.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify({ action: "create", spec: weekly(), approve: true }) }), ctx);
    expect(res.status).toBe(200);
    const body = await res.json() as { seriesId: string; created: number };
    expect(body.created).toBe(rule.expandSeries(weekly()).length);
    const info = await (await route.GET(new Request("http://x/api"), ctx)).json() as { counts: Record<string, number> };
    expect(info.counts.all).toBe(body.created);
    const del = await route.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify({ action: "delete", scope: "one" }) }), ctx);
    expect(del.status).toBe(200);
    expect((await D().select().from(S().posts).where(eq(S().posts.id, src.id)))[0].deletedAt).not.toBeNull();
  });
});

describe("stories with a sticker: a Telegram reminder instead of the Instagram API", () => {
  it("approving a sticker story queues a manual package; at its time the reminder goes once, Instagram is never called; «Выложил» publishes", async () => {
    const posts = await import("@/lib/posts");
    const sticker = await import("@/lib/content/series/sticker");
    const p = await mkPost({ format: "story", storySticker: { link: "https://polar.lv/akcija", note: "Опрос: холод или сауна?" } });
    const at = new Date(Date.now() + 30 * 60_000);
    await posts.approvePost(p.id, at, "owner", { userId: U.owner });
    const ds = await deliveries(p.id);
    expect(ds.map((d) => d.channel)).toEqual(["manual:instagram"]);
    // the job fires at the time
    await D().update(S().posts).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(S().posts.id, p.id));
    await D().update(S().publicationDeliveries).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(S().publicationDeliveries.postId, p.id));
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    const text = tgSent.find((m) => m.kind === "text")!;
    expect(text.text).toContain("https://polar.lv/akcija");
    expect(text.text).toContain("холод или сауна");
    expect(JSON.stringify(text.keyboard)).toContain(`mpub:${p.id}`);
    expect(await sticker.remindStickerStory(p.id)).toBe(false); // once
    expect((await sticker.waitingManual([p.id])).has(p.id)).toBe(true);
    expect(await sticker.markStickerPublished(p.id, { userId: U.owner, name: "owner" })).toBe(1);
    expect((await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0].status).toBe("published");
    expect((await sticker.waitingManual([p.id])).size).toBe(0);
  });

  it("every occurrence of a sticker series gets its own reminder", async () => {
    const posts = await import("@/lib/posts");
    const p = await mkPost({ format: "story" });
    const r = await svc.createSeries(await sess(U.owner), p.id, { spec: weekly(), approve: true, storySticker: { link: "https://polar.lv" } });
    const list = await seriesPosts(r.seriesId);
    expect(list.every((x) => x.storySticker?.link === "https://polar.lv")).toBe(true);
    for (const x of list.slice(0, 2)) {
      expect((await deliveries(x.id)).map((d) => d.channel)).toEqual(["manual:instagram"]);
      await D().update(S().posts).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(S().posts.id, x.id));
      await D().update(S().publicationDeliveries).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(S().publicationDeliveries.postId, x.id));
      await posts.publishPost(x.id);
    }
    expect(igFx.calls).toBe(0);
    const texts = tgSent.filter((m) => m.kind === "text");
    expect(texts.length).toBe(2);
    expect(texts.map((m) => JSON.stringify(m.keyboard))).toEqual([expect.stringContaining(`mpub:${list[0].id}`), expect.stringContaining(`mpub:${list[1].id}`)]);
  });
});
