/** M2-4 (M2 review): Keyword Planner — geo/language ids are checked first (a mismatch stops the run, nothing is stored or asked), pacing, chunks, ranges, ops. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, ACCESS_TOKEN, CUSTOMER, type GCall, type GServer } from "./fixtures/google/fake";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), P: typeof import("@/lib/kw/planner"), api: typeof import("@/lib/ads/providers/google-api"), http: typeof import("@/lib/integrations/http"), store: typeof import("@/lib/kw/store");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
let calls: GCall[] = [];
const NOW = new Date("2026-12-05T05:20:00Z");

function ctx(o: { limit?: number } = {}) {
  const ops = new api.GoogleOps({ limit: o.limit ?? 2880, sleep: async () => undefined });
  return { ctx: { token: ACCESS_TOKEN, account: { externalId: CUSTOMER, currency: "EUR", timezone: "Europe/Riga" }, throttle: ops, google: {} }, ops };
}
const use = (s: GServer = {}) => { const f = fakeGoogle({ ...s, onCall: (c) => calls.push(c) }); http.setIntegrationFetch(f.fetch); return f; };
const plannerCalls = () => calls.filter((c) => /generateKeyword/.test(c.path));
const monthlyVolumes = (base: number) => Array.from({ length: 14 }, (_, i) => ({ year: i < 2 ? "2024" : "2025", month: ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"][i % 12], monthlySearches: String(base + i) }));
const historical: GServer["planner"] = (_c, _m, body) => ({ results: ((body.keywords as string[]) ?? []).map((t) => ({ text: t.toUpperCase(), keywordMetrics: { avgMonthlySearches: "20", competition: "LOW", competitionIndex: "12", lowTopOfPageBidMicros: "310000", highTopOfPageBidMicros: "1250000", monthlySearchVolumes: monthlyVolumes(5) } })) });

beforeAll(async () => { dbm = await import("@/lib/db"); P = await import("@/lib/kw/planner"); api = await import("@/lib/ads/providers/google-api"); http = await import("@/lib/integrations/http"); store = await import("@/lib/kw/store"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); calls = []; });
afterEach(() => { http.setIntegrationFetch(null); });

describe("constants are verified before any Planner call", () => {
  it("the right ids pass (2 GAQL operations)", async () => {
    use();
    const c = ctx();
    expect(await P.verifyConstants(c.ctx)).toEqual({ ok: true });
    expect(c.ops.ops).toBe(2);
    expect(calls.map((x) => x.query ?? "").join("\n")).toMatch(/geo_target_constant\.id = 2428[\s\S]*language_constant\.id IN \(1020, 1031, 1000\)/);
  });
  it("a geo id that is not Latvia stops the monthly run: no Planner request, no row written, a plain reason", async () => {
    await store.loadStarterCore(null, "polar");
    use({ planner: historical, gaql: (_c, q) => (/FROM geo_target_constant/.test(q) ? [{ geoTargetConstant: { id: "2428", name: "Lithuania", countryCode: "LT" } }] : undefined) });
    const r = await P.runPlannerMonthly({ now: NOW, ctx: ctx(), sleep: async () => undefined });
    expect(r.ok).toBe(false); expect(r.error).toMatch(/2428.*не соответствует Латвии/); expect(r.requests).toBe(0);
    expect(plannerCalls()).toHaveLength(0);
    expect((await rows(sql`select 1 from kw_metrics_monthly`)).length).toBe(0);
  });
  it("a language id with another code stops the run the same way (also for «Идеи»)", async () => {
    await store.loadStarterCore(null, "polar");
    const langs = (_c: string, q: string) => (/FROM language_constant/.test(q) ? [{ languageConstant: { id: "1020", code: "lt" } }, { languageConstant: { id: "1031", code: "ru" } }, { languageConstant: { id: "1000", code: "en" } }] : undefined);
    use({ planner: historical, gaql: langs });
    const r = await P.runPlannerMonthly({ now: NOW, ctx: ctx(), sleep: async () => undefined });
    expect(r.ok).toBe(false); expect(r.error).toMatch(/1020 \(lv\).*«lv»/);
    const i = await P.fetchIdeas("polar", { lang: "lv", seeds: ["ledus vanna"] }, { ctx: ctx(), sleep: async () => undefined });
    expect(i.ok).toBe(false); expect(i.ideas).toEqual([]);
    expect(plannerCalls()).toHaveLength(0);
  });
  it("a missing answer (empty constant tables) is a mismatch too, never «assume it is fine»", async () => {
    use({ planner: historical, gaql: (_c, q) => (/FROM (geo_target|language)_constant/.test(q) ? [] : undefined) });
    expect((await P.verifyConstants(ctx().ctx)).ok).toBe(false);
  });
});

describe("monthly run", () => {
  it("one request per business × language × 500 keywords, geo and language of THAT group, paced one per second", async () => {
    await store.loadStarterCore(null);
    // 501 Latvian ideas of Polar → 2 chunks for (polar, lv)
    const extra = Array.from({ length: 501 }, (_, i) => ({ lang: "lv" as const, text: `pirts ideja ${i}` }));
    await store.addKeywords("polar", extra, "manual");
    use({ planner: historical });
    const sleeps: number[] = [];
    const r = await P.runPlannerMonthly({ now: NOW, ctx: ctx(), sleep: async (ms) => { sleeps.push(ms); }, clock: () => 10 ** 13 });
    expect(r.ok).toBe(true);
    const groups = await rows<{ b: string; l: string; n: number }>(sql`select business b, lang l, count(*)::int n from kw_keywords where status not in ('rejected','negative') group by 1, 2`);
    const expected = groups.reduce((a, g) => a + Math.ceil(g.n / P.CHUNK), 0);
    expect(r.requests).toBe(expected); expect(plannerCalls()).toHaveLength(expected);
    for (const c of plannerCalls()) {
      const b = c.body as { keywords: string[]; geoTargetConstants: string[]; language: string; includeAdultKeywords: boolean };
      expect(b.keywords.length).toBeLessThanOrEqual(P.CHUNK);
      expect(b.geoTargetConstants).toEqual(["geoTargetConstants/2428"]);
      expect(Object.values(P.PLANNER_LANG).map((l) => `languageConstants/${l.id}`)).toContain(b.language);
      expect(b.includeAdultKeywords).toBe(false);
      expect(c.path).toMatch(new RegExp(`customers/${CUSTOMER}:generateKeywordHistoricalMetrics$`));
    }
    // a constant clock: from the second request on, every request waits the full pace
    expect(sleeps.length).toBeGreaterThanOrEqual(expected - 1);
    expect(sleeps.every((ms) => ms > 0 && ms <= P.PACE_MS)).toBe(true);
    expect(r.keywords).toBe((await rows<{ n: number }>(sql`select count(*)::int n from kw_metrics_monthly`))[0].n);
  });
  it("numbers are the last 12 months as a range (never a single «exact» volume), bids in micros, month = first of the run month", async () => {
    await store.addKeywords("polar", [{ lang: "lv", text: "ledus vanna Rīga" }], "manual");
    use({ planner: historical });
    await P.runPlannerMonthly({ now: NOW, ctx: ctx(), sleep: async () => undefined });
    const [m] = await rows<{ month: string; range_low: number; range_high: number; monthly: { month: string }[]; bid_low_micros: string; geo: string; lang: string }>(sql`select month::text, range_low, range_high, monthly, bid_low_micros, geo, lang from kw_metrics_monthly`);
    expect(m.month).toBe("2026-12-01"); expect(m.geo).toBe("2428"); expect(m.lang).toBe("lv");
    expect(m.monthly).toHaveLength(12); expect(m.range_low).toBe(7); expect(m.range_high).toBe(18); expect(Number(m.bid_low_micros)).toBe(310000);
  });
  it("a second run of the same month updates in place (no duplicates)", async () => {
    await store.addKeywords("polar", [{ lang: "ru", text: "купель Рига" }], "manual");
    use({ planner: historical });
    await P.runPlannerMonthly({ now: NOW, ctx: ctx(), sleep: async () => undefined });
    await P.runPlannerMonthly({ now: NOW, ctx: ctx(), sleep: async () => undefined });
    expect((await rows<{ n: number }>(sql`select count(*)::int n from kw_metrics_monthly`))[0].n).toBe(1);
  });
  it("the daily operation limit stops the run (no loop, no partial «ok»)", async () => {
    await store.addKeywords("polar", [{ lang: "ru", text: "купель Рига" }], "manual");
    use({ planner: historical });
    const r = await P.runPlannerMonthly({ now: NOW, ctx: ctx({ limit: 2 }), sleep: async () => undefined });
    expect(r).toMatchObject({ ok: false, skipped: "ops_limit", requests: 0 });
    expect(plannerCalls()).toHaveLength(0);
  });
  it("without a bound Google account the run is a clear skip, not an error", async () => {
    const r = await P.runPlannerMonthly({ now: NOW, sleep: async () => undefined });
    expect(r).toMatchObject({ ok: true, keywords: 0, requests: 0 });
    expect(r.skipped).toMatch(/до подключения Google Ads/);
  });
});

describe("ideas", () => {
  it("seeds and URL go to Google as data, known phrases are flagged, nothing is stored", async () => {
    await store.addKeywords("polar", [{ lang: "lv", text: "pirts Rīga" }], "manual");
    use({ planner: () => ({ results: [{ text: "pirts rīga", keywordIdeaMetrics: { avgMonthlySearches: "50" } }, { text: "sauna club riga", keywordIdeaMetrics: { avgMonthlySearches: "10" } }] }) });
    const r = await P.fetchIdeas("polar", { lang: "lv", seeds: ["pirts"], url: "https://polar.example/lv" }, { ctx: ctx(), sleep: async () => undefined });
    expect(r.ok).toBe(true);
    expect(r.ideas.map((i) => [i.normalized, i.known])).toEqual([["pirts rīga", true], ["sauna club riga", false]]);
    const body = plannerCalls()[0].body as { keywordAndUrlSeed: { url: string; keywords: string[] } };
    expect(body.keywordAndUrlSeed).toEqual({ url: "https://polar.example/lv", keywords: ["pirts"] });
    expect((await rows(sql`select 1 from kw_metrics_monthly`)).length).toBe(0);
  });
  it("a reader without money access gets no bids (SMM)", () => {
    const idea = { ...P.mapMetrics({ text: "x", keywordIdeaMetrics: { lowTopOfPageBidMicros: "100000", highTopOfPageBidMicros: "900000" } }), lang: "lv" as const, normalized: "x", known: false };
    expect(P.ideasForReader([idea], true)[0].bidHighMicros).toBe(900000);
    const smm = P.ideasForReader([idea], false)[0];
    expect(smm.bidLowMicros).toBeNull(); expect(smm.bidHighMicros).toBeNull();
    expect(JSON.stringify(smm)).not.toMatch(/900000|100000/);
  });
});
