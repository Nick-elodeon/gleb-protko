/** M1-2: Meta sync over the fake Graph: structure, backfill windows, idempotency, maturation, pruning, single source, throttle, auth failure. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { adLevel, campLevel, debugOk, ins, C1, C2, type Server, type Call } from "./fixtures/meta/fake";
import { connectedCabinets, useMeta } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), R: typeof import("@/lib/ads/sync/run"), http: typeof import("@/lib/integrations/http"), repo: typeof import("@/lib/ads/repo"), B: typeof import("@/lib/ads/binding"), fx: typeof import("@/lib/ads/fx");
const D = () => dbm.db();
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];
const NOW = new Date("2026-11-18T10:00:00Z"); // 12:00 Riga
const TODAY = "2026-11-18";
const sleep = async () => undefined;
const ALL = { biz: ["polar", "homestory"] as ("polar" | "homestory")[], unassigned: true };
const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => { dbm = await import("@/lib/db"); R = await import("@/lib/ads/sync/run"); http = await import("@/lib/integrations/http"); repo = await import("@/lib/ads/repo"); B = await import("@/lib/ads/binding"); fx = await import("@/lib/ads/fx"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });
afterEach(() => { http.setMetaFetch(null); fx.setFxFetch(null); vi.restoreAllMocks(); });

/** every day of the asked range has the standard ad-level rows of the EUR cabinet; the USD cabinet is empty */
const everyDay = (k = 1): Server["insights"] => (acct, level, from, to) => {
  if (acct !== "act_111") return [];
  const out = [];
  for (let d = from; d <= to; d = dayAdd(d, 1)) out.push(...(level === "ad" ? adLevel(d, k) : campLevel(d)));
  return out;
};
async function setup(s: Server = {}) {
  const meta = await useMeta({ insights: everyDay(), ...s });
  await connectedCabinets();
  await D().execute(sql`update ad_accounts set sync_enabled = (external_id = 'act_111')`);
  await D().execute(sql`update ad_accounts set default_business = null`);
  return meta;
}
const run = (job: Parameters<typeof R.runMetaSync>[0], o: Parameters<typeof R.runMetaSync>[2] = {}) => R.runMetaSync(job, undefined, { now: NOW, sleep, requeue: async () => undefined, ...o });

