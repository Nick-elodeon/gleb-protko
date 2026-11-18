/**
 * Приёмка M4 (critic P0-1, M0-8): the protection does not depend on one worker. A killed worker → the WEB watchdog alerts the owner within
 * 10 minutes; a silent protection (heartbeat > 1 h) or a failing round → a critical message from the web process; back to normal → resolved.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), HE: typeof import("@/lib/ads/protect/health"), WH: typeof import("@/lib/ops/worker-health"), KV: typeof import("@/lib/ads/protect/kv"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const MIN = 60_000;
const ops = () => D().select().from(dbm.schema.notifications).where(and(eq(dbm.schema.notifications.kind, "ops_alert"), eq(dbm.schema.notifications.userId, OWNER)));

beforeAll(async () => { dbm = await import("@/lib/db"); HE = await import("@/lib/ads/protect/health"); WH = await import("@/lib/ops/worker-health"); KV = await import("@/lib/ads/protect/kv"); F = await import("@/lib/auth/flags"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); F.clearFeatureFlagCache();
  await D().insert(dbm.schema.users).values({ id: OWNER, email: "o@test.local", name: "Owner", passwordHash: "x", role: "owner", job: "owner" });
});

describe("killed worker", () => {
  it("heartbeat silent 6 min → the web watchdog alerts the owner (≤ 10 min: stale after 5, checked every 2)", async () => {
    const t0 = new Date("2026-11-17T10:00:00Z");
    await WH.writeHeartbeat({ pid: 1 }, t0);
    expect((await WH.checkWorkerAndAlert(new Date(t0.getTime() + 4 * MIN), 3_600_000)).alerted).toBe(0);
    const r = await WH.checkWorkerAndAlert(new Date(t0.getTime() + 6 * MIN), 3_600_000);
    expect(r.health.status).toBe("stale");
    expect(r.alerted).toBe(1);
    expect((await ops())[0].title).toMatch(/молчит/);
  });
});

describe("silent protection", () => {
  it("pure verdict: off / never / ok / failing / silent", () => {
    const now = new Date("2026-11-17T10:00:00Z");
    expect(HE.judgeProtect(false, null, now).status).toBe("off");
    expect(HE.judgeProtect(true, null, now).status).toBe("never");
    expect(HE.judgeProtect(true, { at: new Date(now.getTime() - 20 * MIN).toISOString(), ok: true, businesses: {} }, now).status).toBe("ok");
    expect(HE.judgeProtect(true, { at: new Date(now.getTime() - 20 * MIN).toISOString(), ok: false, error: "boom", businesses: {} }, now).status).toBe("failing");
    expect(HE.judgeProtect(true, { at: new Date(now.getTime() - 61 * MIN).toISOString(), ok: true, businesses: {} }, now)).toMatchObject({ status: "silent", ageMin: 61 });
  });
  it("a heartbeat older than 1 h → one critical message from the web process; fresh again → resolved", async () => {
    await F.setFeatureFlag("ads.protection", true);
    const t0 = new Date();
    await KV.writeKv("ads.protect.heartbeat", { at: new Date(t0.getTime() - 70 * MIN).toISOString(), ok: true, businesses: {} });
    const r = await HE.checkProtectAndAlert(t0, 5 * 3_600_000);
    expect(r.health.status).toBe("silent");
    expect(r.alerted).toBe(1);
    expect(await HE.checkProtectAndAlert(new Date(t0.getTime() + 2 * MIN), 5 * 3_600_000)).toMatchObject({ alerted: 0 }); // one per outage
    expect((await ops()).filter((n) => n.entityId === "protect")).toHaveLength(1);
    await KV.writeKv("ads.protect.heartbeat", { at: t0.toISOString(), ok: true, businesses: {} });
    const back = await HE.checkProtectAndAlert(new Date(t0.getTime() + 3 * MIN), 5 * 3_600_000);
    expect(back.resolved).toBe(1);
  });
  it("protection off → no alert; never ran on a young web process → no alert yet", async () => {
    expect((await HE.checkProtectAndAlert(new Date(), 5 * 3_600_000)).alerted).toBe(0);
    await F.setFeatureFlag("ads.protection", true);
    expect((await HE.checkProtectAndAlert(new Date(), 10 * MIN)).alerted).toBe(0);
    expect((await HE.checkProtectAndAlert(new Date(), 2 * 3_600_000)).alerted).toBe(1);
  });
});
