/**
 * M2 review (Google): no write ever reaches Google (whole run over the fake), quota without loops, money (manual spend replaced, not
 * added), A7 per business, binding conflicts (Google rebind moves terms / QS / negatives / recommendations, never a Meta campaign
 * with the same id, never a closed month).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, saJson, CUSTOMER, CAMP_SEARCH, CAMP_PMAX, GROUP, PRIVATE_KEY, ACCESS_TOKEN, type GCall, type GServer } from "./fixtures/google/fake";
import { mkUsers, OWNER_ID } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncGoogle: "ads-sync-google", kwPlannerMonthly: "kw" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/sync/google"), http: typeof import("@/lib/integrations/http"), C: typeof import("@/lib/integrations/google/connect"), auth: typeof import("@/lib/integrations/google/auth");
let B: typeof import("@/lib/ads/binding"), api: typeof import("@/lib/ads/providers/google-api"), E: typeof import("@/lib/integrations/google/errors");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
const NOW = new Date("2026-11-18T09:00:00Z");
const ACTOR = { kind: "user", id: OWNER_ID } as const;
let calls: GCall[] = [];

async function connect(s: GServer = {}) {
  await mkUsers();
  const f = fakeGoogle({ ...s, onCall: (c) => calls.push(c) });
  http.setIntegrationFetch(f.fetch);
  await C.connectGoogleAds({ secretText: saJson(), actor: ACTOR, now: NOW });
  await dbm.db().execute(sql`update ad_accounts set sync_enabled = true where platform = 'google'`);
}
const syncAll = async () => { for (const j of S.GOOGLE_SYNC_JOBS) await S.runGoogleSync(j, CUSTOMER, { now: NOW, sleep: async () => undefined, force: true, noAi: true }); };

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/sync/google"); http = await import("@/lib/integrations/http"); C = await import("@/lib/integrations/google/connect");
  auth = await import("@/lib/integrations/google/auth"); B = await import("@/lib/ads/binding"); api = await import("@/lib/ads/providers/google-api"); E = await import("@/lib/integrations/google/errors");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); auth.clearTokenCache(); calls = []; });
afterEach(() => { http.setIntegrationFetch(null); });

describe("read only at run time", () => {
  it("connect + every sync job + Keyword Planner: only searchStream / listAccessibleCustomers / generateKeyword* and the token endpoint", async () => {
    await connect({ planner: () => ({ results: [] }) });
    await syncAll();
    const { addKeywords } = await import("@/lib/kw/store");
    await addKeywords("polar", [{ lang: "lv", text: "ledus vanna" }], "manual");
    const P = await import("@/lib/kw/planner");
    expect((await P.runPlannerMonthly({ now: NOW, sleep: async () => undefined })).ok).toBe(true);
    expect(calls.length).toBeGreaterThan(20);
    for (const c of calls) {
      expect(["oauth2.googleapis.com", "googleads.googleapis.com"]).toContain(c.host);
      if (c.host === "oauth2.googleapis.com") { expect(c.path).toBe("/token"); continue; }
      expect(c.path, c.path).toMatch(/^\/v\d+\/customers(:listAccessibleCustomers|\/\d{10}\/googleAds:searchStream|\/\d{10}:generateKeyword(HistoricalMetrics|Ideas))$/);
      expect(c.path).not.toMatch(/mutate|:apply|:dismiss|:upload/i);
      if (/searchStream/.test(c.path)) { expect(Object.keys(c.body as object)).toEqual(["query"]); expect(String((c.body as { query: string }).query)).toMatch(/^SELECT /); }
      // the access token travels only in the header, never in a URL or a body
      expect(c.url).not.toContain(ACCESS_TOKEN); expect(JSON.stringify(c.body ?? "")).not.toContain(ACCESS_TOKEN);
      expect(c.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
      expect(c.headers["developer-token"]).toBeUndefined();
    }
  });
  it("recommendations are read and judged, never applied: the verdict rows exist and no write path was called", async () => {
    await connect();
    await S.runGoogleSync("recommendations", CUSTOMER, { now: NOW, sleep: async () => undefined, force: true });
    const recs = await rows<{ type: string; our_verdict: string }>(sql`select type, our_verdict from google_recommendations order by type`);
    expect(recs).toEqual([{ type: "SITELINK_ASSET", our_verdict: "safe" }, { type: "TARGET_CPA_OPT_IN", our_verdict: "ignore" }]);
    expect(calls.some((c) => /recommendations\/r\d:|applyRecommendation|dismissRecommendation/.test(c.path))).toBe(false);
  });
  it("GAQL is built from constants and dates only: nothing from a request body reaches a query", async () => {
    await connect();
    await syncAll();
    for (const c of calls.filter((x) => x.query)) {
      // every literal in a query is a date, a known enum or a number
      for (const lit of c.query!.match(/'[^']*'/g) ?? []) expect(lit, c.query!).toMatch(/^'(\d{4}-\d{2}-\d{2}|REMOVED|KEYWORD|NEGATIVE_KEYWORDS|ENABLED|PERFORMANCE_MAX)'$/);
    }
  });
});

describe("quota and retries", () => {
  const fail = (body: unknown, status: number) => async () => { throw Object.assign(new http.IntegrationHttpError(`HTTP ${status}`, status, status === 429 || status >= 500), { body }); };
  const quota = (code: string) => ({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ errors: [{ errorCode: { quotaError: code } }] }] } });
  it("the DAILY quota stops at once: one operation, no retry, no sleep", async () => {
    const sleeps: number[] = [];
    const ops = new api.GoogleOps({ limit: 100, sleep: async (ms) => { sleeps.push(ms); } });
    await expect(ops.run(fail(quota("RESOURCE_EXHAUSTED"), 429))).rejects.toBeInstanceOf(E.GoogleQuotaStop);
    expect(ops.ops).toBe(1); expect(sleeps).toEqual([]);
  });
  it("a short burst limit is retried a bounded number of times with backoff, then stops (no endless loop)", async () => {
    const sleeps: number[] = [];
    const ops = new api.GoogleOps({ limit: 100, sleep: async (ms) => { sleeps.push(ms); }, backoffBaseMs: 10, maxRetries: 3 });
    await expect(ops.run(fail(quota("RESOURCE_TEMPORARILY_EXHAUSTED"), 429))).rejects.toBeInstanceOf(E.GoogleQuotaStop);
    expect(ops.ops).toBe(4); expect(sleeps).toEqual([10, 20, 40]);
  });
  it("a 400 query error is not retried; the hard limit is checked before the call", async () => {
    const ops = new api.GoogleOps({ limit: 1, sleep: async () => undefined });
    await expect(ops.run(fail({ error: { code: 400, status: "INVALID_ARGUMENT", details: [{ errors: [{ errorCode: { queryError: "BAD_FIELD" } }] }] } }, 400))).rejects.toBeInstanceOf(E.GoogleAdsError);
    expect(ops.ops).toBe(1);
    let called = false;
    await expect(ops.run(async () => { called = true; return { data: 1, headers: new Headers() }; })).rejects.toBeInstanceOf(E.GoogleQuotaStop);
    expect(called).toBe(false);
  });
  it("a sync that hits the daily quota records the stop, counts the operation and does not re-queue itself", async () => {
    await connect({ gaql: (_c, q) => (/FROM campaign WHERE campaign\.status/.test(q) ? { body: quota("RESOURCE_EXHAUSTED"), status: 429 } : undefined) });
    const { enqueue } = await import("@/lib/queue");
    (enqueue as ReturnType<typeof vi.fn>).mockClear();
    calls = [];
    const r = await S.runGoogleSync("structure", CUSTOMER, { now: NOW, sleep: async () => undefined });
    expect(r[0]).toMatchObject({ ok: false, skipped: "ops_limit" });
    expect(calls.filter((c) => c.host === "googleads.googleapis.com")).toHaveLength(1);
    expect(enqueue).not.toHaveBeenCalled();
    const [u] = await rows<{ ops: number; errors: number }>(sql`select ops, errors from ads_api_usage where platform = 'google'`);
    expect(u).toMatchObject({ ops: 1, errors: 1 });
  });
  it("a refused key marks the connection broken; errors stored nowhere contain the key or the token", async () => {
    await connect();
    auth.clearTokenCache();
    http.setIntegrationFetch(fakeGoogle({ token: () => ({ body: { error: "invalid_grant", error_description: `bad ${PRIVATE_KEY.slice(40, 90)}` }, status: 400 }) }).fetch);
    const r = await S.runGoogleSync("today", CUSTOMER, { now: NOW, force: true });
    expect(r[0].ok).toBe(false);
    const [c] = await rows<{ status: string }>(sql`select status from integration_credentials where provider = 'google_ads'`);
    expect(c.status).toBe("broken");
    const dump = JSON.stringify(await rows(sql`select last_error, sync_state from ad_accounts`));
    expect(dump).not.toContain(PRIVATE_KEY.slice(40, 90)); expect(dump).not.toContain("PRIVATE KEY");
    // and the next run does not hammer Google with the broken key
    calls = [];
    const r2 = await S.runGoogleSync("today", CUSTOMER, { now: NOW, force: true });
    expect(r2[0].skipped).toBe("credential_not_active");
  });
});

describe("money", () => {
  it("micros → cents with one rounding per row; budgets in cents; no float cents anywhere", async () => {
    const U = await import("@/lib/ads/google-units");
    expect(U.microsToCents("1234567")).toBe(123); expect(U.microsToCents("1235000")).toBe(124); expect(U.microsToCents(undefined)).toBe(0);
    expect(U.normalizeBudgetMicros(1234, "EUR")).toBe(12_340_000); expect(U.normalizeBudgetMicros(150, "JPY")).toBe(2_000_000);
    await connect();
    await syncAll();
    const bad = await rows(sql`select 1 from ads_stats_daily where platform = 'google' and spend_cents <> round(spend_cents)`);
    expect(bad).toHaveLength(0);
    // the totals take only campaign rows of Google (lower levels are detail): 5 € + 3 € a day
    const [v] = await rows<{ s: number; d: number }>(sql`select sum(spend_cents)::int s, count(distinct date)::int d from ads_daily_v where platform = 'google' and in_totals`);
    expect(v.s).toBe(v.d * 800);
  });
  it("manual Google spend: days that the API covers (also days without spend after the first API day) are not counted twice", async () => {
    const MS = await import("@/lib/marketing/manual-spend");
    await connect();
    await S.runGoogleSync("structure", CUSTOMER, { now: NOW, sleep: async () => undefined });
    await S.runGoogleSync("backfill", CUSTOMER, { now: NOW, sleep: async () => undefined, force: true, days: 5 }); // 2026-11-14 … 18
    // 7 € a day by hand for 2026-11-08 … 14 (49 €); the API starts on the 14th
    await dbm.db().insert(dbm.schema.marketingManualSpend).values({ business: "polar", platform: "google", periodFrom: "2026-11-08", periodTo: "2026-11-14", spendCents: 4900 } as never);
    const r = await MS.manualSpendInRange("polar", "google", "2026-11-01", "2026-11-30");
    expect(r.spendCents).toBe(4200); // 6 uncovered days × 7 €
    expect(r.lastTo).toBe("2026-11-13");
    // a day inside the API period without any row (campaign paused) is still covered: it was 0 €, not «unknown»
    await dbm.db().execute(sql`delete from ads_stats_daily where platform = 'google' and date = '2026-11-14'`);
    await dbm.db().execute(sql`update ads_stats_daily set date = '2026-11-12' where platform = 'google' and date = '2026-11-15' and level = 'campaign'`);
    const r2 = await MS.manualSpendInRange("polar", "google", "2026-11-01", "2026-11-30");
    expect(r2.spendCents).toBe(2800); // 08…11: 4 days
    // per business: HomeStory's PMax has API days from the 14th; its entry before that stays whole, one inside is replaced
    await dbm.db().insert(dbm.schema.marketingManualSpend).values([{ business: "homestory", platform: "google", periodFrom: "2026-11-01", periodTo: "2026-11-02", spendCents: 1000 }, { business: "homestory", platform: "google", periodFrom: "2026-11-16", periodTo: "2026-11-17", spendCents: 500 }] as never);
    expect((await MS.manualSpendInRange("homestory", "google", "2026-11-01", "2026-11-30")).spendCents).toBe(1000);
  });
});

describe("scope", () => {
  it("A7 (Auto-Apply) of a HomeStory-only account is not a Polar card", async () => {
    await connect();
    await dbm.db().execute(sql`insert into ad_accounts (platform, external_id, name, currency, timezone, sync_enabled, default_business, meta) values ('google', '9999999999', 'HS', 'EUR', 'Europe/Riga', true, 'homestory', '{"autoApply":{"on":true,"types":["KEYWORD"]}}'::jsonb)`);
    await dbm.db().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, name) values ('google', '9999999999', 'campaign', '900', '900', 'homestory', 'hs_search')`);
    await dbm.db().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, name) values ('google', ${CUSTOMER}, 'campaign', ${CAMP_SEARCH}, ${CAMP_SEARCH}, 'polar', 'prc_search')`);
    const IG = await import("@/lib/marketing/cards/input-google");
    expect((await IG.loadGoogleRuleInput("polar", "2026-11-18"))!.autoApply).toBeNull();
    expect((await IG.loadGoogleRuleInput("homestory", "2026-11-18"))!.autoApply).toEqual({ on: true, types: ["KEYWORD"] });
  });
});

describe("binding conflicts", () => {
  it("prefix beats the account default; a PMax campaign of HomeStory in the same cabinet stays HomeStory", async () => {
    await connect();
    await syncAll();
    await B.applyBinding({ type: "account_default", accountId: CUSTOMER, business: "polar" }, { actor: ACTOR, from: "2026-10-01" });
    const c = await rows<{ id: string; b: string; src: string }>(sql`select external_id id, business b, binding_source src from ads_objects where platform = 'google' and level = 'campaign' order by 1`);
    expect(c).toEqual([{ id: CAMP_SEARCH, b: "polar", src: "prefix" }, { id: CAMP_PMAX, b: "homestory", src: "prefix" }]);
    const t = await rows<{ c: string; b: string }>(sql`select distinct campaign_external_id c, business b from ads_search_terms_daily order by 1`);
    expect(t).toEqual([{ c: CAMP_SEARCH, b: "polar" }, { c: CAMP_PMAX, b: "homestory" }]);
  });
  it("rebinding a Google campaign moves its stats, terms, QS, negatives and recommendations from the date; a closed month and a Meta campaign with the same id stay", async () => {
    await connect();
    await syncAll();
    await dbm.db().execute(sql`insert into month_closes (period, status) values ('2026-10', 'closed')`);
    // a Meta campaign that happens to have the same id and no business
    await dbm.db().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, name) values ('meta', 'act_m', 'campaign', ${CAMP_SEARCH}, ${CAMP_SEARCH}, null, 'Brand search')`);
    await dbm.db().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency) values ('meta', 'act_m', 'ad', 'm1', ${CAMP_SEARCH}, null, '2026-11-10', 'api', 999, 'EUR')`);
    // the Google campaign loses its prefix (renamed in the cabinet): the account default decides
    await dbm.db().execute(sql`update ads_objects set name = 'Brand search' where platform = 'google' and level = 'campaign' and external_id = ${CAMP_SEARCH}`);
    const [{ n: octBefore }] = await rows<{ n: number }>(sql`select count(*)::int n from ads_stats_daily where platform = 'google' and campaign_external_id = ${CAMP_SEARCH} and date < '2026-11-01' and business = 'polar'`);
    expect(octBefore).toBeGreaterThan(0);
    const r = await B.applyBinding({ type: "account_default", accountId: CUSTOMER, business: "homestory" }, { actor: ACTOR, from: "2026-10-01" });
    expect(r.moved.map((m) => m.externalId)).toEqual([CAMP_SEARCH]);
    const biz = async (q: ReturnType<typeof sql>) => (await rows<{ b: string | null }>(q)).map((x) => x.b);
    expect(await biz(sql`select distinct business b from ads_stats_daily where platform = 'google' and campaign_external_id = ${CAMP_SEARCH} and date >= '2026-11-01'`)).toEqual(["homestory"]);
    expect(await biz(sql`select distinct business b from ads_stats_daily where platform = 'google' and campaign_external_id = ${CAMP_SEARCH} and date < '2026-11-01'`)).toEqual(["polar"]);
    expect(await biz(sql`select distinct business b from ads_search_terms_daily where campaign_external_id = ${CAMP_SEARCH}`)).toEqual(["homestory"]);
    expect(await biz(sql`select distinct business b from ads_keyword_daily where campaign_external_id = ${CAMP_SEARCH}`)).toEqual(["homestory"]);
    expect(await biz(sql`select distinct business b from ads_negatives where level = 'ad_group' and target_external_id = ${GROUP}`)).toEqual(["homestory"]);
    expect(await biz(sql`select distinct business b from google_recommendations where object_external_id = ${CAMP_SEARCH}`)).toEqual(["homestory"]);
    expect(await biz(sql`select business b from ads_objects where platform = 'meta' and external_id = ${CAMP_SEARCH}`)).toEqual([null]);
    expect(await biz(sql`select business b from ads_stats_daily where platform = 'meta' and object_external_id = 'm1'`)).toEqual([null]);
    // a later sync keeps the new owner (re-sync never re-labels history, current-state tables follow the binding)
    await syncAll();
    expect(await biz(sql`select distinct business b from google_recommendations where object_external_id = ${CAMP_SEARCH}`)).toEqual(["homestory"]);
    expect(await biz(sql`select distinct business b from ads_negatives where level = 'ad_group' and target_external_id = ${GROUP}`)).toEqual(["homestory"]);
  });
  it("a campaign without prefix in a cabinet bound «по названию» is «не распределено» and only the owner's «Оба» sees it", async () => {
    await connect();
    await syncAll();
    await dbm.db().execute(sql`update ads_objects set name = 'Brand search' where platform = 'google' and level = 'campaign' and external_id = ${CAMP_SEARCH}`);
    await B.applyBinding({ type: "account_default", accountId: CUSTOMER, business: null }, { actor: ACTOR, from: "2026-11-01" });
    const [o] = await rows<{ b: string | null; src: string }>(sql`select business b, binding_source src from ads_objects where platform = 'google' and level = 'campaign' and external_id = ${CAMP_SEARCH}`);
    expect(o).toEqual({ b: null, src: "none" });
    const R = await import("@/lib/ads/repo");
    const { sess } = await import("./meta-setup");
    expect(R.adScope(sess("owner"), "all").unassigned).toBe(true);
    expect(R.adScope(sess("manager", ["polar"]), "polar").unassigned).toBe(false);
    expect(R.adScope(sess("owner"), "polar").unassigned).toBe(false);
  });
});
