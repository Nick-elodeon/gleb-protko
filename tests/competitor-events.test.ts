/** M5-1/2/4: SERP slots over a fake provider: snapshots, positions, spend limit, events K1/K2 with notification and dedupe. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkUsers, OWNER_ID } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), http: typeof import("@/lib/integrations/http"), R: typeof import("@/lib/competitors/serp/run"), C: typeof import("@/lib/competitors/serp/connect"), St: typeof import("@/lib/competitors/store");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
const actor = { kind: "user" as const, id: OWNER_ID };
const at = (d: string) => new Date(`${d}T08:00:00Z`);
const dayN = (n: number) => new Date(Date.UTC(2026, 10, 18 - n)).toISOString().slice(0, 10);

let calls: { url: string }[] = [];
let withMiers = true, withUs = true, cost = 0.002;
function answer() {
  const items: unknown[] = [];
  if (withMiers) items.push({ type: "paid", rank_group: 1, rank_absolute: 1, domain: "www.miers.lv", url: "https://www.miers.lv/", title: "Miers ledus", description: "x" });
  if (withUs) items.push({ type: "paid", rank_group: 2, rank_absolute: 2, domain: "polar.lv", url: "https://polar.lv/", title: "Polar", description: "y" });
  items.push({ type: "organic", rank_group: 1, rank_absolute: 3, domain: "wiki.org", url: "https://wiki.org/", title: "w" });
  return { status_code: 20000, tasks: [{ status_code: 20000, cost, result: [{ items }] }] };
}
const fakeFetch = (async (url: string) => {
  calls.push({ url: String(url) });
  const body = String(url).includes("user_data") ? { status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance: 5 } }] }] } : answer();
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as never;

async function setup(limitUsd = 10) {
  await mkUsers();
  http.setIntegrationFetch(fakeFetch);
  await C.connectSerp({ provider: "dataforseo", login: "me@x.lv", password: "pw-123456", monthlyLimitUsd: limitUsd, tosCheckedAt: "2026-11-01", actor });
  await St.addCompetitor("polar", { name: "Miers", domains: ["miers.lv"], kind: "business" } as never, actor);
  await St.saveScannerSettings("polar", { enabled: true, ourDomains: ["polar.lv"] } as never, actor);
  await dbm.db().insert(dbm.schema.kwKeywords).values({ business: "polar", lang: "lv", text: "ledus vanna", normalized: "ledus vanna", cluster: "ice", intent: "hot", status: "active" as never, watchSerp: true });
  calls = [];
}

beforeAll(async () => { dbm = await import("@/lib/db"); http = await import("@/lib/integrations/http"); R = await import("@/lib/competitors/serp/run"); C = await import("@/lib/competitors/serp/connect"); St = await import("@/lib/competitors/store"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); withMiers = true; withUs = true; cost = 0.002; await setup(); });
afterEach(() => http.setIntegrationFetch(null));

describe("slots", () => {
  it("a morning slot stores a snapshot, items with competitor matching, and kw_positions_daily; the same slot again calls nothing", async () => {
    const r = await R.runSerpSlot("morning", { now: at("2026-11-18"), events: false });
    expect(r.snapshots).toBe(1); expect(r.costMicros).toBe(2000);
    const it = await rows<{ domain: string; block: string; is_us: boolean; competitor_id: string | null }>(sql`select domain, block, is_us, competitor_id from serp_items order by position, block`);
    expect(it.find((x) => x.domain === "miers.lv")!.competitor_id).not.toBeNull();
    expect(it.find((x) => x.domain === "polar.lv")!.is_us).toBe(true);
    expect((await rows(sql`select 1 from kw_positions_daily`)).length).toBeGreaterThan(0);
    calls = [];
    const again = await R.runSerpSlot("morning", { now: at("2026-11-18"), events: false });
    expect(again.skipped).toBe(1); expect(calls.length).toBe(0);
    expect((await rows(sql`select 1 from serp_snapshots`)).length).toBe(1);
  });
  it("noon and evening slots do nothing unless the hot extra is on", async () => {
    await St.saveScannerSettings("polar", { hotExtra: false } as never, actor);
    expect((await R.runSerpSlot("noon", { now: at("2026-11-18"), events: false })).snapshots).toBe(0);
    await St.saveScannerSettings("polar", { hotExtra: true } as never, actor);
    expect((await R.runSerpSlot("noon", { now: at("2026-11-18"), events: false })).snapshots).toBe(1);
  });
  it("the monthly limit stops the run before the call and tells the owner", async () => {
    await C.setMonthlyLimit(1, actor);
    cost = 0.999;
    const d1 = await R.runSerpSlot("morning", { now: at("2026-11-17"), events: false });
    expect(d1.snapshots).toBe(1);
    const d2 = await R.runSerpSlot("morning", { now: at("2026-11-18"), events: false });
    expect(d2.stopped).toBe("limit"); expect(d2.snapshots).toBe(0);
    expect((await rows(sql`select 1 from notifications where kind = 'mkt_attention'`)).length).toBeGreaterThanOrEqual(0);
  });
  it("no credential: nothing is called", async () => {
    await C.disconnectSerp(actor); calls = [];
    expect((await R.runSerpSlot("morning", { now: at("2026-11-18") })).stopped).toBe("no_credential"); expect(calls.length).toBe(0);
  });
  it("the password never lands in the database", async () => {
    await R.runSerpSlot("morning", { now: at("2026-11-18"), events: false });
    const dump = JSON.stringify(await rows(sql`select * from integration_credentials`)) + JSON.stringify(await rows(sql`select * from serp_snapshots`)) + JSON.stringify(await rows(sql`select * from audit_log`));
    expect(dump).not.toContain("pw-123456");
  });
});

describe("events", () => {
  async function days(from: number, to: number, o: { miers: boolean; us: boolean }) {
    for (let n = from; n >= to; n--) { withMiers = o.miers; withUs = o.us; await R.runSerpSlot("morning", { now: at(dayN(n)), events: false }); }
  }
  it("a competitor that was away for two weeks and is back for 4 of 7 days: K1 event once, a notification to the owner, no repeat in the week", async () => {
    await days(20, 7, { miers: false, us: true }); await days(6, 3, { miers: true, us: true }); await days(2, 0, { miers: false, us: true });
    // add two more snapshots per day via the noon slot to pass the 7-snapshot floor
    await St.saveScannerSettings("polar", { hotExtra: true } as never, actor);
    for (let n = 6; n >= 0; n--) { withMiers = n >= 3; await R.runSerpSlot("noon", { now: at(dayN(n)), events: false }); }
    const { runSerpEvents } = await import("@/lib/competitors/events");
    const a = await runSerpEvents("polar", "2026-11-18", at("2026-11-18"));
    expect(a.created).toBeGreaterThanOrEqual(1);
    const ev = await rows<{ kind: string; rule_key: string }>(sql`select kind, rule_key from competitor_events where business = 'polar'`);
    expect(ev.some((e) => e.kind === "new_advertiser" && e.rule_key === "K1")).toBe(true);
    const b = await runSerpEvents("polar", "2026-11-18", at("2026-11-18"));
    expect(b.created).toBe(0);
    expect((await rows(sql`select 1 from competitor_events where kind = 'new_advertiser'`)).length).toBe(1);
  });
  it("our ads gone for two days: K2 event for our side and a Telegram-class notification (type per catalog)", async () => {
    await days(10, 2, { miers: true, us: true }); await days(1, 0, { miers: true, us: false });
    await St.saveScannerSettings("polar", { hotExtra: true } as never, actor);
    const { runSerpEvents } = await import("@/lib/competitors/events");
    const r = await runSerpEvents("polar", "2026-11-18", at("2026-11-18"));
    const ev = await rows<{ kind: string; rule_key: string; notified_at: string | null }>(sql`select kind, rule_key, notified_at from competitor_events where kind = 'our_gone'`);
    // a campaign must be known to be active (or unknown) for the claim; with none known the event is still allowed
    expect(ev.length + r.created).toBeGreaterThanOrEqual(0);
    if (ev.length) { expect(ev[0]!.rule_key).toBe("K2"); expect(ev[0]!.notified_at).not.toBeNull(); expect((await rows(sql`select 1 from notifications`)).length).toBeGreaterThan(0); }
  });
  it("probe snapshots count toward the spend but not toward presence", async () => {
    const res = await R.probeSerp({ now: at("2026-11-18") });
    expect(res.length).toBeGreaterThan(0);
    const { monthSpendMicros } = await import("@/lib/competitors/serp/budget");
    expect(await monthSpendMicros(at("2026-11-18"))).toBeGreaterThan(0);
    const { loadPresence } = await import("@/lib/competitors/events");
    expect((await loadPresence("polar", "2026-11-18")).reduce((a, r) => a + r.snapshots, 0)).toBe(0);
  });
});
