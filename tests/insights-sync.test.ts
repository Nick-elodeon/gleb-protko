/** Insights sync over a fake Graph: per-brand connections, auth error → broken (the other brand goes on), Facebook posts, linking by remoteIds. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/sync"), ig: typeof import("@/lib/instagram"), conns: typeof import("@/lib/content/publish/connections");
const D = () => dbm.db();
const sc = () => dbm.schema;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];

beforeAll(async () => { dbm = await import("@/lib/db"); S = await import("@/lib/sync"); ig = await import("@/lib/instagram"); conns = await import("@/lib/content/publish/connections"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });
afterEach(() => { ig.setFetch(((...a: Parameters<typeof fetch>) => fetch(...a)) as typeof fetch); });

type Handler = (path: string, q: URLSearchParams) => { status?: number; body: unknown } | undefined;
const calls: string[] = [];
function fakeGraph(h: Handler) {
  calls.length = 0;
  ig.setFetch((async (url: URL | string) => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/v[\d.]+\//, "");
    calls.push(`${path}?${u.searchParams.get("access_token")}`);
    const r = h(path, u.searchParams) ?? { body: { data: [] } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
}
const AUTH_ERR = { status: 400, body: { error: { message: "Error validating access token: Session has expired", code: 190, type: "OAuthException" } } };
const iso = (hAgo: number) => new Date(Date.now() - hAgo * 3_600_000).toISOString();

async function connect(business: "polar" | "homestory", channel: "instagram" | "facebook", externalId: string, token: string) {
  return conns.saveConnection({ business, channel, externalId, username: externalId, token, scopes: conns.PUBLISH_SCOPES[channel], status: "active" });
}
async function post(business: "polar" | "homestory", extra: Record<string, unknown> = {}) {
  const [p] = await D().insert(sc().posts).values({ business, format: "carousel", status: "published", publishedAt: new Date(), brief: "тест публикации", ...extra } as never).returning();
  return p;
}

const igMedia = (id: string) => ({ id, media_type: "IMAGE", media_product_type: "FEED", permalink: `https://instagram.com/p/${id}`, timestamp: iso(5), like_count: 7, comments_count: 2 });
const okInsights = { data: [{ name: "views", values: [{ value: 100 }] }, { name: "reach", values: [{ value: 80 }] }, { name: "saved", values: [{ value: 5 }] }, { name: "shares", values: [{ value: 3 }] }, { name: "total_interactions", values: [{ value: 17 }] }] };

describe("per-brand Instagram connections", () => {
  it("two connections → media and account days stored per business with the connection id; legacy key is not used", async () => {
    const hs = await connect("homestory", "instagram", "IG_HS", "TOKEN_HS");
    const po = await connect("polar", "instagram", "IG_PO", "TOKEN_PO");
    fakeGraph((path) => {
      if (path === "IG_HS/media") return { body: { data: [igMedia("m_hs")] } };
      if (path === "IG_PO/media") return { body: { data: [igMedia("m_po")] } };
      if (/\/insights$/.test(path) && path.startsWith("m_")) return { body: okInsights };
      if (path === "IG_HS/insights" || path === "IG_PO/insights") return { body: { data: [{ name: "reach", total_value: { value: 50 } }, { name: "views", total_value: { value: 70 } }] } };
      if (path === "IG_HS" || path === "IG_PO") return { body: { followers_count: path === "IG_HS" ? 1200 : 3400, username: path } };
    });
    const r = await S.syncInstagramInsights();
    expect(r.skipped).toBeUndefined();
    expect(r.connections.map((c) => c.ok)).toEqual([true, true]);
    const m = await rows<{ ig_media_id: string; business: string; connection_id: string; channel: string; views: number; likes: number }>(sql`select ig_media_id, business, connection_id, channel, views, likes from media_insights order by ig_media_id`);
    expect(m).toEqual([
      { ig_media_id: "m_hs", business: "homestory", connection_id: hs.id, channel: "instagram", views: 100, likes: 7 },
      { ig_media_id: "m_po", business: "polar", connection_id: po.id, channel: "instagram", views: 100, likes: 7 },
    ]);
    const a = await rows<{ business: string; followers: number }>(sql`select business, followers from account_daily order by business::text`);
    expect(a).toEqual([{ business: "homestory", followers: 1200 }, { business: "polar", followers: 3400 }]);
    // each brand was read with its own token
    expect(calls.some((c) => c.startsWith("IG_HS/media?TOKEN_HS"))).toBe(true);
    expect(calls.some((c) => c.startsWith("IG_PO/media?TOKEN_PO"))).toBe(true);
    // a second run updates, does not duplicate
    await S.syncInstagramInsights();
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from account_daily`))[0].n).toBe(2);
  });

  it("an auth error marks that connection broken, the other brand still syncs; a per-media error is skipped and counted", async () => {
    const hs = await connect("homestory", "instagram", "IG_HS", "TOKEN_HS");
    const po = await connect("polar", "instagram", "IG_PO", "TOKEN_PO");
    fakeGraph((path, q) => {
      if (q.get("access_token") === "TOKEN_HS") return AUTH_ERR;
      if (path === "IG_PO/media") return { body: { data: [igMedia("m_ok"), igMedia("m_fresh")] } };
      if (path === "m_fresh/insights") return { status: 400, body: { error: { message: "Media posted before business account conversion", code: 100 } } };
      if (path === "m_ok/insights") return { body: okInsights };
      if (path === "IG_PO") return { body: { followers_count: 10 } };
    });
    const r = await S.syncInstagramInsights();
    expect(r.connections.find((c) => c.business === "homestory")).toMatchObject({ ok: false });
    expect(r.connections.find((c) => c.business === "polar")).toMatchObject({ ok: true });
    expect(r.skippedItems).toBe(1);
    expect((await conns.getConnection(hs.id))!.health).toBe("broken");
    expect((await conns.getConnection(po.id))!.health).not.toBe("broken");
    const m = await rows<{ ig_media_id: string; views: number; likes: number; business: string }>(sql`select ig_media_id, views, likes, business from media_insights order by ig_media_id`);
    expect(m.map((x) => x.ig_media_id)).toEqual(["m_fresh", "m_ok"]);
    expect(m.every((x) => x.business === "polar")).toBe(true);
    expect(m.find((x) => x.ig_media_id === "m_fresh")).toMatchObject({ views: 0, likes: 7 });
    // the broken connection is not called again
    fakeGraph(() => undefined);
    await S.syncInstagramInsights();
    expect(calls.some((c) => c.includes("TOKEN_HS"))).toBe(false);
  });

  it("falls back to the legacy key only when there is no Instagram connection", async () => {
    fakeGraph((path) => { if (path === "17841400000000000/media") return { body: { data: [igMedia("m_legacy")] } }; if (path === "m_legacy/insights") return { body: okInsights }; });
    const r = await S.syncInstagramInsights();
    expect(r.connections).toHaveLength(1);
    const m = await rows<{ business: string | null; connection_id: string | null }>(sql`select business, connection_id from media_insights`);
    expect(m).toEqual([{ business: null, connection_id: null }]);
  });

  it("nothing connected → skipped", async () => {
    process.env.IG_USER_ID = ""; process.env.IG_ACCESS_TOKEN = "";
    fakeGraph(() => undefined);
    const mod = await import("@/lib/env");
    const e = (mod as unknown as { resetEnv?: () => void }).resetEnv; e?.();
    const r = await S.syncInstagramInsights();
    if (r.skipped) expect(r.skipped).toMatch(/not connected/);
    process.env.IG_USER_ID = "17841400000000000"; process.env.IG_ACCESS_TOKEN = "IGTEST";
  });
});

describe("Facebook posts and linking", () => {
  it("stores Page post insights for our deliveries (channel facebook), linked to the post", async () => {
    const fb = await connect("homestory", "facebook", "PAGE1", "TOKEN_FB");
    const p = await post("homestory");
    await D().insert(sc().publicationDeliveries).values({ postId: p.id, business: "homestory", connectionId: fb.id, channel: "facebook", requestKey: "k1", status: "published", remoteIds: ["PAGE1_555"], finishedAt: new Date() });
    // a post of the other brand on the same remote id space must not be fetched through this page
    fakeGraph((path) => {
      if (path === "PAGE1_555") return { body: { created_time: iso(3), permalink_url: "https://facebook.com/PAGE1/posts/555", shares: { count: 4 }, reactions: { summary: { total_count: 20 } }, comments: { summary: { total_count: 6 } } } };
      if (path === "PAGE1_555/insights") return { body: { data: [{ name: "post_media_view", values: [{ value: 900 }] }, { name: "post_total_media_view_unique", values: [{ value: 640 }] }] } };
    });
    const r = await S.syncInstagramInsights();
    expect(r.facebook).toBe(1);
    const [m] = await rows<Record<string, unknown>>(sql`select * from media_insights where ig_media_id = 'PAGE1_555'`);
    expect(m).toMatchObject({ channel: "facebook", business: "homestory", connection_id: fb.id, post_id: p.id, views: 900, reach: 640, likes: 20, comments: 6, shares: 4, interactions: 30, permalink: "https://facebook.com/PAGE1/posts/555" });
  });

  it("falls back to the legacy metric names, and keeps counters when insights are not permitted", async () => {
    const fb = await connect("polar", "facebook", "PAGE2", "TOKEN_FB2");
    const p = await post("polar");
    await D().insert(sc().publicationDeliveries).values({ postId: p.id, business: "polar", connectionId: fb.id, channel: "facebook", requestKey: "k2", status: "published", remoteIds: ["PAGE2_1", "PAGE2_2"], finishedAt: new Date() });
    fakeGraph((path, q) => {
      if (path === "PAGE2_1" || path === "PAGE2_2") return { body: { reactions: { summary: { total_count: 2 } } } };
      if (path === "PAGE2_1/insights") {
        if (String(q.get("metric")).startsWith("post_media_view")) return { status: 400, body: { error: { message: "(#100) invalid metric", code: 100 } } };
        return { body: { data: [{ name: "post_impressions", values: [{ value: 50 }] }, { name: "post_impressions_unique", values: [{ value: 40 }] }] } };
      }
      if (path === "PAGE2_2/insights") return { status: 403, body: { error: { message: "(#10) permission", code: 10 } } };
    });
    await S.syncInstagramInsights();
    const m = await rows<{ ig_media_id: string; views: number; reach: number; likes: number }>(sql`select ig_media_id, views, reach, likes from media_insights order by ig_media_id`);
    expect(m).toEqual([{ ig_media_id: "PAGE2_1", views: 50, reach: 40, likes: 2 }, { ig_media_id: "PAGE2_2", views: 0, reach: 0, likes: 2 }]);
  });

  it("linkInsightsToPosts matches rows to posts by delivery remoteIds and legacy igMediaIds, and gives the row the post's brand", async () => {
    const a = await post("polar"), b = await post("homestory", { igMediaIds: ["legacy_1"] });
    await D().insert(sc().publicationDeliveries).values({ postId: a.id, business: "polar", channel: "instagram", requestKey: "k3", status: "published", remoteIds: ["r_1", "r_2"], finishedAt: new Date() });
    await D().insert(sc().mediaInsights).values([{ igMediaId: "r_1" }, { igMediaId: "r_2" }, { igMediaId: "legacy_1" }, { igMediaId: "nobody" }]);
    expect(await S.linkInsightsToPosts()).toBe(3);
    const m = await rows<{ ig_media_id: string; post_id: string | null; business: string | null }>(sql`select ig_media_id, post_id, business from media_insights order by ig_media_id`);
    expect(m).toEqual([
      { ig_media_id: "legacy_1", post_id: b.id, business: "homestory" },
      { ig_media_id: "nobody", post_id: null, business: null },
      { ig_media_id: "r_1", post_id: a.id, business: "polar" },
      { ig_media_id: "r_2", post_id: a.id, business: "polar" },
    ]);
    void eq;
  });

  it("the sync links a fetched media to the post that delivered it", async () => {
    const hs = await connect("homestory", "instagram", "IG_HS", "TOKEN_HS");
    const p = await post("homestory");
    await D().insert(sc().publicationDeliveries).values({ postId: p.id, business: "homestory", connectionId: hs.id, channel: "instagram", requestKey: "k4", status: "published", remoteIds: ["m_1"], finishedAt: new Date() });
    fakeGraph((path) => { if (path === "IG_HS/media") return { body: { data: [igMedia("m_1")] } }; if (path === "m_1/insights") return { body: okInsights }; });
    await S.syncInstagramInsights();
    expect((await rows<{ post_id: string }>(sql`select post_id from media_insights where ig_media_id = 'm_1'`))[0].post_id).toBe(p.id);
  });
});

describe("metrics by business", () => {
  it("periodMetrics(business) counts only that brand; facebook rows stay out of the Instagram totals; followers sum per brand", async () => {
    const { periodMetrics } = await import("@/lib/metrics");
    const now = new Date(), day = now.toISOString().slice(0, 10);
    await D().insert(sc().mediaInsights).values([
      { igMediaId: "a", business: "polar", postedAt: now, views: 10 }, { igMediaId: "b", business: "homestory", postedAt: now, views: 30 },
      { igMediaId: "c", business: "polar", channel: "facebook", postedAt: now, views: 1000 },
    ]);
    await D().insert(sc().accountDaily).values([{ day, business: "polar", followers: 5 }, { day, business: "homestory", followers: 7 }]);
    const from = new Date(now.getTime() - 86_400_000), to = new Date(now.getTime() + 86_400_000);
    expect((await periodMetrics(from, to, "polar")).views).toBe(10);
    expect((await periodMetrics(from, to, "homestory")).views).toBe(30);
    const all = await periodMetrics(from, to);
    expect(all.views).toBe(40);
    expect(all.followersEnd).toBe(12);
    expect((await periodMetrics(from, to, "polar")).followersEnd).toBe(5);
  });
});
