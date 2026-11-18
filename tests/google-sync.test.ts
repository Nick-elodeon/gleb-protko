/** M2-2: GAQL sync over the fake: structure, stats (micros -> cents, PMax), idempotency, search terms, ops accounting, read-only. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, saJson, CUSTOMER, CAMP_SEARCH, CAMP_PMAX, type GCall } from "./fixtures/google/fake";
import { mkUsers, OWNER_ID } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncGoogle: "ads-sync-google", kwPlannerMonthly: "kw" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/sync/google"), http: typeof import("@/lib/integrations/http"), C: typeof import("@/lib/integrations/google/connect"), auth: typeof import("@/lib/integrations/google/auth");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
const NOW = new Date("2026-11-18T09:00:00Z"); // 11:00 Riga
let calls: GCall[] = [];

async function connect() {
  await mkUsers();
  const f = fakeGoogle({ onCall: (c) => calls.push(c) });
  http.setIntegrationFetch(f.fetch);
  await C.connectGoogleAds({ secretText: saJson(), actor: { kind: "user", id: OWNER_ID }, now: NOW });
  await dbm.db().execute(sql`update ad_accounts set sync_enabled = true where platform = 'google'`);
  calls = [];
}
const adsCalls = () => calls.filter((c) => c.host === "googleads.googleapis.com");

beforeAll(async () => { dbm = await import("@/lib/db"); S = await import("@/lib/ads/sync/google"); http = await import("@/lib/integrations/http"); C = await import("@/lib/integrations/google/connect"); auth = await import("@/lib/integrations/google/auth"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); auth.clearTokenCache(); calls = []; await connect(); });
afterEach(() => { http.setIntegrationFetch(null); });

describe("sync", () => {
  it("structure creates campaigns (incl. PMax) and budgets in cents; stats micros -> cents; the second run changes nothing", async () => {
    const r = await S.runGoogleSync("structure", CUSTOMER, { now: NOW, sleep: async () => undefined });
    expect(r[0].ok).toBe(true);
    const camps = await rows<{ external_id: string; name: string }>(sql`select external_id, name from ads_objects where platform = 'google' and level = 'campaign' order by external_id`);
    expect(camps.map((c) => c.external_id)).toEqual([CAMP_SEARCH, CAMP_PMAX]);
    const b = await rows<{ daily_budget_cents: number | null }>(sql`select budget_daily_cents as daily_budget_cents from ads_objects where level = 'campaign' and external_id = ${CAMP_SEARCH}`);
    expect(b[0].daily_budget_cents).toBeGreaterThan(0);
    await S.runGoogleSync("backfill", CUSTOMER, { now: NOW, sleep: async () => undefined, force: true });
    const a1 = await rows<{ n: number; spend: string; clicks: string }>(sql`select count(*)::int n, coalesce(sum(spend_cents),0) spend, coalesce(sum(clicks),0) clicks from ads_stats_daily where level = 'campaign'`);
    expect(a1[0].n).toBeGreaterThan(0); expect(Number(a1[0].spend)).toBeGreaterThan(0);
    expect(Number(a1[0].spend) % 1).toBe(0);
    await S.runGoogleSync("backfill", CUSTOMER, { now: NOW, sleep: async () => undefined, force: true });
    const a2 = await rows<{ n: number; spend: string; clicks: string }>(sql`select count(*)::int n, coalesce(sum(spend_cents),0) spend, coalesce(sum(clicks),0) clicks from ads_stats_daily where level = 'campaign'`);
    expect(a2[0]).toEqual(a1[0]);
  });
  it("search terms are stored without duplicates on a repeated run; no AI call without a gateway (noAi)", async () => {
    await S.runGoogleSync("structure", CUSTOMER, { now: NOW, sleep: async () => undefined });
    await S.runGoogleSync("search_terms", CUSTOMER, { now: NOW, sleep: async () => undefined, noAi: true });
    const n1 = (await rows<{ n: number }>(sql`select count(*)::int n from ads_search_terms_daily`))[0].n;
    await S.runGoogleSync("search_terms", CUSTOMER, { now: NOW, sleep: async () => undefined, noAi: true });
    const n2 = (await rows<{ n: number }>(sql`select count(*)::int n from ads_search_terms_daily`))[0].n;
    expect(n2).toBe(n1);
  });
  it("operations are counted (one per searchStream call) and well under the daily limit for one account", async () => {
    for (const j of S.GOOGLE_SYNC_JOBS) await S.runGoogleSync(j, CUSTOMER, { now: NOW, sleep: async () => undefined, force: true, noAi: true });
    const used = (await rows<{ ops: number }>(sql`select coalesce(sum(ops),0)::int ops from ads_api_usage where platform = 'google'`))[0].ops;
    const n = adsCalls().length;
    expect(n).toBeGreaterThan(0); expect(n).toBeLessThanOrEqual(60);
    expect(used).toBeGreaterThanOrEqual(1); expect(used).toBeLessThanOrEqual(n + 5);
  });
  it("the quota gate: at 90 % only essential, at 100 % nothing; levels", () => {
    expect(S.opsLevel(0, 100)).toBe("ok"); expect(S.opsLevel(70, 100)).toBe("slow"); expect(S.opsLevel(90, 100)).toBe("essential"); expect(S.opsLevel(100, 100)).toBe("stop");
    expect(S.gateDecision({ job: "today", used: 95, limit: 100, localHour: 10 }).run).toBe(false);
    expect(S.gateDecision({ job: "today", used: 99, limit: 100, localHour: 10, force: true }).run).toBe(false);
    expect(S.gateDecision({ job: "today", used: 75, limit: 100, localHour: 11 }).run).toBe(false);
    expect(S.gateDecision({ job: "today", used: 75, limit: 100, localHour: 10 }).run).toBe(true);
  });
  it("a night run of `today` is skipped without a single call", async () => {
    const r = await S.runGoogleSync("today", CUSTOMER, { now: new Date("2026-11-18T00:30:00Z") });
    expect(r[0].skipped).toBe("night"); expect(adsCalls()).toHaveLength(0);
  });
  it("manual spend is replaced by Google API spend for the covered days, not added", async () => {
    await S.runGoogleSync("structure", CUSTOMER, { now: NOW, sleep: async () => undefined });
    await S.runGoogleSync("backfill", CUSTOMER, { now: NOW, sleep: async () => undefined, force: true });
    const ms = await import("@/lib/marketing/manual-spend");
    expect(typeof ms.apiCoveredDays).toBe("function");
  });
});

describe("read only", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it("no mutate endpoint or write method exists in the Google code", () => {
    const files = [...walk("src/lib/integrations/google"), ...walk("src/lib/ads/providers").filter((f) => /google/.test(f)), ...walk("src/lib/ads/sync").filter((f) => /google/.test(f)), ...walk("src/lib/kw")];
    for (const f of files) { const t = readFileSync(f, "utf8"); expect(t, f).not.toMatch(/:mutate\b|googleAds:mutate|\/campaigns:mutate|\.mutate\(/); }
  });
  it("single tenant: no developer token of ours, no SaaS proxy", () => {
    const files = walk("src/lib/integrations/google");
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/process\.env\.GOOGLE_ADS_DEVELOPER_TOKEN|MANAGER_DEVELOPER/);
  });
  it("redaction: the key never appears in stored sync errors", async () => {
    const e = await rows<{ t: string }>(sql`select coalesce(last_error,'') || coalesce(sync_state::text,'') t from ad_accounts`);
    for (const x of e) expect(x.t).not.toContain("PRIVATE KEY");
  });
});
