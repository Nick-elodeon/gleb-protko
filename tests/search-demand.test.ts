/**
 * Search demand (port of Social Assist KW1): Keyword Planner through the panel cabinet or the service account, 30-day cache, daily caps,
 * graceful «не подключено» / «не одобрено» states, adult filter, Bing as a separate optional number. All HTTP is fake.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, ACCESS_TOKEN, CUSTOMER, NOT_APPROVED, saJson, type GCall, type GServer } from "./fixtures/google/fake";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), D: typeof import("@/lib/search/demand"), api: typeof import("@/lib/ads/providers/google-api"), http: typeof import("@/lib/integrations/http"), envm: typeof import("@/lib/env"), sa: typeof import("@/lib/search/google-sa"), auth: typeof import("@/lib/integrations/google/auth");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
let calls: GCall[] = [];
const NOW = new Date("2026-12-02T08:00:00Z");
const months = (base: number) => ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"].map((m, i) => ({ year: "2026", month: m, monthlySearches: String(base + i) }));
const historical: GServer["planner"] = (_c, _m, body) => ({ results: ((body.keywords as string[]) ?? []).filter((t) => t !== "nekas").map((t) => ({ text: t, keywordMetrics: { avgMonthlySearches: "320", competition: "HIGH", competitionIndex: "80", lowTopOfPageBidMicros: "400000", highTopOfPageBidMicros: "1900000", monthlySearchVolumes: months(300) } })) });
const ideas: GServer["planner"] = (_c, m, body) => (m === "generateKeywordIdeas" ? { results: [{ text: "aizkari rīgā", keywordIdeaMetrics: { avgMonthlySearches: "590", competition: "MEDIUM" } }, { text: "aizkaru šūšana", keywordIdeaMetrics: { avgMonthlySearches: "90", competition: "LOW" } }, { text: "sex aizkari", keywordIdeaMetrics: { avgMonthlySearches: "10" } }] } : historical!(_c, m, body, {} as GCall));
const use = (s: GServer = {}) => { const f = fakeGoogle({ planner: historical, ...s, onCall: (c) => calls.push(c) }); http.setIntegrationFetch(f.fetch); return f; };
const ctx = () => ({ via: "panel" as const, ctx: { token: ACCESS_TOKEN, account: { externalId: CUSTOMER, currency: "EUR", timezone: "Europe/Riga" }, throttle: new api.GoogleOps({ sleep: async () => undefined }), google: {} } });
const plannerCalls = () => calls.filter((c) => /generateKeyword/.test(c.path));
const setEnv = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; envm.resetEnvCache(); };

beforeAll(async () => { dbm = await import("@/lib/db"); D = await import("@/lib/search/demand"); api = await import("@/lib/ads/providers/google-api"); http = await import("@/lib/integrations/http"); envm = await import("@/lib/env"); sa = await import("@/lib/search/google-sa"); auth = await import("@/lib/integrations/google/auth"); });
afterAll(async () => { for (const k of ["KEYWORD_GOOGLE_DAILY_OPS", "GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_ADS_CUSTOMER_ID", "BING_WEBMASTER_API_KEY"]) delete process.env[k]; envm.resetEnvCache(); await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); calls = []; D.resetVerified(); auth.clearTokenCache(); for (const k of ["KEYWORD_GOOGLE_DAILY_OPS", "GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_ADS_CUSTOMER_ID", "BING_WEBMASTER_API_KEY"]) delete process.env[k]; envm.resetEnvCache(); });
afterEach(() => { http.setIntegrationFetch(null); sa.setSaKeyReader(null); });

describe("refreshVolumes", () => {
  it("asks only what is missing, stores 30 days (no data: 7), the second call is served from the cache", async () => {
    use();
    const items = [{ keyword: "Aizkari  Rīgā", lang: "lv" as const }, { keyword: "nekas", lang: "lv" as const }, { keyword: "шторы рига", lang: "ru" as const }];
    const r = await D.refreshVolumes(items, { now: NOW, resolve: async () => ctx() });
    expect(r.stopped).toBeNull(); expect(r.access).toBe("panel"); expect(r.asked).toBe(2);
    const lv = plannerCalls().find((c) => (c.body as { language: string }).language.endsWith("/1028"))!;
    expect(lv.body).toMatchObject({ keywords: ["aizkari rīgā", "nekas"], geoTargetConstants: ["geoTargetConstants/2428"], includeAdultKeywords: false });
    const v = r.volumes.get(D.volumeKey("aizkari rīgā", "lv"))!;
    expect(v.google).toMatchObject({ avgMonthly: 320, competition: "HIGH", lowBidMicros: 400000 });
    expect(v.google!.series).toHaveLength(12);
    expect(r.volumes.get(D.volumeKey("nekas", "lv"))!.googleNoData).toBe(true);
    const ttl = await rows<{ keyword: string; days: number }>(sql`select keyword, round(extract(epoch from expires_at - fetched_at) / 86400)::int as days from kw_demand_cache order by keyword`);
    expect(Object.fromEntries(ttl.map((t) => [t.keyword, t.days]))).toEqual({ "aizkari rīgā": 30, nekas: 7, "шторы рига": 30 });
    calls = [];
    const again = await D.refreshVolumes(items, { now: new Date(NOW.getTime() + 86_400_000), resolve: async () => ctx() });
    expect(plannerCalls()).toHaveLength(0); expect(again.asked).toBe(0);
  });
  it("the language and geo constants are verified once before the first Planner call", async () => {
    use();
    await D.refreshVolumes([{ keyword: "aizkari", lang: "lv" }], { now: NOW, resolve: async () => ctx() });
    expect(calls.filter((c) => /language_constant/.test(c.query ?? ""))).toHaveLength(1);
  });
  it("the daily cap stops gracefully, nothing throws; the rest waits for tomorrow", async () => {
    setEnv("KEYWORD_GOOGLE_DAILY_OPS", "1");
    use();
    const r = await D.refreshVolumes([{ keyword: "aizkari", lang: "lv" }, { keyword: "шторы", lang: "ru" }], { now: NOW, resolve: async () => ctx() });
    expect(r.stopped).toBe("DAILY_CAP"); expect(r.asked).toBe(1);
    expect(await D.usageToday("google", NOW)).toBe(1);
  });
  it("no access at all → «none», no network call, cached numbers still returned", async () => {
    use();
    const r = await D.refreshVolumes([{ keyword: "aizkari", lang: "lv" }], { now: NOW, resolve: async () => null });
    expect(r).toMatchObject({ access: "none", stopped: null, asked: 0 });
    expect(calls).toHaveLength(0);
  });
  it("a Cloud project not approved for production → NOT_APPROVED with the owner's sentence", async () => {
    use({ planner: () => undefined, gaql: () => ({ body: NOT_APPROVED, status: 403 }) });
    const r = await D.refreshVolumes([{ keyword: "aizkari", lang: "lv" }], { now: NOW, resolve: async () => ctx() });
    expect(r.stopped).toBe("NOT_APPROVED"); expect(r.message).toMatch(/Explorer/);
  });
  it("adult phrases are never asked", async () => {
    use();
    await D.refreshVolumes([{ keyword: "escort riga", lang: "en" }, { keyword: "эскорт рига", lang: "ru" }], { now: NOW, resolve: async () => ctx() });
    expect(plannerCalls()).toHaveLength(0);
    expect(D.isAdultKeyword("Essex curtains")).toBe(false);
  });
});

describe("the service-account path (key file + Google Ads account id from env)", () => {
  it("not configured without the account id; with both, the SA token and login-customer-id go to the Planner", async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_FILE = "/run/secrets/gp/google-sa.json"; envm.resetEnvCache();
    sa.setSaKeyReader(async () => saJson());
    expect(await D.serviceAccountContext()).toBeNull();
    expect(await D.googleAccess()).toBe("none");
    setEnv("GOOGLE_ADS_CUSTOMER_ID", "123-456-7890"); process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID = "9998887776"; envm.resetEnvCache();
    use();
    expect(await D.googleAccess()).toBe("service_account");
    const r = await D.refreshVolumes([{ keyword: "aizkari", lang: "lv" }], { now: NOW });
    delete process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID;
    expect(r.access).toBe("service_account"); expect(r.stopped).toBeNull();
    const p = plannerCalls()[0];
    expect(p.customer).toBe("1234567890");
    expect(p.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(p.headers["login-customer-id"]).toBe("9998887776");
    expect(calls.some((c) => c.host === "oauth2.googleapis.com" && String(c.body).includes("assertion="))).toBe(true);
  });
});

describe("keywordIdeas and Bing", () => {
  it("ideas sorted by demand, adult removed, numbers cached", async () => {
    use({ planner: ideas });
    const r = await D.keywordIdeas(["aizkari"], "lv", { now: NOW, resolve: async () => ctx() });
    expect(r.ideas.map((i) => i.keyword)).toEqual(["aizkari rīgā", "aizkaru šūšana"]);
    expect((await rows(sql`select 1 from kw_demand_cache where source = 'google'`)).length).toBe(2);
    expect(D.demandLabel({ avgMonthly: 10, series: [], competition: null, competitionIndex: null, lowBidMicros: null, highBidMicros: null })).toBe("0–10");
  });
  it("Bing (optional): impressions stored as a separate number; the key never appears in an error", async () => {
    setEnv("BING_WEBMASTER_API_KEY", "BINGKEY-SECRET-123");
    const google = fakeGoogle({ planner: historical });
    const bingCalls: string[] = [];
    http.setIntegrationFetch((async (input: string, init?: RequestInit) => {
      const u = new URL(input);
      if (u.host === "ssl.bing.com") { bingCalls.push(u.pathname); return new Response(JSON.stringify({ d: [{ Query: "aizkari", Impressions: 40, BroadImpressions: 90 }, { Query: "aizkari", Impressions: 2 }] }), { status: 200 }); }
      return google.fetch(input, init);
    }) as unknown as typeof fetch);
    const r = await D.refreshVolumes([{ keyword: "aizkari", lang: "lv" }], { now: NOW, resolve: async () => ctx(), sleep: async () => undefined });
    expect(r.bing).toBe(true);
    expect(r.volumes.get(D.volumeKey("aizkari", "lv"))!.bing).toEqual({ impressions: 42 });
    expect(bingCalls).toEqual(["/webmaster/api.svc/json/GetKeywordStats"]);
    http.setIntegrationFetch((async () => new Response(JSON.stringify({ Message: "bad" }), { status: 400 })) as unknown as typeof fetch);
    const { bingKeywordStats, BingError } = await import("@/lib/search/bing");
    const e = await bingKeywordStats("x", { now: NOW, sleep: async () => undefined }).catch((x) => x);
    expect(e).toBeInstanceOf(BingError); expect(String(e.message)).not.toContain("BINGKEY");
  });
});
