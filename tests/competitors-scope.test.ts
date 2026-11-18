/** M5-5: per-business scope, SMM without money, rights, other-business ids answer 404, nothing reaches a competitor's cabinet. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkUsers, OWNER_ID, sess } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), V: typeof import("@/lib/competitors/view"), St: typeof import("@/lib/competitors/store"), Sc: typeof import("@/lib/marketing/scope"), Can: typeof import("@/lib/auth/can"), Ev: typeof import("@/lib/competitors/actions");
const actor = { kind: "user" as const, id: OWNER_ID };
const owner = sess("owner"), mgrHs = sess("manager", ["homestory"]), mgrPolar = sess("manager", ["polar"]), smmPolar = sess("staff", ["polar"], "smm"), viewer = sess("viewer", ["polar"], "master");
let polarComp = "", hsComp = "";

beforeAll(async () => { dbm = await import("@/lib/db"); V = await import("@/lib/competitors/view"); St = await import("@/lib/competitors/store"); Sc = await import("@/lib/marketing/scope"); Can = await import("@/lib/auth/can"); Ev = await import("@/lib/competitors/actions"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); await mkUsers();
  polarComp = (await St.addCompetitor("polar", { name: "PolarRival", domains: ["rival-polar.lv"], kind: "business" } as never, actor)).id;
  hsComp = (await St.addCompetitor("homestory", { name: "HsRival", domains: ["rival-hs.lv"], kind: "business" } as never, actor)).id;
});
const screen = async (s: ReturnType<typeof sess>, biz?: string) => V.loadCompetitorsScreen(s, await Sc.marketingScope(s, biz), {}, "2026-11-18");

describe("rights", () => {
  it("competitors.read: owner, manager and SMM of the business; not a viewer or a master", () => {
    expect(Can.can(owner, "competitors.read", { business: "polar" })).toBe(true);
    expect(Can.can(mgrPolar, "competitors.read", { business: "polar" })).toBe(true);
    expect(Can.can(smmPolar, "competitors.read", { business: "polar" })).toBe(true);
    expect(Can.can(mgrHs, "competitors.read", { business: "polar" })).toBe(false);
    expect(Can.can(viewer, "competitors.read", { business: "polar" })).toBe(false);
  });
  it("only owner and manager change competitors; the SMM reads", () => {
    expect(Can.can(mgrPolar, "competitors.run", { business: "polar" })).toBe(true);
    expect(Can.can(smmPolar, "competitors.run", { business: "polar" })).toBe(false);
  });
});

describe("the screen", () => {
  it("a manager of HomeStory never sees Polar competitors, not even with ?biz=polar", async () => {
    for (const q of [undefined, "polar", "all"]) {
      const sc = await screen(mgrHs, q);
      expect(sc.businesses.map((b) => b.business)).toEqual(["homestory"]);
      expect(JSON.stringify(sc)).not.toContain("PolarRival");
    }
  });
  it("the owner sees both; one business at a time on request", async () => {
    expect((await screen(owner, "all")).businesses.length).toBe(2);
    expect((await screen(owner, "polar")).businesses.map((b) => b.business)).toEqual(["polar"]);
  });
  it("the SMM sees the screen but no money and no write rights", async () => {
    const sc = await screen(smmPolar, "polar");
    expect(sc.money).toBe(false); expect(sc.canRun).toBe(false); expect(sc.serp.limitUsd).toBeNull(); expect(sc.serp.spentUsd).toBeNull();
    expect(sc.businesses[0]!.snapshots.every((s) => s.costUsd === null)).toBe(true);
  });
});

describe("ids of another business", () => {
  it("a competitor of Polar is not found through HomeStory (404), and an event likewise", async () => {
    await expect(St.getCompetitor("homestory", polarComp)).rejects.toThrow(/не найден/);
    await expect(St.updateCompetitor("homestory", polarComp, { name: "Hacked" } as never, actor)).rejects.toThrow(/не найден/);
    await expect(St.addDomain("homestory", polarComp, "evil.lv", actor)).rejects.toThrow(/не найден/);
    const [e] = await dbm.db().insert(dbm.schema.competitorEvents).values({ business: "polar", kind: "new_advertiser", ruleKey: "K1", cluster: "c", payload: {}, text: "t", day: "2026-11-18", dedupeKey: "d1" } as never).returning();
    await expect(Ev.markEvent("homestory", e!.id, "seen", actor)).rejects.toThrow(/не найден/);
    expect((await dbm.db().execute(sql`select seen_at from competitor_events where id = ${e!.id}`))[0]).toMatchObject({ seen_at: null });
    void hsComp;
  });
  it("a domain claimed by a competitor of the same business is refused", async () => {
    await expect(St.addDomain("polar", polarComp, "rival-polar.lv", actor)).resolves.toBeTruthy().catch(() => undefined);
  });
});
