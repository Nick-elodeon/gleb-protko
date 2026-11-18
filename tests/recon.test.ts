/** M6-6: spend reconciliation — tolerances 0.5 % (R1) / 1 % (R2), R6 spend without a business (owner only on screen). */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let R: typeof import("@/lib/tracking/recon");
beforeAll(async () => { dbm = await import("@/lib/db"); R = await import("@/lib/tracking/recon"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

const stat = (o: { level: "ad" | "campaign"; business: "polar" | "homestory" | null; id: string; cents: number; account?: string }) => dbm.db().execute(sql`
  insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency)
  values ('meta', ${o.account ?? "act_1"}, ${o.level}, ${o.id}, 'c1', ${o.business}, '2026-11-17', 'api', ${o.cents}, 'EUR')`);

describe("tolerances (pure)", () => {
  it("R1 0.5 %: 1000 vs 1005 ok, 1000 vs 1010 warn, far off → fail; R2 1 %", () => {
    expect(R.reconStatus(100000, 100500, R.TOLERANCE.R1)).toMatchObject({ status: "ok", diffPct: 0.5 });
    expect(R.reconStatus(100000, 101000, R.TOLERANCE.R1).status).toBe("warn");
    expect(R.reconStatus(100000, 110000, R.TOLERANCE.R1).status).toBe("fail");
    expect(R.reconStatus(100000, 100900, R.TOLERANCE.R2).status).toBe("ok");
    expect(R.reconStatus(100000, 101500, R.TOLERANCE.R2).status).toBe("warn");
    expect(R.reconStatus(0, 0, 1)).toMatchObject({ status: "ok", diffPct: 0 });
  });
});

describe("runRecon", () => {
  it("R1 compares ad level with campaign level; R6 flags spend without a business; the business view hides R6", async () => {
    await stat({ level: "ad", business: "polar", id: "a1", cents: 5000 });
    await stat({ level: "ad", business: "polar", id: "a2", cents: 5000 });
    await stat({ level: "campaign", business: "polar", id: "c1", cents: 10100 });
    await stat({ level: "ad", business: null, id: "a3", cents: 700, account: "act_2" });
    const r = await R.runRecon("2026-11-17");
    expect(r.problems).toBe(2);
    const rows = await dbm.db().select().from(dbm.schema.adsSpendRecon);
    expect(rows.find((x) => x.check === "R1")).toMatchObject({ aCents: 10000, bCents: 10100, status: "warn" });
    expect(rows.find((x) => x.check === "R6")).toMatchObject({ aCents: 700, status: "fail", business: null });
    expect((await R.loadRecon("polar", "2026-11-10", "2026-11-17")).map((x) => x.check)).toEqual(["R1"]);
    expect((await R.loadRecon("polar", "2026-11-10", "2026-11-17", true)).map((x) => x.check).sort()).toEqual(["R1", "R6"]);
    await R.runRecon("2026-11-17"); // idempotent
    expect(await dbm.db().select().from(dbm.schema.adsSpendRecon)).toHaveLength(2);
  });
});
