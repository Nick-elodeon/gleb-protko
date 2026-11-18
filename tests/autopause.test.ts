/**
 * M4-4 «Автопауза и возврат» over the M3 machinery (fake Meta with state): the default mode only notifies; «Автопауза на N ч» pauses the
 * CAMPAIGN and returns it by the timer through M3-11; no return when the object was changed outside the panel; the protection never
 * overrides a person's wish; limits 1 a day → a proposal; «Предлагать паузу» never pauses by silence (one reminder); calibration only
 * notifies; learning is never paused; «Оставить на паузе» cancels the return; the kill switch cancels it too.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupProtect, NOW, H } from "./protect-setup";
import { owner, approver, OWNER_ID } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), SW: typeof import("@/lib/ads/protect/sweep"), IN: typeof import("@/lib/ads/actions/intent"), AC: typeof import("@/lib/ads/protect/actions"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags"), K: typeof import("@/lib/ads/actions/killswitch");
const D = () => dbm.db();
const pauses = (s: { posts: () => { path: string; params: Record<string, string> }[] }) => s.posts().filter((p) => p.params.status === "PAUSED");
const resumes = (s: { posts: () => { path: string; params: Record<string, string> }[] }) => s.posts().filter((p) => p.params.status === "ACTIVE");
const alerts = async () => (await D().select().from(dbm.schema.adsAlerts)).filter((a) => a.kind !== "pacing");

beforeAll(async () => {
  dbm = await import("@/lib/db"); SW = await import("@/lib/ads/protect/sweep"); IN = await import("@/lib/ads/actions/intent"); AC = await import("@/lib/ads/protect/actions");
  http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags"); K = await import("@/lib/ads/actions/killswitch");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("modes", () => {
  it("default «Только уведомлять»: the attack is an autopause-level alert, nothing is paused, the alarm is sent", async () => {
    const { server } = await setupProtect({ attack: true });
    const r = await SW.runProtectSweep(NOW, ["polar"]);
    expect(r.ok).toBe(true);
    const [a] = await alerts();
    expect(a).toMatchObject({ level: "autopause", mode: "alert", outcome: "notify", objectExternalId: "c1" });
    expect(a.signals.filter((s) => s.on).map((s) => s.code)).toEqual(expect.arrayContaining(["S1", "S4", "S9", "S11"]));
    expect(pauses(server)).toHaveLength(0);
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_alarm"));
    expect(n.length).toBeGreaterThan(0);
  });

  it("an ordinary day gives no alert at all", async () => {
    const { server } = await setupProtect({ attack: false, mode: "auto", level: 4 });
    await SW.runProtectSweep(NOW, ["polar"]);
    expect(await alerts()).toHaveLength(0);
    expect(server.posts()).toHaveLength(0);
    // pacing (`10` §2.8): 15 €/day against a 1 000 € month is a G5 under-spend line of the daily digest, never an alarm
    const pace = (await D().select().from(dbm.schema.adsAlerts)).filter((a) => a.kind === "pacing");
    expect(pace.map((p) => p.objectExternalId)).toContain("pacing:G5");
    expect(pace.every((p) => p.level === "attention")).toBe(true);
  });

  it("«Автопауза на 4 ч»: the CAMPAIGN is paused, returned by the timer, the autopause confirmation is asked", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(a.outcome).toBe("autopause");
    expect(pauses(server).map((p) => p.path)).toEqual(["c1"]); // the campaign, never the account
    const [it] = await D().select().from(dbm.schema.adsIntendedState);
    expect(it).toMatchObject({ source: "protect", state: "active" });
    expect(it.revertAt!.getTime()).toBe(NOW.getTime() + 4 * H);
    const [ap] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.autopause_confirm"));
    expect(ap.expiresAt!.getTime()).toBe(NOW.getTime() + 4 * H);
    expect((await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_autopause"))).length).toBeGreaterThan(0);
    // a second sweep in the same quarter does not pause twice
    await SW.runProtectSweep(new Date(NOW.getTime() + 15 * 60_000), ["polar"]);
    expect(pauses(server)).toHaveLength(1);
    // before the term: nothing; at the term: one resume (M3-11)
    expect(await IN.runDueReturns(new Date(NOW.getTime() + 3 * H))).toHaveLength(0);
    const r = await IN.runDueReturns(new Date(NOW.getTime() + 4 * H + 60_000));
    expect(r.map((x) => x.result)).toEqual(["returned"]);
    expect(resumes(server)).toHaveLength(1);
  });

  it("process `ads.protect.revert` below level 4: the return is left to a person", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    const { updateRule } = await import("@/lib/engine/registry");
    await updateRule("ads.protect.revert", { level: 3 });
    await SW.runProtectSweep(NOW, ["polar"]);
    const r = await IN.runDueReturns(new Date(NOW.getTime() + 4 * H + 60_000));
    expect(r.map((x) => x.result)).toEqual(["skipped"]);
    expect(resumes(server)).toHaveLength(0);
    expect((await D().select().from(dbm.schema.adsIntendedState))[0].state).toBe("asked");
  });

  it("no return when the campaign was changed outside the panel: a person is asked", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    await SW.runProtectSweep(NOW, ["polar"]);
    server.edit("c1", { daily_budget: "2500" });
    const r = await IN.runDueReturns(new Date(NOW.getTime() + 4 * H + 60_000));
    expect(r.map((x) => x.result)).toEqual(["changed_outside"]);
    expect(resumes(server)).toHaveLength(0);
  });

  it("«Оставить на паузе» turns it into a person's pause: no return", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(await AC.keepAutopause(approver(), a.id, new Date(NOW.getTime() + H))).toMatch(/Оставлено/);
    expect(await IN.runDueReturns(new Date(NOW.getTime() + 5 * H))).toHaveLength(0);
    expect(resumes(server)).toHaveLength(0);
  });

  it("the protection never overrides a person's wish (human > stop > protect)", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    await D().insert(dbm.schema.adsIntendedState).values({ business: "polar", platform: "meta", accountId: "act_111", targetLevel: "campaign", targetExternalId: "c1", campaignExternalId: "c1", desired: { status: "ACTIVE" }, source: "human", priority: 3, state: "active", createdAt: new Date(NOW.getTime() - H) });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(a.outcome).toBe("notify");
    expect(a.evidence.exempt).toMatch(/решение человека/);
    expect(pauses(server)).toHaveLength(0);
  });

  it("the kill switch does not block the pause, and the return never fires while it is on", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    await K.setKillSwitch(owner(), "polar", "проверка", NOW);
    await SW.runProtectSweep(NOW, ["polar"]);
    expect(pauses(server)).toHaveLength(1);
    const r = await IN.runDueReturns(new Date(NOW.getTime() + 4 * H + 60_000));
    expect(r.map((x) => x.result)).toEqual(["stopped"]);
    expect(resumes(server)).toHaveLength(0);
  });

  it("limit 1 autopause a day per campaign → a «Решение» for a person instead", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    const { insertAction } = await import("@/lib/ads/actions/journal");
    const { withTx } = await import("@/lib/mutate");
    await withTx((tx) => insertAction(tx, { business: "polar", platform: "meta", accountId: "act_111", kind: "pause", targetLevel: "campaign", targetExternalId: "c1", campaignExternalId: "c1", before: {}, after: { status: "PAUSED" }, requestKey: "earlier", requestHash: "x", initiator: "protect", status: "reverted", createdAt: new Date(NOW.getTime() - 5 * H) }));
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(a.outcome).toBe("propose");
    expect(a.approvalId).toBeTruthy();
    expect(pauses(server)).toHaveLength(0);
  });

  it("«Предлагать паузу»: a «Решение» for N h; silence pauses nothing; one reminder", async () => {
    const { server } = await setupProtect({ attack: true, mode: "propose", level: 3 });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(a.outcome).toBe("propose");
    const [ap] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, a.approvalId!));
    expect(ap).toMatchObject({ kind: "ads.pause", status: "pending", requestedBy: null });
    expect((ap.payload as { untilHours: number }).untilHours).toBe(4);
    await SW.runProtectSweep(new Date(NOW.getTime() + 3 * H), ["polar"]);
    await SW.runProtectSweep(new Date(NOW.getTime() + 4 * H), ["polar"]);
    expect(pauses(server)).toHaveLength(0);
    const [b] = await D().select().from(dbm.schema.adsAlerts).where(eq(dbm.schema.adsAlerts.id, a.id));
    expect(b.reminderAt).not.toBeNull();
    const rem = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.dedupeKey, `mkt:protect:remind:${a.id}`));
    expect(rem.length).toBeGreaterThan(0);
    // the owner approves → the pause goes, with its term
    const { decide } = await import("@/lib/approvals/service");
    await decide({ userId: OWNER_ID }, a.approvalId!, "approve");
    expect(pauses(server)).toHaveLength(1);
  });

  it("calibration: only notify, and the alarm is a silent line of the daily digest (no quiet-hours bypass)", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4, calibrating: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(a).toMatchObject({ mode: "alert", calibrating: true, outcome: "notify" });
    expect(pauses(server)).toHaveLength(0);
    const kinds = (await D().select().from(dbm.schema.notifications)).map((n) => n.kind);
    expect(kinds).not.toContain("mkt_alarm");
    expect(kinds).toContain("mkt_attention");
  });

  it("a campaign in learning is never paused", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4, learning: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    expect(a.outcome).toBe("notify");
    expect(a.evidence.exempt).toMatch(/обучении/);
    expect(pauses(server)).toHaveLength(0);
  });

  it("process level 1 (default) caps a campaign set to «auto» at notify", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto" });
    await SW.runProtectSweep(NOW, ["polar"]);
    expect((await alerts())[0].mode).toBe("alert");
    expect(pauses(server)).toHaveLength(0);
  });

  it("flags off: the sweep rule yields nothing", async () => {
    await setupProtect({ attack: true, mode: "auto", level: 4, flags: false });
    const { getRule } = await import("@/lib/engine/registry");
    await import("@/lib/ads/protect/rules");
    const rule = getRule("ads.protect.sweep")!;
    expect(await rule.sweep!({ rule, cfg: { key: rule.key, enabled: true, level: 4, params: {}, engine: true }, now: NOW })).toEqual([]);
  });

  it("the heartbeat is written at the end of a round", async () => {
    await setupProtect({ attack: false });
    await SW.runProtectSweep(NOW, ["polar"]);
    const hb = await SW.lastHeartbeat();
    expect(hb).toMatchObject({ at: NOW.toISOString(), ok: true });
    expect(hb!.businesses.polar!.campaigns).toBe(1);
  });
});

describe("people on the alert card", () => {
  it("«Пауза 4 ч» by the manager: prepared by the system, decided by them at once; ignore / label", async () => {
    const { server } = await setupProtect({ attack: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    const r = await AC.pauseFromAlert(approver(), a.id, "4h");
    expect(r.status).toBe("done");
    expect(pauses(server)).toHaveLength(1);
    const acts = await D().select().from(dbm.schema.adsActions).where(and(eq(dbm.schema.adsActions.kind, "pause"), eq(dbm.schema.adsActions.status, "ok")));
    expect(acts[0].initiator).toBe("user");
    await AC.labelAlert(approver(), a.id, "true");
    expect((await alerts())[0]).toMatchObject({ label: "true", status: "true_positive" });
  });
  it("a manager of another business cannot act on the alert", async () => {
    await setupProtect({ attack: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [a] = await alerts();
    const { hsManager } = await import("./ads-actions-setup");
    await expect(AC.ignoreAlert(hsManager(), a.id)).rejects.toThrow(/этого бизнеса/);
    await AC.ignoreAlert(approver(), a.id, 24, NOW);
    expect((await alerts())[0].status).toBe("ignored");
  });
});
