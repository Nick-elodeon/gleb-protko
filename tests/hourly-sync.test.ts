/**
 * M4-1 «Часовые данные»: Meta `hourly_stats_aggregated_by_advertiser_time_zone` and Google `segments.hour` through fake APIs (no network),
 * stored idempotently per campaign × hour, only while the protection is on; kept 14 days.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { useMeta, connectedCabinets } from "./meta-setup";
import { fakeGoogle, CUSTOMER } from "./fixtures/google/fake";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), F: typeof import("@/lib/auth/flags"), http: typeof import("@/lib/integrations/http"), HR: typeof import("@/lib/ads/protect/hourly");
const D = () => dbm.db();
const NOW = new Date("2026-11-17T13:30:00Z");

beforeAll(async () => { dbm = await import("@/lib/db"); F = await import("@/lib/auth/flags"); http = await import("@/lib/integrations/http"); HR = await import("@/lib/ads/protect/hourly"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); http.setIntegrationFetch(null); });

const metaHourly = (date: string) => Array.from({ length: 3 }, (_, h) => ({ campaign_id: "c1", date_start: date, account_currency: "EUR", spend: "1.50", impressions: "40", clicks: String(h + 1), hourly_stats_aggregated_by_advertiser_time_zone: `${String(h + 9).padStart(2, "0")}:00:00 - ${String(h + 9).padStart(2, "0")}:59:59` }));

describe("Meta hourly", () => {
  it("off while the protection is off; on → rows per campaign × hour, a second run overwrites (idempotent)", async () => {
    let calls = 0;
    await useMeta({ insights: (_a, _l, from, _to, c) => { if (!c.params.breakdowns) return []; calls++; expect(c.params.breakdowns).toBe("hourly_stats_aggregated_by_advertiser_time_zone"); return [...metaHourly(from), ...metaHourly("2026-11-17")]; } });
    await connectedCabinets();
    const { runMetaSync } = await import("@/lib/ads/sync");
    const off = await runMetaSync("hourly", "act_111", { now: NOW, force: true });
    expect(off[0].skipped).toBe("protection_off");
    expect(calls).toBe(0);
    await F.setFeatureFlag("ads.protection", true);
    const r = await runMetaSync("hourly", "act_111", { now: NOW, force: true });
    expect(r[0].ok).toBe(true);
    const rows = await D().select().from(dbm.schema.adsStatsHourly);
    expect(rows).toHaveLength(6);
    expect(rows.find((x) => x.date === "2026-11-17" && x.hour === 11)).toMatchObject({ clicks: 3, spendCents: 150, campaignExternalId: "c1", platform: "meta" });
    await runMetaSync("hourly", "act_111", { now: NOW, force: true });
    expect(await D().select().from(dbm.schema.adsStatsHourly)).toHaveLength(6);
  });
});

describe("Google hourly", () => {
  it("`segments.hour` with invalid clicks; a refused combination is asked again without it", async () => {
    let first = true;
    const g = fakeGoogle({ gaql: (_c, q) => {
      if (!/segments\.hour/.test(q)) return undefined;
      if (/invalid_clicks/.test(q) && first) { first = false; return { status: 400, body: { error: { code: 400, status: "INVALID_ARGUMENT", message: "bad", details: [{ errors: [{ errorCode: { queryError: "PROHIBITED_METRIC_COMBINATION" }, message: "x" }] }] } } }; }
      return [{ campaign: { id: "901" }, segments: { date: "2026-11-17", hour: 2 }, metrics: { costMicros: "1230000", impressions: "10", clicks: "4", conversions: 0 } }];
    } });
    http.setIntegrationFetch(g.fetch);
    const { googleProvider } = await import("@/lib/ads/providers/google");
    const { GoogleOps } = await import("@/lib/ads/providers/google-api");
    const rows = await googleProvider.fetchHourly!({ token: "t", account: { externalId: CUSTOMER, currency: "EUR", timezone: "Europe/Riga" }, throttle: new GoogleOps({ sleep: async () => undefined }) }, { from: "2026-11-16", to: "2026-11-17" });
    expect(rows).toEqual([{ campaignExternalId: "901", date: "2026-11-17", hour: 2, currency: "EUR", spendCents: 123, impressions: 10, clicks: 4, conversions: 0, invalidClicks: null }]);
    expect(await HR.storeHourly({ platform: "google", externalId: CUSTOMER }, rows, new Map([["901", "polar"]]), NOW)).toBe(1);
  });
});

describe("retention", () => {
  it("rows older than 14 days are deleted", async () => {
    await D().insert(dbm.schema.adsStatsHourly).values([
      { platform: "meta", accountId: "a", campaignExternalId: "c", date: "2026-11-01", hour: 1 },
      { platform: "meta", accountId: "a", campaignExternalId: "c", date: "2026-11-10", hour: 1 },
    ]);
    expect(await HR.pruneHourly(NOW)).toBe(1);
    expect(await D().select().from(dbm.schema.adsStatsHourly)).toHaveLength(1);
  });
});