describe("structure", () => {
  it("campaigns / ad sets / ads with budgets (CBO vs ABO), learning state, creative, naming and business by prefix", async () => {
    await setup();
    const [r] = await run("structure");
    expect(r).toMatchObject({ ok: true, rows: 9 });
    const o = await rows<Record<string, unknown>>(sql`select level, external_id, business, binding_source, budget_daily_cents, budget_lifetime_cents, budget_resource, learning_state, naming_ok, creative from ads_objects order by level, external_id`);
    const by = (id: string) => o.find((x) => x.external_id === id)!;
    expect(by("c1")).toMatchObject({ business: "polar", binding_source: "prefix", budget_daily_cents: 2000, budget_resource: "campaign" });
    expect(by("c2")).toMatchObject({ business: "homestory", binding_source: "prefix" }); // HS campaign inside the Polar cabinet
    expect(by("c3")).toMatchObject({ business: null, binding_source: "none", budget_lifetime_cents: 50_000 });
    expect(by("s2")).toMatchObject({ budget_daily_cents: 1500, budget_resource: "adset", learning_state: "learning" });
    expect(by("s1")).toMatchObject({ learning_state: "success" });
    expect((by("a1").creative as Record<string, unknown>).thumbnail_url ?? (by("a1").creative as Record<string, unknown>).thumbnailUrl).toBeTruthy();
    expect(by("c1").naming_ok).toBe(true);
  });
  it("re-running is idempotent; an object that disappears gets removed_at and comes back when it returns", async () => {
    await setup(); await run("structure"); await run("structure");
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ads_objects`))[0].n).toBe(9);
    const { CAMPAIGNS } = await import("./fixtures/meta/fake");
    let drop = true;
    await useMeta({ insights: everyDay(), fail: (c: Call) => (drop && /campaigns$/.test(c.path) ? { body: { data: CAMPAIGNS.data.filter((x) => x.id !== "c3") } } : undefined) });
    await run("structure");
    expect((await rows<{ removed_at: Date | null }>(sql`select removed_at from ads_objects where external_id = 'c3'`))[0].removed_at).not.toBeNull();
    drop = false; await run("structure");
    expect((await rows<{ removed_at: Date | null }>(sql`select removed_at from ads_objects where external_id = 'c3'`))[0].removed_at).toBeNull();
  });
  it("a re-sync never relabels an object: a manual binding survives a structure run", async () => {
    await setup(); await run("structure");
    await B.applyBinding({ type: "manual_set", campaignExternalId: "c1", business: "homestory" }, { actor: { kind: "system" }, from: "2026-01-01" });
    await run("structure");
    expect((await rows<{ business: string }>(sql`select business from ads_objects where external_id = 'c1'`))[0].business).toBe("homestory");
  });
});

describe("backfill and today", () => {
  it("the first backfill reads 30 days, later ones 28; windows are in the cabinet's own days", async () => {
    const meta = await setup(); await run("structure");
    await run("backfill");
    const w1 = meta.calls.filter((c) => /insights$/.test(c.path) && c.path.startsWith("act_111") && c.params.level === "ad").map((c) => JSON.parse(c.params.time_range) as { since: string; until: string });
    expect(w1[0]).toEqual({ since: dayAdd(TODAY, -29), until: TODAY });
    meta.calls.length = 0;
    await run("backfill");
    const w2 = meta.calls.filter((c) => /insights$/.test(c.path) && c.params.level === "ad").map((c) => JSON.parse(c.params.time_range) as { since: string; until: string });
    expect(w2[0]).toEqual({ since: dayAdd(TODAY, -27), until: TODAY });
  });
  it("stores ad-level money and campaign-level reach; running twice changes nothing (idempotent)", async () => {
    await setup(); await run("structure"); await run("backfill");
    const n1 = (await rows<{ n: number; s: number }>(sql`select count(*)::int as n, sum(spend_cents)::int as s from ads_stats_daily`))[0];
    await run("backfill");
    const n2 = (await rows<{ n: number; s: number }>(sql`select count(*)::int as n, sum(spend_cents)::int as s from ads_stats_daily`))[0];
    expect(n2).toEqual(n1);
    expect(n1.s).toBe(30 * 2250); // 10 + 5 + 7.5 EUR per day
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ads_stats_daily where level = 'campaign' and spend_cents <> 0`))[0].n).toBe(0);
    const a1 = (await rows<Record<string, unknown>>(sql`select leads, video_3s, video_thruplay, link_clicks from ads_stats_daily where object_external_id = 'a1' and date = ${TODAY}`))[0];
    expect(a1).toMatchObject({ leads: 2, video_3s: 800, video_thruplay: 300, link_clicks: 40 });
  });
  it("maturation: yesterday's numbers are overwritten by the later, larger ones; vanished rows are pruned", async () => {
    await setup(); await run("structure"); await run("backfill");
    await useMeta({ insights: (a, l, f, t) => (everyDay(2)!(a, l, f, t, {} as Call) as Record<string, unknown>[]).filter((r) => String(r.date_start) !== dayAdd(TODAY, -5)) });
    await run("backfill");
    expect((await rows<{ s: number }>(sql`select spend_cents as s from ads_stats_daily where object_external_id = 'a1' and date = ${dayAdd(TODAY, -1)}`))[0].s).toBe(2000);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ads_stats_daily where date = ${dayAdd(TODAY, -5)} and level = 'ad'`))[0].n).toBe(0);
  });
  it("API beats the old CSV and the old campaign-level API for the same days: no double counting in the single source", async () => {
    await setup(); await run("structure");
    const d = dayAdd(TODAY, -3);
    await D().execute(sql`insert into ad_insights_daily (id, day, campaign_id, campaign_name, business, spend, impressions, clicks) values ('old1', ${d}, 'c1', ${C1}, 'polar', 99, 1, 1)`);
    await D().execute(sql`insert into ads_ad_daily (date, platform, ad_id, ad_name, campaign_id, campaign_name, business, spend_cents, currency, impressions, clicks, account_id) values (${d}, 'meta', 'csv-ad', 'csv', 'c1', ${C1}, 'polar', 4444, 'EUR', 10, 1, 'act_111')`).catch(() => undefined);
    const before = await repo.adsTotals(ALL, d, d);
    expect(before.spendCents).toBeGreaterThan(0);
    await run("backfill");
    const t = await repo.adsTotals(ALL, d, d);
    expect(t.spendCents).toBe(2250); // only the API rows of that day
    expect((await repo.adsTotals({ biz: ["polar"], unassigned: false }, d, d)).spendCents).toBe(1500);
    expect((await repo.adsTotals({ biz: ["homestory"], unassigned: false }, d, d)).spendCents).toBe(750);
  });
  it("closed month: a re-sync neither relabels the business nor rewrites the numbers of its days (M1 review: closed = frozen)", async () => {
    await setup(); await run("structure"); await run("backfill");
    const d = dayAdd(TODAY, -2);
    const before = (await rows<{ s: number }>(sql`select coalesce(sum(spend_cents), 0)::int as s from ads_stats_daily where date = ${d}`))[0].s;
    await D().execute(sql`insert into month_closes (period, status) values (${d.slice(0, 7)}, 'closed')`);
    await D().execute(sql`update ads_stats_daily set business = 'homestory' where campaign_external_id = 'c1' and date = ${d}`); // history as it was at closing
    await useMeta({ insights: everyDay(2) }); // Meta recounted: twice the spend
    await run("backfill"); await run("today", { force: true });
    expect((await rows<{ b: string }>(sql`select distinct business as b from ads_stats_daily where campaign_external_id = 'c1' and date = ${d}`)).map((x) => x.b)).toEqual(["homestory"]);
    expect((await rows<{ s: number }>(sql`select coalesce(sum(spend_cents), 0)::int as s from ads_stats_daily where date = ${d}`))[0].s).toBe(before);
  });
  it("«today» runs only between 07:00 and 23:00 of the cabinet; at night it skips without calling Meta; force overrides", async () => {
    const meta = await setup(); await run("structure"); meta.calls.length = 0;
    const night = new Date("2026-11-18T01:00:00Z"); // 03:00 Riga
    expect((await run("today", { now: night }))[0]).toMatchObject({ ok: true, skipped: "night" });
    expect(meta.calls).toHaveLength(0);
    expect((await run("today", { now: night, force: true }))[0].ok).toBe(true);
    expect((await run("today"))[0]).toMatchObject({ ok: true });
    expect(meta.calls.some((c) => /insights$/.test(c.path))).toBe(true);
  });
  it("a USD cabinet is out of the EUR sums until an ECB rate exists, then converted", async () => {
    await useMeta({ insights: (a, l, f, t) => (a === "act_222" ? (l === "ad" ? ([f].flatMap((d) => [ins(d, { ad: "u1", adset: "u", campaign: "uc", cname: C2, spend: "108.00", imp: 5000, clicks: 50, cur: "USD" })])) : []) : everyDay()!(a, l, f, t, {} as Call)) });
    await connectedCabinets();
    await D().execute(sql`update ad_accounts set sync_enabled = true, default_business = 'homestory' where external_id = 'act_222'`);
    await run("structure", { force: true }); await run("backfill", { days: 1 });
    const d = (await rows<{ date: string }>(sql`select date::text from ads_stats_daily where account_id = 'act_222' limit 1`))[0].date;
    const eurOnly = (await repo.adsTotals({ biz: ["homestory"], unassigned: false }, d, d)).spendCents; // only the EUR cabinet
    expect(await repo.adsFxBlocked({ biz: ["homestory"], unassigned: false })).toEqual([{ currency: "USD", days: 1 }]);
    await fx.setManualRate({ currency: "USD", day: d, rate: 1.08, actor: { kind: "system" } });
    expect((await repo.adsTotals({ biz: ["homestory"], unassigned: false }, d, d)).spendCents).toBe(eurOnly + 10_000);
  });
});

describe("breakdowns, activities, usage", () => {
  it("breakdowns by age/gender, placement, device, region for the last 7 days; rerun is idempotent", async () => {
    const bd = (acct: string, level: string, f: string, _t: string, c: Call) => {
      if (acct !== "act_111" || !c.params.breakdowns) return everyDay()!(acct, level as "ad", f, f, c);
      const b = c.params.breakdowns;
      const extra = b === "age,gender" ? { age: "25-34", gender: "female" } : b === "device_platform" ? { device_platform: "mobile_app" } : b === "region" ? { region: "Riga" } : { publisher_platform: "facebook", platform_position: "feed" };
      return [{ ...campLevel(f)[0], ...extra, spend: "4.00", clicks: "5", actions: [{ action_type: "lead", value: "1" }] }];
    };
    await setup({ insights: bd as Server["insights"] }); await run("structure");
    const [r] = await run("breakdowns");
    expect(r.ok).toBe(true);
    const n1 = (await rows<{ n: number }>(sql`select count(*)::int as n from ads_breakdowns_daily`))[0].n;
    expect(n1).toBeGreaterThan(0);
    await run("breakdowns");
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ads_breakdowns_daily`))[0].n).toBe(n1);
    expect((await rows<{ d: string }>(sql`select distinct dimension as d from ads_breakdowns_daily order by 1`)).map((x) => x.d)).toEqual(["age_gender", "device", "placement", "region"]);
  });
  it("API usage is logged per account and day", async () => {
    await setup(); await run("structure");
    const u = (await rows<{ ops: number; errors: number }>(sql`select ops, errors from ads_api_usage where account_id = 'act_111'`))[0];
    expect(u.ops).toBeGreaterThan(0); expect(u.errors).toBe(0);
  });
});

