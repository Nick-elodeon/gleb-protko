/**
 * «Конкуренты в поиске»: key queries × demand × our Search Console position × SERP snapshots × Auction Insights, one brand only, bids masked
 * without `ads.read`; Instagram competitors via business_discovery (fake Graph). No network except the fakes.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), R: typeof import("@/lib/search/rivals"), IG: typeof import("@/lib/search/instagram-rivals"), http: typeof import("@/lib/integrations/http");
const NOW = new Date("2026-12-02T08:00:00Z");

async function seed() {
  const { db, schema } = dbm;
  const [k1] = await db().insert(schema.kwKeywords).values({ business: "homestory", lang: "lv", text: "aizkari rīgā", normalized: "aizkari rīgā", cluster: "Aizkari", intent: "hot" }).returning();
  const [k2] = await db().insert(schema.kwKeywords).values({ business: "homestory", lang: "ru", text: "шторы рига", normalized: "шторы рига", cluster: "Шторы", intent: "warm" }).returning();
  await db().insert(schema.kwKeywords).values({ business: "homestory", lang: "lv", text: "konkurents", normalized: "konkurents", cluster: "x", intent: "competitor_brand" });
  const [kp] = await db().insert(schema.kwKeywords).values({ business: "polar", lang: "lv", text: "ledus vanna", normalized: "ledus vanna", cluster: "Ledus", intent: "hot" }).returning();
  const exp = new Date(NOW.getTime() + 20 * 86_400_000);
  await db().insert(schema.kwDemandCache).values([
    { keyword: "aizkari rīgā", lang: "lv", source: "google", status: "ok", avgMonthly: 600, competition: "HIGH", lowBidMicros: 500000, highBidMicros: 2000000, fetchedAt: NOW, expiresAt: exp },
    { keyword: "шторы рига", lang: "ru", source: "google", status: "ok", avgMonthly: 400, fetchedAt: NOW, expiresAt: exp },
  ]);
  const [site] = await db().insert(schema.gscSites).values({ business: "homestory", property: "sc-domain:homestory.lv" }).returning();
  await db().insert(schema.gscQueryDaily).values({ siteId: site.id, business: "homestory", date: "2026-11-30", rowKey: "a", query: "aizkari rīgā", page: "https://homestory.lv/", clicks: 5, impressions: 100, ctr: 0.05, position: 2.5 });
  await db().insert(schema.gscSiteDaily).values({ siteId: site.id, business: "homestory", date: "2026-11-30", clicks: 5, impressions: 100, ctr: 0.05, position: 2.5 });
  const [c] = await db().insert(schema.competitors).values({ business: "homestory", name: "Aizkaru Nams" }).returning();
  await db().insert(schema.competitorDomains).values({ competitorId: c.id, business: "homestory", domain: "aizkarunams.lv" });
  for (const [kw, biz] of [[k1, "homestory"], [k2, "homestory"], [kp, "polar"]] as const) {
    const [s] = await db().insert(schema.serpSnapshots).values({ business: biz, keywordId: kw.id, day: "2026-11-30", location: "Riga,Latvia", lang: kw.lang, provider: "fake" }).returning();
    await db().insert(schema.serpItems).values([
      { snapshotId: s.id, business: biz, block: "organic", position: 1, domain: "aizkarunams.lv", day: "2026-11-30" },
      { snapshotId: s.id, business: biz, block: "organic", position: 2, domain: "homestory.lv", isUs: true, day: "2026-11-30" },
      { snapshotId: s.id, business: biz, block: "organic", position: 4, domain: biz === "polar" ? "polar-rival.lv" : "shtory.lv", day: "2026-11-30" },
      { snapshotId: s.id, business: biz, block: "ad_top", position: 1, domain: "reklama.lv", day: "2026-11-30" },
    ]);
  }
  const [imp] = await db().insert(schema.auctionInsightsImports).values({ business: "homestory", periodFrom: "2026-11-01", periodTo: "2026-11-30", fileSha256: "x" }).returning();
  await db().insert(schema.auctionInsightsRows).values([{ importId: imp.id, business: "homestory", domain: "reklama.lv", impressionShare: 0.4, outrankingShare: 0.3 }, { importId: imp.id, business: "homestory", domain: "homestory.lv", isUs: true, impressionShare: 0.5 }]);
}

beforeAll(async () => { dbm = await import("@/lib/db"); R = await import("@/lib/search/rivals"); IG = await import("@/lib/search/instagram-rivals"); http = await import("@/lib/integrations/http"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); IG.resetInstagramRivalsCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("loadRivals", () => {
  it("joins demand, our position, the top and the auction for ONE brand; competitor brands excluded; bids masked without money", async () => {
    await seed();
    const r = await R.loadRivals("homestory", { money: false, today: "2026-12-02" });
    expect(r.queries.map((q) => q.keyword)).toEqual(["aizkari rīgā", "шторы рига"]);
    const q = r.queries[0];
    expect(q.demand).toMatchObject({ avgMonthly: 600, lowBidMicros: null, highBidMicros: null });
    expect(q.our?.position).toBeCloseTo(2.5);
    expect(q.organic.map((o) => [o.position, o.domain, o.us])).toEqual([[1, "aizkarunams.lv", false], [2, "homestory.lv", true], [4, "shtory.lv", false]]);
    expect(q.advertisers).toEqual(["reklama.lv"]);
    const d = Object.fromEntries(r.domains.map((x) => [x.domain, x]));
    expect(d["aizkarunams.lv"]).toMatchObject({ competitor: "Aizkaru Nams", organicTop10: 2, organicTop3: 2, demandShare: 1 });
    expect(d["reklama.lv"]).toMatchObject({ adsQueries: 2, auction: { impressionShare: expect.closeTo(0.4, 5) } });
    expect(d["homestory.lv"]).toBeUndefined();
    expect(d["polar-rival.lv"]).toBeUndefined();
    expect(r.visibility).toEqual({ top3: 0.6, top10: 0.6, known: 1000 });
    expect(r.sources).toMatchObject({ gsc: true, serpSnapshots: 2, auction: { periodTo: "2026-11-30" } });
    const money = await R.loadRivals("homestory", { money: true, today: "2026-12-02" });
    expect(money.queries[0].demand?.lowBidMicros).toBe(500000);
  });
  it("Polar sees only its own query and rival, never HomeStory's", async () => {
    await seed();
    const r = await R.loadRivals("polar", { money: true, today: "2026-12-02" });
    expect(r.queries.map((q) => q.keyword)).toEqual(["ledus vanna"]);
    expect(r.domains.map((d) => d.domain)).not.toContain("shtory.lv");
    expect(r.sources).toMatchObject({ gsc: false, auction: null });
  });
  it("empty brand: honest empty sources, no crash", async () => {
    const r = await R.loadRivals("homestory", { money: false, today: "2026-12-02" });
    expect(r).toMatchObject({ queries: [], domains: [], visibility: null, sources: { gsc: false, demandCached: 0, serpSnapshots: 0, auction: null } });
  });
});

describe("Instagram competitors (business_discovery)", () => {
  it("winners: only the last 30 days, at least 1.5× the account's median", () => {
    const now = NOW.getTime();
    const media = (likes: number, daysAgo: number, i: number) => ({ id: String(i), permalink: `https://www.instagram.com/p/${i}/`, caption: "x", media_type: "IMAGE", timestamp: new Date(now - daysAgo * 86_400_000).toISOString(), like_count: likes, comments_count: 0 });
    const body = { business_discovery: { media: { data: [media(10, 1, 1), media(10, 2, 2), media(40, 3, 3), media(100, 60, 4)] } } };
    expect(IG.winners(body, "rival", now).map((p) => p.permalink)).toEqual(["https://www.instagram.com/p/3/"]);
  });
  it("no connected Instagram of the brand → an honest reason, no Graph call", async () => {
    let n = 0;
    http.setMetaFetch((async () => { n++; return new Response("{}"); }) as unknown as typeof fetch);
    const r = await IG.instagramRivals("homestory", { now: NOW.getTime() });
    expect(r.connected).toBe(false); expect(r.reason).toMatch(/не подключён/); expect(n).toBe(0);
  });
  it("handles are normalised from links and @names", () => {
    expect(IG.normalizeHandle("https://www.instagram.com/Aizkaru.Nams/?hl=lv")).toBe("aizkaru.nams");
    expect(IG.normalizeHandle("@shtory_lv")).toBe("shtory_lv");
  });
});
