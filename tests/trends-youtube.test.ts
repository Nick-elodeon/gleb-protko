/**
 * YouTube niche viral videos, competitors' posts, suggestions, trend settings (SA5). Mocked network only (fake fetcher / fake Graph),
 * private test DB. Brands are never mixed: a niche video found for one business is not shown for the other.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), Y: typeof import("@/lib/content/d/trends-youtube"), T: typeof import("@/lib/content/d/trends"), V: typeof import("@/lib/content/d/trend-views"), set: typeof import("@/lib/settings");
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, businesses: ("polar" | "homestory")[] = ["polar", "homestory"]): Sess =>
  ({ userId, role: "owner", name: "T", job: "owner" as never, businesses, flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
const NOW = new Date("2026-12-05T08:00:00Z");
let owner: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); Y = await import("@/lib/content/d/trends-youtube"); T = await import("@/lib/content/d/trends"); V = await import("@/lib/content/d/trend-views"); set = await import("@/lib/settings");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); set.clearSettingsCache(); Y.resetYoutubeBudget(); T.resetSuggestCache();
  delete process.env.YOUTUBE_API_KEY;
  const [o] = await dbm.db().insert(dbm.schema.users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = sess(o.id);
});

const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const video = (id: string, title: string, views = 5000) => ({ id, snippet: { title, channelTitle: "Kanāls", publishedAt: hoursAgo(20), thumbnails: {} }, statistics: { viewCount: String(views), likeCount: "300", commentCount: "20" }, contentDetails: { duration: "PT30S" } });
type Call = { url: string; opts: Record<string, unknown> };
/** A fake `safeFetch`: records every URL with its options and answers by endpoint. */
function fake(answers: { search?: unknown; videos?: unknown; popular?: unknown; fail?: number }) {
  const calls: Call[] = [];
  const fetcher = vi.fn(async (url: string, opts: Record<string, unknown>) => {
    calls.push({ url, opts });
    const u = new URL(url);
    if (answers.fail) return { ok: false, status: answers.fail, text: () => "" };
    const body = u.pathname.endsWith("/search") ? answers.search : u.searchParams.get("chart") ? answers.popular : answers.videos;
    return { ok: true, status: 200, text: () => JSON.stringify(body ?? { items: [] }) };
  });
  return { fetcher: fetcher as never, calls };
}

describe("YouTube niche", () => {
  it("cleans the queries and falls back to the niche words of the brand", async () => {
    expect(Y.cleanQueries(['  Aizkari | "blackout" ', "ab", "aizkari blackout", "x".repeat(50)])).toEqual(["aizkari blackout"]);
    expect(await Y.youtubeQueriesOf("homestory", ["Aizkari", "žalūzijas"])).toEqual(["aizkari", "žalūzijas"]);
    await Y.saveYoutubeQueries("homestory", ["curtain ideas", "blackout"]);
    expect(await Y.youtubeQueriesOf("homestory", ["Aizkari"])).toEqual(["curtain ideas", "blackout"]);
    expect(await Y.youtubeQueriesOf("polar", ["ledus"])).toEqual(["ledus"]);
  });
  it("one OR-search over the queries, then the details; timeouts on every call; shorts links", async () => {
    const f = fake({ search: { items: [{ id: { videoId: "abcdef12345" } }, { id: { videoId: "zzzzzz98765" } }] }, videos: { items: [video("abcdef12345", "5 ideas for blackout curtains"), video("zzzzzz98765", "Curtain hack")] } });
    const r = await Y.fetchYoutubeNiche({ key: "K", queries: ["blackout", "curtains"], geo: "LV", language: "lv", now: NOW.getTime(), fetcher: f.fetcher });
    expect(r.videos.map((v) => v.id)).toEqual(["y:abcdef12345", "y:zzzzzz98765"]);
    expect(r.videos[0]).toMatchObject({ source: "youtube:search", url: "https://www.youtube.com/shorts/abcdef12345", views: 5000 });
    expect(f.calls).toHaveLength(2);
    const search = new URL(f.calls[0].url);
    expect(search.searchParams.get("q")).toBe("blackout|curtains");
    expect(search.searchParams.get("regionCode")).toBe("LV");
    expect(search.searchParams.get("safeSearch")).toBe("strict");
    for (const c of f.calls) expect(c.opts.timeoutMs).toBeLessThanOrEqual(10_000);
  });
  it("nothing to ask, no hits, a refused key and the daily cap are reported honestly", async () => {
    const none = fake({});
    expect(await Y.fetchYoutubeNiche({ key: "K", queries: [], geo: "LV", language: "lv", now: NOW.getTime(), fetcher: none.fetcher })).toMatchObject({ videos: [], skipped: "no-queries" });
    expect(none.calls).toHaveLength(0);
    expect((await Y.fetchYoutubeNiche({ key: "K", queries: ["aizkari"], geo: "LV", language: "lv", now: NOW.getTime(), fetcher: none.fetcher })).videos).toEqual([]);
    expect(none.calls).toHaveLength(1);
    await expect(Y.fetchYoutubeNiche({ key: "K", queries: ["aizkari"], geo: "LV", language: "lv", now: NOW.getTime(), fetcher: fake({ fail: 403 }).fetcher })).rejects.toThrow("QUOTA");
    Y.resetYoutubeBudget();
    const f = fake({});
    let skipped = 0;
    for (let i = 0; i < 40; i++) if ((await Y.fetchYoutubeNiche({ key: "K", queries: ["aizkari"], geo: "LV", language: "lv", now: NOW.getTime(), fetcher: f.fetcher })).skipped === "quota") skipped++;
    expect(skipped).toBeGreaterThan(10);
    expect(f.calls.length).toBeLessThan(40);
  });
});

