/**
 * M1 review (docs/council/mkt/14-m1-review.md), money side: a rebind expires the open cards of the moved campaigns; a matter without
 * a business reaches only the owner; manual spend is Google-only; closed months are frozen for the sync (unit part).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];
const OWNER = "00000000-0000-4000-8000-0000000000a1", MGR = "00000000-0000-4000-8000-0000000000b1";

beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  await D().insert(dbm.schema.users).values([
    { id: OWNER, email: "o@t", name: "Owner", passwordHash: "x", role: "owner", job: "owner" },
    { id: MGR, email: "m@t", name: "Mgr", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar", "homestory"] },
  ]);
});

describe("rebind expires the open cards of the moved campaigns", () => {
  it("cards on the campaign and on its ads go to `expired`; cards of other campaigns stay", async () => {
    const B = await import("@/lib/ads/binding");
    await D().execute(sql`insert into ad_accounts (platform, external_id, name, default_business, sync_enabled) values ('meta', 'act_1', 'a', 'polar', true)`);
    await D().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, binding_source, name) values
      ('meta', 'act_1', 'campaign', 'c9', 'c9', 'polar', 'account', 'Old one'), ('meta', 'act_1', 'ad', 'ad9', 'c9', 'polar', 'account', 'ad'),
      ('meta', 'act_1', 'campaign', 'c5', 'c5', 'polar', 'account', 'Stays')`);
    const card = (obj: string, key: string) => sql`insert into marketing_cards (business, rule_key, object_external_id, object_name, title, evidence, proposal, dedupe_key, shown_on, expires_at)
      values ('polar', 'G2', ${obj}, ${obj}, 't', '{}'::jsonb, '{}'::jsonb, ${key}, current_date, now() + interval '3 days')`;
    await D().execute(card("c9", "k1")); await D().execute(card("ad9", "k2")); await D().execute(card("c5", "k3"));
    await B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: { kind: "user", id: OWNER } });
    const st = await rows<{ object_external_id: string; status: string; dismiss_reason: string | null }>(sql`select object_external_id, status, dismiss_reason from marketing_cards order by object_external_id`);
    expect(st).toEqual([
      { object_external_id: "ad9", status: "expired", dismiss_reason: "rebind" },
      { object_external_id: "c5", status: "active", dismiss_reason: null },
      { object_external_id: "c9", status: "expired", dismiss_reason: "rebind" },
    ]);
  });
});

describe("notifications without a business", () => {
  it("only the owner, never a manager (even of both businesses)", async () => {
    const send = await import("@/lib/marketing/notify/send");
    expect((await send.recipientsFor(null, "mkt_attention")).map((u) => u.id)).toEqual([OWNER]);
    expect((await send.recipientsFor("polar", "mkt_attention")).map((u) => u.id).sort()).toEqual([OWNER, MGR].sort());
  });
});

describe("manual spend", () => {
  it("only Google can be entered (Meta comes from the cabinet; a manual Meta row would be ignored or doubled)", async () => {
    const ms = await import("@/lib/marketing/manual-spend");
    const { sess } = await import("./meta-setup");
    await expect(ms.saveManualSpend(sess("owner"), { business: "polar", platform: "meta", periodFrom: "2026-11-01", periodTo: "2026-11-07", spendCents: 1000 }, "2026-11-18")).rejects.toMatchObject({ httpStatus: 422 });
    await expect(ms.saveManualSpend(sess("owner"), { business: "polar", platform: "google", periodFrom: "2026-11-01", periodTo: "2026-11-07", spendCents: 1000 }, "2026-11-18")).resolves.toMatchObject({ spendCents: 1000 });
  });
});

describe("closed months are frozen for the sync", () => {
  it("openMonths drops the rows of closed periods only", async () => {
    const { openMonths } = await import("@/lib/ads/sync/run");
    const r = [{ date: "2026-10-31" }, { date: "2026-11-01" }, { date: "2026-11-17" }];
    expect(openMonths(r, ["2026-10"])).toEqual([{ date: "2026-11-01" }, { date: "2026-11-17" }]);
    expect(openMonths(r, [])).toEqual(r);
  });
});
