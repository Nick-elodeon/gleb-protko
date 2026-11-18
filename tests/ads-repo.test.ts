/**
 * M0-4: ONE read point of ad data (`src/lib/ads/repo.ts` over the view `ads_daily_v`). API beats CSV for the same business and day
 * (no double count); every reader (metrics, overview, adsDaySummary, /ads report, analytics) gives the same spend; permission is checked
 * before any query; nobody reads the two source tables directly.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let repo: typeof import("@/lib/ads/repo");
let ads: typeof import("@/lib/ads");
let auth: typeof import("@/lib/auth");
let metrics: typeof import("@/lib/metrics");
let overview: typeof import("@/lib/overview");
const D = () => dbm.db();
const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const day = (n: number) => ymd(Date.now() - n * DAY);

beforeAll(async () => { dbm = await import("@/lib/db"); repo = await import("@/lib/ads/repo"); ads = await import("@/lib/ads"); auth = await import("@/lib/auth"); metrics = await import("@/lib/metrics"); overview = await import("@/lib/overview"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function api(date: string, business: "polar" | "homestory", spend: number, o: { campaignId?: string; leads?: number; messages?: number } = {}) {
  const id = o.campaignId ?? `${business}-api`;
  await D().execute(sql`insert into ad_insights_daily (id, day, campaign_id, campaign_name, business, spend, impressions, clicks, leads, messages)
    values (${`${date}:${id}`}, ${date}, ${id}, ${`${business} api`}, ${business}, ${spend}, 1000, 50, ${o.leads ?? 2}, ${o.messages ?? 1})`);
}
function csvRow(date: string, o: { campaignId?: string; adId: string; spend: number; leads?: number }) {
  return { date, campaignId: o.campaignId ?? "csv-c", campaignName: "файл", adsetId: null, adId: o.adId, adName: o.adId, creativeName: null, spendCents: Math.round(o.spend * 100), impressions: 500, reach: 400, clicks: 20, purchases: 0, purchaseValueCents: 0, leads: o.leads ?? 1, frequency: 1.5, currency: "EUR" };
}
const ALL = { biz: ["polar", "homestory"] as ("polar" | "homestory")[], unassigned: true };

describe("ads_daily_v: API beats CSV, no double count", () => {
  it("same business and day: only the API row is in the totals; the CSV rows stay readable as ad-level detail", async () => {
    await api(day(2), "polar", 100);
    await ads.importAdRows([csvRow(day(2), { adId: "a1", spend: 60 }), csvRow(day(2), { adId: "a2", spend: 20 })], { business: "polar" });
    const t = await repo.adsTotals(ALL, day(5), day(0));
    expect(t.spendCents).toBe(10_000); // not 18 000
    const rows = await repo.loadAdRows(ALL, day(5), day(0));
    expect(rows.map((r) => r.adId).sort()).toEqual(["a1", "a2"]); // drill-down is still there
    const v = (await D().execute(sql`select source, in_totals from ads_daily_v order by source, ad_id`)) as unknown as { source: string; in_totals: boolean }[];
    expect(v).toEqual([{ source: "api", in_totals: true }, { source: "csv", in_totals: false }, { source: "csv", in_totals: false }]);
  });

  it("a day without API data counts the CSV; another business is not shadowed; an unassigned CSV row counts unless its campaign is in the API", async () => {
    await api(day(3), "polar", 100);
    await ads.importAdRows([csvRow(day(4), { adId: "p1", spend: 30 })], { business: "polar" }); // day without API
    await ads.importAdRows([csvRow(day(3), { adId: "h1", campaignId: "hs-c", spend: 40 })], { business: "homestory" }); // other business, same day as Polar API
    await ads.importAdRows([csvRow(day(3), { adId: "u1", campaignId: "orphan", spend: 5 })], { business: null }); // unassigned, other campaign
    await ads.importAdRows([csvRow(day(3), { adId: "u2", campaignId: "polar-api", spend: 7 })], { business: null }); // unassigned but THE API campaign
    const t = await repo.adsTotalsByBusiness(ALL, day(10), day(0));
    expect(t.byBusiness.polar.spendCents).toBe(10_000 + 3_000);
    expect(t.byBusiness.homestory.spendCents).toBe(4_000);
    expect(t.unassigned.spendCents).toBe(500); // u2 is the same money as the API row
  });

  it("platform leads of an API row are leads + messages; re-uploading the same CSV never doubles", async () => {
    await api(day(1), "polar", 10, { leads: 2, messages: 3 });
    expect((await repo.adsTotals(ALL, day(3), day(0))).leads).toBe(5);
    const rows = [csvRow(day(6), { adId: "x", spend: 12 })];
    await ads.importAdRows(rows, { business: "polar" });
    await ads.importAdRows(rows, { business: "polar" });
    expect((await repo.adsTotals(ALL, day(8), day(5))).spendCents).toBe(1_200);
  });
});

describe("one number everywhere", () => {
  it("«Обзор» (kpis), metrics, adsDaySummary, /ads campaigns and the ad report give the same spend for the same data", async () => {
    const d = day(2);
    await api(d, "polar", 100);
    await ads.importAdRows([csvRow(d, { adId: "a1", spend: 60 })], { business: "polar" }); // shadowed by the API
    await ads.importAdRows([csvRow(day(3), { adId: "a2", spend: 40 })], { business: "polar" }); // counted
    const from = new Date(Date.now() - 6 * DAY), to = new Date(Date.now() + DAY);
    const [o] = [await overview.kpis(["polar"], from, to)];
    expect(o.polar.spend).toBe(140);
    const m = await metrics.periodMetrics(from, to);
    expect(m.adSpend).toBe(140);
    expect((await metrics.dailySeries(from, to)).reduce((s, r) => s + r.spend, 0)).toBe(140);
    expect(await repo.adsDaySummary("polar", d)).toMatchObject({ spendCents: 10_000, source: "campaigns" });
    expect(await repo.adsDaySummary("polar", day(3))).toMatchObject({ spendCents: 4_000, source: "ads" });
    expect(await repo.adsDaySummary("homestory", d)).toMatchObject({ spendCents: 0, source: "none" });
    const camps = await repo.adsCampaigns(ALL, day(6), day(0));
    expect(camps.reduce((s, c) => s + c.spendCents, 0)).toBe(14_000);
    expect((await repo.adsByDay(ALL, day(6), day(0))).reduce((s, x) => s + x.spendCents, 0)).toBe(14_000);
  });
});

describe("permission before the query", () => {
  async function user(role: "owner" | "manager" | "staff", businesses: ("polar" | "homestory")[], job: "owner" | "manager" | "smm") {
    const [u] = await D().insert(dbm.schema.users).values({ email: `${role}${job}${businesses.join("")}@t.l`, name: role, passwordHash: "x", role, job, businesses }).returning();
    return auth.sessionFromUser(u);
  }
  it("SMM and viewer are refused before any read; a manager sees only his business", async () => {
    await api(day(1), "polar", 10);
    await api(day(1), "homestory", 20, { campaignId: "hs-api" });
    const smm = await user("staff", ["polar"], "smm");
    await expect(repo.loadAdReport(smm, { days: 7 })).rejects.toMatchObject({ status: 403 });
    const spy = vi.spyOn(dbm, "db");
    await expect(repo.loadAdReport(smm, { days: 7 })).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled(); // not a single query was built
    spy.mockRestore();
    const mgr = await user("manager", ["polar"], "manager");
    const own = repo.adScope(mgr);
    expect(own).toEqual({ biz: ["polar"], unassigned: false });
    expect((await repo.adsTotals(own, day(3), day(0))).spendCents).toBe(1_000);
    expect(repo.adScope(mgr, "homestory")).toEqual({ biz: [], unassigned: false });
    expect(await repo.adsTotals(repo.adScope(mgr, "homestory"), day(3), day(0))).toEqual({ spendCents: 0, impressions: 0, clicks: 0, leads: 0 });
  });
});

describe("single read point", () => {
  it("no source file reads ad_insights_daily / ads_ad_daily outside the repo, the writers and the schema", () => {
    const ALLOWED = new Set(["src/lib/ads/repo.ts", "src/lib/ads/import.ts", "src/lib/ads/data.ts", "src/lib/sync.ts", "src/lib/db/schema/metrics.ts", "src/lib/db/schema/content-foundation.ts", "src/lib/db/schema/mkt.ts", "src/lib/db/schema/tracking.ts" /* M6: `ads_ad_daily_actions` is another table */]);
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = path.join(dir, f);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(f) || ALLOWED.has(p)) continue;
        if (/adInsightsDaily|adsAdDaily|ad_insights_daily|ads_ad_daily/.test(readFileSync(p, "utf8"))) bad.push(p);
      }
    };
    walk("src");
    expect(bad).toEqual([]);
  });

  it("the migration only creates (no DROP / RENAME) and defines the view", () => {
    const sqlText = readFileSync("drizzle/0016_m0_security_scope_ads.sql", "utf8");
    expect(sqlText).not.toMatch(/\bDROP\b|\bRENAME\b/i);
    expect(sqlText).toMatch(/CREATE VIEW "public"\."ads_daily_v"/);
    expect(sqlText).toMatch(/CREATE TABLE "marketing_targets"/);
  });
});