describe("refresh and the viral list", () => {
  async function brands() {
    const { getBrand } = await import("@/lib/posts");
    await getBrand("polar"); await getBrand("homestory"); // the brand rows are created on first read
    await dbm.db().update(dbm.schema.brand).set({ nicheKeywords: ["aizkari"], trendGeo: "LV" }).where((await import("drizzle-orm")).eq(dbm.schema.brand.id, 2));
  }
  it("without a key the source says why; with one, the niche videos are saved per business and never cross brands", async () => {
    await brands();
    const off = fake({});
    await T.refreshViral({ fetcher: off.fetcher, now: NOW, businesses: ["homestory"] });
    expect((await set.getSetting("content.trend_sources")).youtube).toMatchObject({ state: "off", reason: "no-key" });

    process.env.YOUTUBE_API_KEY = "K";
    const f = fake({ search: { items: [{ id: { videoId: "abcdef12345" } }] }, videos: { items: [video("abcdef12345", "Aizkari idejas guļamistabai")] }, popular: { items: [video("pop00000001", "Popular thing", 90000)] } });
    await T.refreshViral({ fetcher: f.fetcher, now: NOW, businesses: ["homestory"] });
    const rows = await dbm.db().select().from(dbm.schema.viralVideos);
    expect(rows.map((r) => r.externalId).sort()).toEqual(["y:abcdef12345", "y:pop00000001"]);
    expect(rows.find((r) => r.externalId === "y:abcdef12345")!.tags).toContain("~niche:homestory");
    expect((await set.getSetting("content.trend_sources")).youtube).toMatchObject({ state: "on", items: 2 });

    const hs = await V.viralView(owner, "homestory");
    const pol = await V.viralView(owner, "polar");
    expect(hs.videos.some((v) => v.title.startsWith("Aizkari"))).toBe(true);
    expect(hs.videos.find((v) => v.title.startsWith("Aizkari"))!.hashtags.some((t) => t.startsWith("~"))).toBe(false);
    expect(pol.videos.some((v) => v.title.startsWith("Aizkari"))).toBe(false);
    expect(pol.videos.some((v) => v.title.startsWith("Popular"))).toBe(true);
  });
  it("a failing API gives an error state, not a thrown refresh", async () => {
    await brands();
    process.env.YOUTUBE_API_KEY = "K";
    await T.refreshViral({ fetcher: fake({ fail: 500 }).fetcher, now: NOW, businesses: ["homestory"] });
    expect((await set.getSetting("content.trend_sources")).youtube).toMatchObject({ state: "error", reason: "error" });
    await T.refreshViral({ fetcher: fake({ fail: 403 }).fetcher, now: NOW, businesses: ["homestory"] });
    expect((await set.getSetting("content.trend_sources")).youtube).toMatchObject({ state: "off", reason: "quota" });
  });
});

describe("settings, suggestions, competitors", () => {
  it("trend settings: geo, niche words, competitor handles, YouTube queries, per business", async () => {
    await V.updateTrendSettings(owner, "polar", { geo: "EE", keywords: ["ice bath", " ", "sauna"], competitors: ["@Rival.One", "https://x", "bad handle"], youtubeQueries: ["cold plunge"] });
    const brand = await (await import("@/lib/posts")).getBrand("polar");
    expect(brand).toMatchObject({ trendGeo: "EE", nicheKeywords: ["ice bath", "sauna"], competitors: ["rival.one"] });
    expect(await Y.youtubeQueriesOf("polar", [])).toEqual(["cold plunge"]);
    expect(await Y.youtubeQueriesOf("homestory", [])).toEqual([]);
    await expect(V.updateTrendSettings(owner, "polar", { geo: "ZZ" })).rejects.toThrow();
    await expect(V.updateTrendSettings(sess(owner.userId, ["homestory"]), "polar", { geo: "LV" })).rejects.toThrow();
  });
  it("niche suggestions come from the brand's words through the injected fetcher, with the country's region", async () => {
    await V.updateTrendSettings(owner, "polar", { geo: "DE", keywords: ["sauna"] });
    const calls: string[] = [];
    const fetcher = (async (url: string) => { calls.push(url); return { ok: true, status: 200, text: () => JSON.stringify(["sauna", ["sauna berlin", "sauna preise"]]) }; }) as never;
    const r = await V.nicheSuggest(owner, "polar", undefined, fetcher);
    expect(r).toEqual({ geo: "DE", groups: [{ word: "sauna", items: ["sauna berlin", "sauna preise"] }] });
    expect(calls[0]).toContain("kl=de-de");
    expect((await V.nicheSuggest(owner, "homestory", [], fetcher)).groups).toEqual([]);
  });
  it("competitors' posts: not connected → an honest reason, nothing fetched; other brand refused", async () => {
    await V.updateTrendSettings(owner, "polar", { competitors: ["rival.one"] });
    const r = await V.competitorPosts(owner, "polar");
    expect(r).toMatchObject({ connected: false, posts: [], handles: ["rival.one"] });
    expect(r.reason).toBeTruthy();
    await expect(V.competitorPosts(sess(owner.userId, ["homestory"]), "polar")).rejects.toThrow();
  });
});
