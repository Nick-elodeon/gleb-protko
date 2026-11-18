/** Token-less Google Ads feed: signature (ok / bad / expired / replay), size cap, disabled, idempotency, money, business scoping, freshness, the real script against the real endpoint. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import vm from "node:vm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncGoogle: "ads-sync-google", kwPlannerMonthly: "kw" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
let dbm: typeof import("@/lib/db"), R: typeof import("@/app/api/ads/google/ingest/route"), SIG: typeof import("@/lib/ads/google-script/signature"), P: typeof import("@/lib/ads/google-script/payload"),
  HI: typeof import("@/lib/ads/protect/hits"), ENV: typeof import("@/lib/env"), IN: typeof import("@/lib/ads/google-script/ingest"), SYNC: typeof import("@/lib/ads/sync/google");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];

beforeAll(async () => {
  dbm = await import("@/lib/db"); R = await import("@/app/api/ads/google/ingest/route"); SIG = await import("@/lib/ads/google-script/signature"); P = await import("@/lib/ads/google-script/payload");
  HI = await import("@/lib/ads/protect/hits"); ENV = await import("@/lib/env"); IN = await import("@/lib/ads/google-script/ingest"); SYNC = await import("@/lib/ads/sync/google");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); HI.resetPreAuth();
  process.env.GOOGLE_SCRIPT_INGEST_KEY = KEY; ENV.resetEnvCache();
  await dbm.db().execute(sql`insert into ad_binding_rules (kind, pattern, business, priority) values ('prefix', '^(prc|polar)(?![a-z0-9])', 'polar', 100), ('prefix', '^(hs|homestory)(?![a-z0-9])', 'homestory', 100)`);
});

const DAY = new Date().toISOString().slice(0, 10);
const payload = (over: Record<string, unknown> = {}) => ({
  v: 1, customerId: "273-479-5144", currency: "EUR", timezone: "Europe/Riga", generatedAt: new Date().toISOString(), futureField: { x: 1 },
  days: [{
    date: DAY, extra: "ignored",
    campaigns: [
      { id: "111", name: "HS | Search | Brand", status: "ENABLED", budgetMicros: 20_000_000, costMicros: 12_345_678, impressions: 1000, clicks: 50, conversions: 2.5, conversionsValue: 12.34 },
      { id: "222", name: "PRC_google_search_led", status: "PAUSED", costMicros: 5_000_000, impressions: 400, clicks: 10, conversions: 0, conversionsValue: 0 },
      { id: "333", name: "Random campaign", status: "ENABLED", costMicros: 1_000_000, impressions: 100, clicks: 3, conversions: 0, conversionsValue: 0 },
    ],
    adGroups: [{ id: "1110", campaignId: "111", name: "Brand exact", costMicros: 12_345_678, impressions: 1000, clicks: 50, conversions: 2.5, conversionsValue: 12.34 }],
    keywords: [{ id: "9", adGroupId: "1110", campaignId: "111", text: "home story", matchType: "EXACT", costMicros: 7_000_000, impressions: 600, clicks: 30, conversions: 1, conversionsValue: 0, qualityScore: 8, ctr: "ABOVE_AVERAGE", cpcBidMicros: 450_000 }],
    searchTerms: [{ campaignId: "111", adGroupId: "1110", term: "home story riga", matchedKeyword: "home story", matchType: "EXACT", clicks: 5, impressions: 40, costMicros: 2_000_000, conversions: 1 }],
  }],
  ...over,
});
const send = async (body: unknown, o: { key?: string; ts?: number; sig?: string; headers?: Record<string, string>; raw?: string } = {}) => {
  const raw = o.raw ?? JSON.stringify(body);
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = { "content-type": "application/json", "x-gp-timestamp": ts, "x-gp-signature": o.sig ?? SIG.signIngest(o.key ?? KEY, ts, raw), ...o.headers };
  const res = await R.POST(new Request("http://localhost/api/ads/google/ingest", { method: "POST", headers, body: raw }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

describe("auth", () => {
  it("disabled (404) when the env key is unset, and nothing is written", async () => {
    delete process.env.GOOGLE_SCRIPT_INGEST_KEY; ENV.resetEnvCache();
    expect((await send(payload())).status).toBe(404);
    expect((await rows(sql`select 1 from ad_accounts`)).length).toBe(0);
  });
  it("a good signature is accepted, a wrong key / body change / missing headers are refused with 401", async () => {
    expect((await send(payload())).status).toBe(200);
    expect((await send(payload(), { key: "x".repeat(40) })).status).toBe(401);
    const body = JSON.stringify(payload());
    expect((await send(null, { raw: body.replace("12345678", "12345679"), sig: SIG.signIngest(KEY, String(Math.floor(Date.now() / 1000)), body) })).status).toBe(401);
    const r = await R.POST(new Request("http://localhost/x", { method: "POST", body }));
    expect(r.status).toBe(401);
    expect((await send(payload(), { sig: "sha256=zz" })).status).toBe(401);
  });
  it("the timestamp is part of the signature: a captured body under a fresh timestamp is refused", async () => {
    const raw = JSON.stringify(payload()), old = Math.floor(Date.now() / 1000) - 3600;
    const sig = SIG.signIngest(KEY, old, raw);
    expect((await send(null, { raw, ts: Math.floor(Date.now() / 1000), sig })).status).toBe(401);
  });
  it("expired / far-future timestamps (more than 10 min) are refused", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await send(payload(), { ts: now - 11 * 60 })).status).toBe(401);
    expect((await send(payload(), { ts: now + 11 * 60 })).status).toBe(401);
    expect((await send(payload(), { ts: now - 9 * 60 })).status).toBe(200);
  });
  it("replay of the same signature within the window is refused (409), data unchanged", async () => {
    const raw = JSON.stringify(payload()), ts = String(Math.floor(Date.now() / 1000));
    const o = { raw, ts: Number(ts), sig: SIG.signIngest(KEY, ts, raw) };
    expect((await send(null, o)).status).toBe(200);
    expect((await send(null, o)).status).toBe(409);
    expect((await rows<{ n: number }>(sql`select count(*)::int n from ads_stats_daily where level = 'campaign'`))[0].n).toBe(3);
  });
  it("constant-time compare is used and uppercase hex / ms timestamps are tolerated", () => {
    const body = "{}", now = Date.now();
    const sig = SIG.signIngest(KEY, String(Math.floor(now / 1000)), body);
    expect(SIG.verifyIngest(KEY, { signature: sig.toUpperCase().replace("SHA256", "sha256"), timestamp: String(Math.floor(now / 1000)), body }).ok).toBe(true);
    const msSig = `sha256=${createHmac("sha256", KEY).update(`${now}.${body}`).digest("hex")}`;
    expect(SIG.verifyIngest(KEY, { signature: msSig, timestamp: String(now), body }).ok).toBe(true);
    expect(readFileSync("src/lib/ads/google-script/signature.ts", "utf8")).toContain("timingSafeEqual");
  });
});

describe("middleware", () => {
  it("the endpoint is reachable without a panel session (it has its own signature), while a neighbouring ads API still needs one", async () => {
    const { middleware } = await import("@/middleware");
    const { NextRequest } = await import("next/server");
    const ok = await middleware(new NextRequest("http://localhost/api/ads/google/ingest", { method: "POST" }));
    expect(ok.status).toBe(200);
    const closed = await middleware(new NextRequest("http://localhost/api/ads/google/keywords", { method: "POST" }));
    expect(closed.status).toBe(401);
  });
});

describe("limits and validation", () => {
  it("a body over 5 MB is refused with 413 (by content-length and by streaming)", async () => {
    const big = JSON.stringify({ v: 1, pad: "a".repeat(5 * 1024 * 1024 + 10) });
    expect((await send(null, { raw: big })).status).toBe(413);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await R.POST(new Request("http://localhost/x", { method: "POST", headers: { "x-gp-timestamp": ts, "x-gp-signature": "sha256=" + "0".repeat(64) }, body: big }));
    expect(res.status).toBe(413);
  });
  it("a wrong version or shape is 400; unknown fields are ignored; currency mismatch of a known cabinet is 422", async () => {
    expect((await send(payload({ v: 2 }))).status).toBe(400);
    expect((await send(payload({ customerId: "12" }))).status).toBe(400);
    expect((await send(payload({ days: [] }))).status).toBe(400);
    expect((await send(payload())).status).toBe(200);
    expect((await send(payload({ currency: "USD" }))).status).toBe(422);
  });
  it("the pre-auth in-memory limit answers 429 before any database work", async () => {
    let last = 0;
    for (let i = 0; i < 130; i++) last = (await send(payload(), { sig: "sha256=" + "0".repeat(64) })).status;
    expect(last).toBe(429);
  });
});

describe("ingest", () => {
  it("creates the cabinet in script mode without a credential; money micros -> cents; conversions value -> cents", async () => {
    const r = await send(payload());
    expect(r.status).toBe(200);
    const [a] = await rows<{ external_id: string; credential_id: string | null; currency: string; timezone: string; sync_enabled: boolean; mode: string }>(sql`select external_id, credential_id, currency, timezone, sync_enabled, meta->>'mode' as mode from ad_accounts`);
    expect(a).toEqual({ external_id: "2734795144", credential_id: null, currency: "EUR", timezone: "Europe/Riga", sync_enabled: true, mode: "script" });
    const s = await rows<{ spend_cents: number; conversions: number; conversions_value_cents: number; currency: string }>(sql`select spend_cents, conversions, conversions_value_cents, currency from ads_stats_daily where level = 'campaign' and object_external_id = '111'`);
    expect(s[0]).toMatchObject({ spend_cents: 1235, conversions: 2.5, conversions_value_cents: 1234, currency: "EUR" });
    expect(P.INGEST_VERSION).toBe(1);
    const kw = await rows<{ spend_cents: number; object_external_id: string }>(sql`select spend_cents, object_external_id from ads_stats_daily where level = 'keyword'`);
    expect(kw[0]).toEqual({ spend_cents: 700, object_external_id: "1110~9" });
    const q = await rows<{ quality_score: number; cpc_bid_cents: number }>(sql`select quality_score, cpc_bid_cents from ads_keyword_daily`);
    expect(q[0]).toEqual({ quality_score: 8, cpc_bid_cents: 45 });
    const t = await rows<{ search_term: string; cost_cents: number; source_view: string }>(sql`select search_term, cost_cents, source_view from ads_search_terms_daily`);
    expect(t[0]).toEqual({ search_term: "home story riga", cost_cents: 200, source_view: "search_term_view" });
    const c = await rows<{ status: string; budget_daily_cents: number; name: string }>(sql`select status, budget_daily_cents, name from ads_objects where level = 'campaign' and external_id = '111'`);
    expect(c[0]).toEqual({ status: "ENABLED", budget_daily_cents: 2000, name: "HS | Search | Brand" });
  });
  it("is idempotent: the same days sent again (fresh signature) overwrite, never double; changed numbers replace", async () => {
    await send(payload());
    const snap = async () => rows(sql`select (select count(*)::int from ads_stats_daily) stats, (select coalesce(sum(spend_cents),0)::int from ads_stats_daily where level='campaign') spend, (select count(*)::int from ads_search_terms_daily) terms, (select count(*)::int from ads_keyword_daily) kw, (select count(*)::int from ads_objects) objs`);
    const a = await snap();
    await send(payload());
    expect(await snap()).toEqual(a);
    const p = payload(); (p.days as { campaigns: { costMicros: number }[] }[])[0].campaigns[0].costMicros = 20_000_000;
    await send(p);
    expect((await rows<{ spend_cents: number }>(sql`select spend_cents from ads_stats_daily where level='campaign' and object_external_id='111'`))[0].spend_cents).toBe(2000);
    expect((await snap())[0]).toMatchObject({ stats: (a[0] as { stats: number }).stats, terms: 1 });
  });
  it("business scoping by campaign-name prefix: HS -> homestory, PRC -> polar, other -> null; visible in ads_daily_v in EUR", async () => {
    await send(payload());
    const b = await rows<{ business: string | null; spend: number }>(sql`select business, sum(spend_cents)::int spend from ads_daily_v where platform = 'google' and level = 'campaign' group by business order by business nulls last`);
    expect(b).toEqual([{ business: "homestory", spend: 1235 }, { business: "polar", spend: 500 }, { business: null, spend: 100 }]);
    const kw = await rows<{ business: string | null }>(sql`select business from ads_stats_daily where level = 'keyword'`);
    expect(kw[0].business).toBe("homestory");
    expect((await rows<{ business: string | null }>(sql`select business from ads_search_terms_daily`))[0].business).toBe("homestory");
  });
  it("an account-level binding keeps working: unprefixed campaigns of a cabinet bound to a business follow it; a second customer id is a second cabinet", async () => {
    await send(payload());
    await dbm.db().execute(sql`update ad_accounts set default_business = 'polar' where external_id = '2734795144'`);
    const p = payload({ customerId: "555-111-2222" }); (p.days as { campaigns: unknown[]; adGroups: unknown[]; keywords: unknown[]; searchTerms: unknown[] }[])[0].campaigns = [{ id: "444", name: "No prefix 2", costMicros: 1_000_000, impressions: 1, clicks: 1, conversions: 0, conversionsValue: 0 }];
    (p.days as { adGroups: unknown[]; keywords: unknown[]; searchTerms: unknown[] }[])[0].adGroups = []; (p.days as { keywords: unknown[] }[])[0].keywords = []; (p.days as { searchTerms: unknown[] }[])[0].searchTerms = [];
    expect((await send(p)).status).toBe(200);
    expect((await rows<{ n: number }>(sql`select count(*)::int n from ad_accounts where platform = 'google'`))[0].n).toBe(2);
    const x = await rows<{ business: string | null }>(sql`select business from ads_stats_daily where account_id = '5551112222' and level='campaign'`);
    expect(x[0].business).toBeNull(); // the second cabinet is not bound: "unassigned"
    const q = payload(); (q.days as { campaigns: { id: string }[] }[])[0].campaigns = [{ id: "999", name: "No prefix", costMicros: 1_000_000, impressions: 1, clicks: 1, conversions: 0, conversionsValue: 0 } as never];
    await send(q);
    expect((await rows<{ business: string | null }>(sql`select business from ads_stats_daily where object_external_id = '999'`))[0].business).toBe("polar");
  });
  it("records the last ingest without the body, and the API sync skips a script cabinet without an error", async () => {
    await send(payload());
    const st = await IN.scriptStatus();
    expect(st.accounts).toHaveLength(1);
    expect(st.accounts[0]).toMatchObject({ externalId: "2734795144", ingests: 1, lastDay: DAY });
    expect(P.scriptFreshness(st.lastIngestAt).state).toBe("fresh");
    const [a] = await rows<{ synced_at: Date; state: Record<string, { ok: boolean }> }>(sql`select synced_at, sync_state as state from ad_accounts`);
    expect(a.synced_at).toBeTruthy(); expect(a.state.script.ok).toBe(true);
    const out = await SYNC.runGoogleSync("today");
    expect(out[0]).toMatchObject({ ok: true, skipped: "script_mode" });
    expect(JSON.stringify(await rows(sql`select meta, sync_state from ad_accounts`))).not.toContain("home story riga");
  });
});

describe("freshness", () => {
  it("never / fresh / stale after 26 hours", () => {
    const now = new Date("2026-11-18T12:00:00Z");
    expect(P.scriptFreshness(null, now).state).toBe("never");
    expect(P.scriptFreshness("garbage", now).state).toBe("never");
    expect(P.scriptFreshness(new Date(now.getTime() - 25 * 3_600_000), now).state).toBe("fresh");
    expect(P.scriptFreshness(new Date(now.getTime() - 26 * 3_600_000), now).state).toBe("fresh");
    expect(P.scriptFreshness(new Date(now.getTime() - 26.1 * 3_600_000), now)).toMatchObject({ state: "stale", ageHours: 26.1 });
    expect(P.STALE_HOURS).toBe(26);
  });
  it("the Google connection of the screens becomes «script» with the time of the last ingest", async () => {
    await send(payload());
    const V = await import("@/lib/ads/google-view");
    const c = await V.loadGoogleConnection({ biz: ["polar", "homestory"] } as never, true);
    expect(c.state).toBe("script");
    expect(c.accounts[0].scriptAt).toBeInstanceOf(Date);
  });
});

/** The real script text, run in a sandbox with fakes of AdsApp / UrlFetchApp / Utilities, posting to the real endpoint handler. */
describe("the Google Ads Script", () => {
  const src = readFileSync("docs/runbooks/google-ads-script.js", "utf8");
  const es6 = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  it("is ES5 (no const / let / arrow / template literals)", () => { expect(/=>|\bconst\b|\blet\b|`/.test(es6)).toBe(false); });

  async function run(opts: { respond?: (code: number) => number } = {}) {
    const gaql = (q: string) => {
      const d = (date: string) => ({ segments: { date } });
      if (q.includes("FROM campaign WHERE")) return [{ campaign: { id: 111, name: "HS | Search | Brand", status: "ENABLED" }, campaignBudget: { amountMicros: 20_000_000 }, ...d(DAY), metrics: { costMicros: 12_345_678, impressions: 1000, clicks: 50, conversions: 2.5, conversionsValue: 12.34 } },
        { campaign: { id: 222, name: "PRC_google_search_led", status: "PAUSED" }, ...d(DAY), metrics: { costMicros: 0, impressions: 0, clicks: 0, conversions: 0, conversionsValue: 0 } }];
      if (q.includes("FROM ad_group WHERE")) return [{ adGroup: { id: 1110, name: "Brand ünïcode", status: "ENABLED" }, campaign: { id: 111, name: "HS | Search | Brand" }, ...d(DAY), metrics: { costMicros: 12_345_678, impressions: 1000, clicks: 50, conversions: 2.5, conversionsValue: 12.34 } }];
      if (q.includes("FROM keyword_view")) return [{ adGroupCriterion: { criterionId: 9, keyword: { text: "home story", matchType: "EXACT" }, qualityInfo: { qualityScore: 7, searchPredictedCtr: "AVERAGE" }, effectiveCpcBidMicros: 450_000 }, adGroup: { id: 1110, name: "g" }, campaign: { id: 111, name: "HS | Search | Brand" }, ...d(DAY), metrics: { costMicros: 7_000_000, impressions: 600, clicks: 30, conversions: 1, conversionsValue: 0 } }];
      if (q.includes("FROM search_term_view")) return [1, 2].map(() => ({ searchTermView: { searchTerm: "home story riga ž", status: "NONE" }, segments: { date: DAY, keyword: { info: { text: "home story", matchType: "EXACT" } } }, campaign: { id: 111 }, adGroup: { id: 1110 }, metrics: { clicks: 2, impressions: 20, costMicros: 1_000_000, conversions: 0 } }));
      if (q.includes("campaign_search_term_view")) throw new Error("no PMax");
      return [];
    };
    const posted: number[] = [];
    const sandbox = {
      AdsApp: { currentAccount: () => ({ getTimeZone: () => "Europe/Riga", getCurrencyCode: () => "EUR", getCustomerId: () => "273-479-5144" }), search: (q: string) => { const rs = gaql(q); let i = 0; return { hasNext: () => i < rs.length, next: () => rs[i++] }; } },
      Utilities: {
        formatDate: (d: Date, tz: string, f: string) => f === "H" ? String(Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(d))) : new Intl.DateTimeFormat("sv-SE", { timeZone: tz }).format(d),
        computeHmacSha256Signature: (v: string, k: string) => Array.from(createHmac("sha256", k).update(v, "utf8").digest()).map((b) => (b > 127 ? b - 256 : b)),
        sleep: () => undefined, Charset: { UTF_8: "UTF-8" },
      },
      Logger: { log: () => undefined }, Math, Date, JSON, Number, String, Error, isFinite, parseInt,
      UrlFetchApp: { fetch: (_url: string, o: { payload: string; headers: Record<string, string> }) => {
        // the script calls fetch synchronously: record the request, the test replays it against the real handler afterwards
        queue.push(o);
        const code = opts.respond ? opts.respond(queue.length) : 200;
        posted.push(code);
        return { getResponseCode: () => code, getContentText: () => "{}" };
      } },
    };
    const queue: { payload: string; headers: Record<string, string> }[] = [];
    vm.createContext(sandbox);
    vm.runInContext(src.replace("https://ВАШ-АДРЕС-ПАНЕЛИ", "https://panel.example.com").replace("ВСТАВЬТЕ_СЕКРЕТ_ИЗ_RAILWAY", KEY), sandbox);
    let error: unknown = null;
    try { vm.runInContext("main()", sandbox); } catch (e) { error = e; }
    return { queue, error, posted };
  }

  it("produces requests the real endpoint accepts (signature, schema, merged duplicate terms, unicode)", async () => {
    const { queue, error } = await run();
    expect(error).toBeNull();
    expect(queue.length).toBe(1);
    for (const q of queue) {
      const res = await R.POST(new Request("http://localhost/api/ads/google/ingest", { method: "POST", headers: { ...q.headers, "content-type": "application/json" }, body: q.payload }));
      expect(res.status).toBe(200);
    }
    expect((await rows<{ cost_cents: number; clicks: number; search_term: string }>(sql`select cost_cents, clicks, search_term from ads_search_terms_daily`))[0]).toEqual({ cost_cents: 200, clicks: 4, search_term: "home story riga ž" });
    expect((await rows<{ spend_cents: number }>(sql`select spend_cents from ads_stats_daily where level='campaign' and object_external_id='111'`))[0].spend_cents).toBe(1235);
    expect((await rows<{ n: number }>(sql`select count(*)::int n from ads_stats_daily where level='campaign'`))[0].n).toBe(1); // zero-activity rows are not sent
    expect((await rows<{ quality_score: number }>(sql`select quality_score from ads_keyword_daily`))[0].quality_score).toBe(7);
  });
  it("does not fail silently: HTTP 401 / 404 stop the run with an explanatory error; 500 is retried then reported", async () => {
    expect(String((await run({ respond: () => 401 })).error)).toMatch(/подпись не подошла/);
    expect(String((await run({ respond: () => 404 })).error)).toMatch(/приём выключен/);
    const r = await run({ respond: () => 500 });
    expect(r.queue.length).toBe(3);
    expect(String(r.error)).toMatch(/HTTP 500/);
  });
});
