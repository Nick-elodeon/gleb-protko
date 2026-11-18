/**
 * M3-11 «Намеренное состояние» (critic P1-1): one term, priority human > stop > protect, a return only without later actions and with
 * the stop off; the stop cancels pending returns and they never fire in a batch after it is released; a manual change in the cabinet
 * stops a return and asks a person.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, author, approver, owner, OWNER_ID } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/actions/service"), X: typeof import("@/lib/ads/actions/executor"), IN: typeof import("@/lib/ads/actions/intent"), K: typeof import("@/lib/ads/actions/killswitch"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const H = 3_600_000;

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/actions/service"); X = await import("@/lib/ads/actions/executor"); IN = await import("@/lib/ads/actions/intent");
  K = await import("@/lib/ads/actions/killswitch"); AP = await import("@/lib/approvals/service"); http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

async function autopause(ext: string, at: Date, hours = 4) {
  const [obj] = await D().select().from(dbm.schema.adsObjects).where(eq(dbm.schema.adsObjects.externalId, ext));
  const a = await X.systemAction({ obj, kind: "pause", initiator: "protect", revertAt: new Date(at.getTime() + hours * H), origin: `alert:${ext}:${at.getTime()}`, now: at });
  const r = await X.executeAction(a.id, { now: at });
  expect(r.status).toBe("ok");
  return a;
}
const resumes = (server: { posts: () => { params: Record<string, string> }[] }) => server.posts().filter((p) => p.params.status === "ACTIVE");

describe("intended state", () => {
  it("«Пауза до утра» after an autopause is NOT resumed at the autopause term; it returns at its own term", async () => {
    const { server, id } = await setupActions();
    const t0 = new Date();
    await autopause("s1", t0, 4);
    expect((await D().select().from(dbm.schema.adsIntendedState))[0]).toMatchObject({ source: "protect", state: "active" });
    // an hour later the manager: «Пауза до утра» (16 h) → approved by the owner
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause", untilHours: 16 });
    expect(p.plan.warnings.join()).toMatch(/закрепит паузу/);
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(server.posts().filter((x) => x.params.status === "PAUSED")).toHaveLength(1); // the second pause needed no call
    const states = await D().select().from(dbm.schema.adsIntendedState);
    expect(states.find((s) => s.source === "protect")!.state).toBe("superseded");
    // the autopause term passes: nothing resumes
    const r1 = await IN.runDueReturns(new Date(t0.getTime() + 4 * H + 60_000));
    expect(r1).toHaveLength(0);
    expect(resumes(server)).toHaveLength(0);
    // morning: the human's own term → one resume
    const r2 = await IN.runDueReturns(new Date(Date.now() + 16 * H + 60_000));
    expect(r2.map((r) => r.result)).toEqual(["returned"]);
    expect(resumes(server)).toHaveLength(1);
    // a second sweep cannot send it again (key `return:<intent>`)
    expect(await IN.runDueReturns(new Date(Date.now() + 17 * H))).toHaveLength(0);
    expect(resumes(server)).toHaveLength(1);
  });

  it("an autopause returns by itself when nothing else happened (protect, one term)", async () => {
    const { server } = await setupActions();
    const t0 = new Date();
    await autopause("s1", t0, 4);
    expect(await IN.runDueReturns(new Date(t0.getTime() + 3 * H))).toHaveLength(0);
    const r = await IN.runDueReturns(new Date(t0.getTime() + 4 * H + 1));
    expect(r[0].result).toBe("returned");
    expect(resumes(server)).toHaveLength(1);
  });

  it("an action on the PARENT after the autopause → no return", async () => {
    const { server, id } = await setupActions();
    const t0 = new Date();
    await autopause("s1", t0, 4);
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 1800 });
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    const r = await IN.runDueReturns(new Date(t0.getTime() + 5 * H));
    expect(r[0].result).toBe("superseded");
    expect(resumes(server)).toHaveLength(0);
  });

  it("the kill switch cancels pending returns; after it is released they do not fire in a batch", async () => {
    const { server } = await setupActions();
    const t0 = new Date();
    await autopause("s1", t0, 4);
    await autopause("a1", t0, 4);
    const res = await K.setKillSwitch(approver(), "polar", "подозрение на скликивание", t0);
    expect(res.cancelledReturns).toBe(2);
    await K.releaseKillSwitch({ ...owner(), stepUpUntil: Date.now() + 60_000 }, "polar");
    expect(await IN.runDueReturns(new Date(t0.getTime() + 5 * H))).toHaveLength(0);
    expect(resumes(server)).toHaveLength(0);
  });

  it("the object changed in the cabinet after our pause → no return, a person is asked", async () => {
    const { server } = await setupActions();
    const t0 = new Date();
    await autopause("s1", t0, 4);
    server.edit("s1", { targeting: { geo_locations: { countries: ["LV", "EE"] } } });
    const r = await IN.runDueReturns(new Date(t0.getTime() + 4 * H + 1));
    expect(r[0].result).toBe("changed_outside");
    expect(resumes(server)).toHaveLength(0);
    const [it] = await D().select().from(dbm.schema.adsIntendedState);
    expect(it.state).toBe("asked");
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_attention"));
    expect(n.length).toBeGreaterThan(0);
  });

  it("«Оставить на паузе» turns an autopause into the person's pause: no return", async () => {
    const { server } = await setupActions();
    const t0 = new Date();
    await autopause("s1", t0, 4);
    const [it] = await D().select().from(dbm.schema.adsIntendedState);
    expect(await IN.keepPaused(it.id, OWNER_ID)).toBe(true);
    expect(await IN.runDueReturns(new Date(t0.getTime() + 5 * H))).toHaveLength(0);
    expect(resumes(server)).toHaveLength(0);
  });

  it("priority: protect does not override a fresh human intent", () => {
    const now = new Date();
    expect(IN.mayOverride("protect", [{ source: "human", createdAt: new Date(now.getTime() - H) }], now)).toBe(false);
    expect(IN.mayOverride("protect", [{ source: "human", createdAt: new Date(now.getTime() - 25 * H) }], now)).toBe(true);
    expect(IN.mayOverride("human", [{ source: "stop", createdAt: now }], now)).toBe(true);
    expect(IN.mayOverride("protect", [{ source: "stop", createdAt: now }], now)).toBe(false);
  });
});
