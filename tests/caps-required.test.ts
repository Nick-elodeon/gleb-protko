/** П7 / S5 (§8): без заданных потолков расходов включить изменения в рекламе нельзя; текст ясный; паузы и «Стоп всё» не блокируются. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, owner, author, forceFlag } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), C: typeof import("@/lib/ads/actions/caps"), ARM: typeof import("@/lib/ads/actions/arming"), F: typeof import("@/lib/auth/flags"), S: typeof import("@/lib/ads/actions/service");
const step = () => ({ ...owner(), stepUpUntil: Date.now() + 60_000 });
beforeAll(async () => { dbm = await import("@/lib/db"); C = await import("@/lib/ads/actions/caps"); ARM = await import("@/lib/ads/actions/arming"); F = await import("@/lib/auth/flags"); S = await import("@/lib/ads/actions/service"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });

describe("S5: the daily ceiling is required before ads.actions", () => {
  it("no ceilings: the owner's switch refuses with a clear text and the flag stays off", async () => {
    await setupActions({ flags: false, ceilingCents: null, mode: "off" });
    const err = await C.setAdsActionsEnabled(owner(), true).catch((e) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/Чтобы разрешить панели менять рекламу/);
    expect((err as Error).message).toMatch(/потолок в день/);
    expect((err as Error).message).toMatch(/Без этого включить нельзя/);
    expect((err as Error).message).toMatch(/Цели и бюджет/);
    F.clearFeatureFlagCache();
    expect((await F.loadFeatureFlags())["ads.actions"]).not.toBe(true);
  });
  it("only the owner may switch it", async () => {
    await setupActions({ flags: false, mode: "off" });
    await expect(C.setAdsActionsEnabled(author() as never, true)).rejects.toThrow(/только владелец/);
  });
  it("a daily ceiling without a real monthly budget is not enough (the default 700 € is an assumption)", async () => {
    await setupActions({ flags: false, ceilingCents: null, mode: "off" });
    for (const b of ["polar", "homestory"] as const) await dbm.db().insert(dbm.schema.marketingTargets).values({ business: b, metric: "budget", dailyCapCents: 5_000, validFrom: "2026-01-01" });
    const c = await C.capsStatus("polar");
    expect(c.ok).toBe(false); expect(c.missing).toEqual(["monthly"]);
    await expect(C.setAdsActionsEnabled(owner(), true)).rejects.toThrow(/бюджет на месяц/);
  });
  it("arming a cabinet (test / live) without ceilings is refused too, before any other check", async () => {
    const { server } = await setupActions({ flags: false, ceilingCents: null, mode: "off" });
    void server;
    const [a] = await dbm.db().select().from(dbm.schema.adAccounts);
    await expect(ARM.setMutationsMode(step(), a.id, "test")).rejects.toThrow(/Чтобы разрешить панели менять рекламу/);
  });
  it("with both ceilings set the switch turns on and off, and it is audited", async () => {
    await setupActions({ flags: false, mode: "off" });
    await C.setAdsActionsEnabled(owner(), true);
    F.clearFeatureFlagCache();
    expect((await F.loadFeatureFlags())["ads.actions"]).toBe(true);
    await C.setAdsActionsEnabled(owner(), false);
    F.clearFeatureFlagCache();
    expect((await F.loadFeatureFlags())["ads.actions"]).toBe(false);
    const log = await dbm.db().select().from(dbm.schema.auditLog);
    expect(log.filter((l) => l.entityType === "ads_actions_switch").length).toBe(2);
  });
  it("switching OFF never needs ceilings, and a pause is never blocked by missing ceilings", async () => {
    const { id } = await setupActions({ ceilingCents: null });
    await expect(C.setAdsActionsEnabled(owner(), false)).resolves.toEqual({ on: false });
    F.clearFeatureFlagCache();
    await forceFlag("ads.actions", true);
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    expect(p.approvalId).toBeTruthy();
  });
});
