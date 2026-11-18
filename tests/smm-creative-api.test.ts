/** P2-12 / M3-8: the creative analytics for SMM (flag `ads.smm_creative`) has no money fields; a master gets nothing. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { sess } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let AN: typeof import("@/lib/marketing/creative/analytics"), dbm: typeof import("@/lib/db");
beforeAll(async () => { AN = await import("@/lib/marketing/creative/analytics"); dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  await dbm.db().insert(dbm.schema.adsObjects).values({ platform: "meta", accountId: "act", level: "ad", externalId: "a1", business: "polar", name: "PRC_P-RIT_R15_HSC_OWN_RU_v1_2611", status: "ACTIVE" });
  await dbm.db().insert(dbm.schema.adsStatsDaily).values({ platform: "meta", accountId: "act", level: "ad", objectExternalId: "a1", campaignExternalId: "c1", business: "polar", date: "2026-11-15", source: "api", spendCents: 4321, impressions: 2000, clicks: 40 });
  const { syncNameLinks } = await import("@/lib/marketing/creative/links");
  await syncNameLinks("polar");
});

describe("SMM creative API", () => {
  it("owner sees money; SMM with the flag sees the same slices without euros; a master is refused", async () => {
    const owner = await AN.creativeView(sess("owner"), "polar", "2026-11-18");
    expect(owner.money).toBe(true);
    expect(owner.slices[0].spendCents).toBe(4321);
    const smm = { ...sess("staff", ["polar"], "smm"), features: { "ads.smm_creative": true } } as never;
    const v = await AN.creativeView(smm, "polar", "2026-11-18");
    expect(v.money).toBe(false);
    expect(JSON.stringify(v)).not.toContain("4321");
    expect(v.slices.length).toBeGreaterThan(0);
    await expect(AN.creativeView({ ...sess("staff", ["polar"], "smm"), features: {} } as never, "polar", "2026-11-18")).rejects.toThrow();
    await expect(AN.creativeView(sess("staff", ["polar"], "master" as never), "polar", "2026-11-18")).rejects.toThrow();
  });
});
