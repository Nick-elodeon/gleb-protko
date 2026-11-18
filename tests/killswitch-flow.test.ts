/**
 * M4-8 «Аварийный стоп и возобновление»: a non-owner stops only their business (no code, a reason); by default only the block of mutations,
 * «пауза всех» is a separate tick; «нераспределённые» only for the owner; a cabinet that does not answer → «Неизвестно», never repeated;
 * only the owner with a step-up releases (or the «Решение» `ads.emergency_stop` decided by the owner / the delegate — never a manager);
 * the resume brings back ONLY the campaigns that worked before the stop.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, OBJECTS, owner, approver, hsManager, OWNER_ID, MGR_APPROVER, MGR_AUTHOR } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), KS: typeof import("@/lib/ads/killswitch"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const OBJS = [...OBJECTS, { id: "c3", level: "campaign" as const, status: "ACTIVE", daily_budget: "1000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" }, { id: "c4", level: "campaign" as const, status: "PAUSED", daily_budget: "1000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" }];
const stepped = () => ({ ...owner(), stepUpUntil: Date.now() + 60_000 });
const posts = (s: { posts: () => { path: string; params: Record<string, string> }[] }, status: string) => s.posts().filter((p) => p.params.status === status).map((p) => p.path).sort();

beforeAll(async () => { dbm = await import("@/lib/db"); KS = await import("@/lib/ads/killswitch"); http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("set", () => {
  it("a manager stops only their business, without a code; «нераспределённые» only for the owner", async () => {
    await setupActions({ objects: OBJS });
    await expect(KS.emergencyStop(approver(), { scopes: ["homestory"], reason: "атака" })).rejects.toThrow(/свой бизнес/);
    await expect(KS.emergencyStop(approver(), { scopes: ["_unassigned"], reason: "атака" })).rejects.toThrow(/владелец/);
    await expect(KS.emergencyStop(approver(), { scopes: ["polar"], reason: "" })).rejects.toThrow(/причину/);
    expect(KS.stopScopes(owner())).toEqual(["polar", "homestory", "_unassigned"]);
    expect(KS.stopScopes(approver())).toEqual(["polar"]);
    await KS.emergencyStop(approver(), { scopes: ["polar"], reason: "странные клики" });
    expect(await KS.isStopped("polar")).toBe(true);
    expect(await KS.isStopped("homestory")).toBe(false);
  });
  it("by default only the block of mutations: nothing is paused", async () => {
    const { server } = await setupActions({ objects: OBJS });
    const r = await KS.emergencyStop(approver(), { scopes: ["polar"], reason: "атака" });
    expect(r.paused).toBe(0);
    expect(server.posts()).toHaveLength(0);
    expect(r.event.activeBefore.map((c) => c.externalId).sort()).toEqual(["c1", "c3"]);
  });
  it("«пауза всех» pauses the campaigns of the chosen business only; a silent cabinet → «Неизвестно», no repeat", async () => {
    const { server } = await setupActions({ objects: OBJS });
    server.failNextWrite("timeout");
    const r = await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака", pauseAll: true });
    expect(r.unknown).toBe(1);
    expect(r.paused).toBe(1);
    const res = Object.values(r.event.results);
    expect(res.find((x) => x.status === "unknown")!.message).toMatch(/Неизвестно: проверьте в кабинете/);
    // c2 (HomeStory) untouched; the failed call is not repeated
    expect(server.posts().every((p) => p.path !== "c2")).toBe(true);
    expect(server.posts()).toHaveLength(2);
    const summary = await KS.stopSummary(owner());
    expect(summary.find((x) => x.scope === "polar")).toMatchObject({ on: true, reason: "атака" });
  });
});

describe("release and resume", () => {
  it("only the owner with a fresh step-up; only the campaigns that worked before the stop", async () => {
    const { server, id } = await setupActions({ objects: OBJS });
    await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака", pauseAll: true });
    expect(posts(server, "PAUSED")).toEqual(["c1", "c3"]);
    const cand = await KS.resumeCandidates("polar");
    expect(cand.rows.map((r) => r.externalId).sort()).toEqual(["c1", "c3"]); // c4 was paused before: not offered
    expect(cand.rows.every((r) => r.checked)).toBe(true);
    await expect(KS.ownerResume(approver(), "polar", [id("c1")])).rejects.toThrow(/владелец/);
    await expect(KS.ownerResume(owner(), "polar", [id("c1")])).rejects.toThrow(/владелец/);
    await expect(KS.ownerResume(stepped(), "polar", [id("c4")])).rejects.toThrow(/работали до стопа/);
    expect(await KS.isStopped("polar")).toBe(true);
    const r = await KS.ownerResume(stepped(), "polar", [id("c1"), id("c3")]);
    expect(Object.values(r.results).map((x) => x.status)).toEqual(["ok", "ok"]);
    expect(posts(server, "ACTIVE")).toEqual(["c1", "c3"]);
    expect(await KS.isStopped("polar")).toBe(false);
    expect(r.event!.releasedAt).not.toBeNull();
  });
  it("resume: a silent cabinet → «Неизвестно», never repeated", async () => {
    const { server, id } = await setupActions({ objects: OBJS });
    await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака", pauseAll: true });
    server.failNextWrite("timeout");
    const r = await KS.ownerResume(stepped(), "polar", [id("c1"), id("c3")]);
    const st = Object.values(r.results).map((x) => x.status).sort();
    expect(st).toEqual(["ok", "unknown"]);
    expect(server.posts().filter((p) => p.params.status === "ACTIVE")).toHaveLength(2); // one each, no retry
  });
  it("the delegate path: a manager asks; a manager cannot decide; the owner decides → released and resumed", async () => {
    const { server, id } = await setupActions({ objects: OBJS });
    await KS.emergencyStop(approver(), { scopes: ["polar"], reason: "атака", pauseAll: true });
    const apId = await KS.requestRelease(approver(), "polar", [id("c1")]);
    const { decide } = await import("@/lib/approvals/service");
    await expect(decide({ userId: MGR_AUTHOR }, apId, "approve")).rejects.toThrow();
    await expect(decide({ userId: MGR_APPROVER }, apId, "approve")).rejects.toThrow();
    const r = await decide({ userId: OWNER_ID }, apId, "approve");
    expect(r.settled).toBe("done");
    expect(posts(server, "ACTIVE")).toEqual(["c1"]); // only what was asked; c3 stays paused
    expect(await KS.isStopped("polar")).toBe(false);
  });
  it("a HomeStory manager cannot ask to release Polar", async () => {
    const { id } = await setupActions({ objects: OBJS });
    await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака" });
    await expect(KS.requestRelease(hsManager(), "polar", [id("c1")])).rejects.toThrow(/этого бизнеса/);
  });
  it("while stopped only pauses reach the cabinet (assertAdsMutable)", async () => {
    await setupActions({ objects: OBJS });
    await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака" });
    const { assertAdsMutable } = await import("@/lib/ads/actions/killswitch");
    await expect(assertAdsMutable("polar", "resume")).rejects.toThrow(/стоп/);
    await expect(assertAdsMutable("polar", "ip_exclude")).rejects.toThrow(/стоп/);
    await assertAdsMutable("polar", "pause");
  });
  it("the journal shows the stop event", async () => {
    await setupActions({ objects: OBJS });
    await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака" });
    const [e] = await D().select().from(dbm.schema.adsStopEvents).where(eq(dbm.schema.adsStopEvents.setBy, OWNER_ID));
    expect(e.reason).toBe("атака");
  });
});