describe("failures", () => {
  it("error 190: the credential is broken, the owner is told once, the run reports it in Russian", async () => {
    await setup(); await run("structure");
    await useMeta({ fail: (c) => (/insights$/.test(c.path) ? { body: { error: { message: "Error validating access token", code: 190 } }, status: 400 } : undefined) });
    const [r] = await run("today", { force: true });
    expect(r.ok).toBe(false); expect(r.error).toMatch(/недействителен/);
    expect((await rows<{ status: string }>(sql`select status from integration_credentials`))[0].status).toBe("broken");
    await run("today", { force: true });
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from notifications where title like '%сбой подключения%'`))[0].n).toBe(1);
    expect((await run("today", { force: true }))[0]).toMatchObject({ ok: false, skipped: "credential_not_active" });
  });
  it("the throttle stops at 95%: the run is re-queued for later and nothing is half-written as success", async () => {
    await setup(); await run("structure");
    await useMeta({ fail: (c) => (/insights$/.test(c.path) ? { body: { data: [] }, headers: { "x-business-use-case-usage": JSON.stringify({ "111": [{ type: "ads_insights", call_count: 97, total_cputime: 10, total_time: 10, estimated_time_to_regain_access: 12 }] }) } } : undefined), insights: everyDay() });
    const requeue = vi.fn(async () => undefined);
    const rs = await run("today", { force: true, requeue });
    const r = rs[0];
    expect(r.throttledForSec ?? 0).toBeGreaterThan(0);
    expect(requeue).toHaveBeenCalled();
    expect(r.ok).toBe(false);
  });
  it("a rate-limit error (code 17) backs off and then stops with a requeue instead of failing hard", async () => {
    await setup(); await run("structure");
    await useMeta({ fail: (c) => (/insights$/.test(c.path) ? { body: { error: { message: "User request limit reached", code: 17 } }, status: 400 } : undefined) });
    const requeue = vi.fn(async () => undefined); const sl = vi.fn(async () => undefined);
    const [r] = await run("today", { force: true, requeue, sleep: sl });
    expect(r.ok).toBe(false); expect(requeue).toHaveBeenCalled(); expect(sl).toHaveBeenCalled();
    expect((await rows<{ status: string }>(sql`select status from integration_credentials`))[0].status).toBe("active");
  });
  it("a «too much data» answer halves the window instead of failing", async () => {
    let first = true;
    const meta = await setup({ insights: (a, l, f, t, c) => { if (first && l === "ad" && a === "act_111" && t > dayAdd(f, 5)) { first = false; return { body: { error: { message: "Please reduce the amount of data", code: 100, error_subcode: 1487534 } }, status: 400 }; } return everyDay()!(a, l, f, t, c); } });
    await run("structure");
    const [r] = await run("backfill");
    expect(r.ok).toBe(true);
    expect((await rows<{ n: number }>(sql`select count(distinct date)::int as n from ads_stats_daily where level = 'ad'`))[0].n).toBe(30);
    expect(meta.calls.filter((c) => /act_111\/insights$/.test(c.path) && c.params.level === "ad").length).toBe(3); // the failed window + its two halves
  });
  it("the debug token is checked during backfill and an expiring token warns the owner", async () => {
    await setup(); await run("structure");
    await useMeta({ insights: everyDay(), debug: debugOk({ expires_at: Math.floor(NOW.getTime() / 1000) + 2 * 86_400 }) });
    await run("backfill");
    expect((await rows<{ health: string }>(sql`select health from integration_credentials`))[0].health).toBe("expiring");
  });
  it("syncMetaAds (the old path) steps aside once the new connection exists", async () => {
    await setup();
    const { syncMetaAds } = await import("@/lib/sync");
    expect(await syncMetaAds()).toMatchObject({ skipped: expect.anything() });
  });
});
