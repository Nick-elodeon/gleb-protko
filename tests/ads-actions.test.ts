/**
 * M3-1 / M3-2 / M3-3: cabinet actions through «Решения» over the stateful fake Meta (no real call). Failure scenarios first:
 * stale version blocks, a double click sends once, `unknown` waits for a person (no automatic repeat), refusals are `failed`,
 * limits (step, 3 days, ceiling, manager limit), scope (P0-2), flags and the cabinet mode.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, owner, approver, author, hsManager, OWNER_ID, MGR_APPROVER, MGR_AUTHOR } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/actions/service"), X: typeof import("@/lib/ads/actions/executor"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const action = async (id: string) => (await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, id)))[0];
const approval = async (id: string) => (await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, id)))[0];

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/actions/service"); X = await import("@/lib/ads/actions/executor");
  AP = await import("@/lib/approvals/service"); http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); F.clearFeatureFlagCache(); });

describe("prepare → decide → execute (happy path)", () => {
  it("the author's pause waits for another person; the approver executes it with ONE write; local copy, intent and journal follow", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    expect(server.posts()).toHaveLength(0);
    expect((await action(p.actionId)).status).toBe("queued");
    await expect(AP.decide({ userId: MGR_AUTHOR }, p.approvalId, "approve")).rejects.toThrow(/Свой запрос/);
    const r = await AP.decide({ userId: MGR_APPROVER }, p.approvalId, "approve");
    expect(r.settled).toBe("done");
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]).toMatchObject({ path: "s1", params: { status: "PAUSED" } });
    const a = await action(p.actionId);
    expect(a.status).toBe("ok");
    expect(a.attempts).toBe(1);
    // действие по карточке помнит предложение ИИ (W2: П5↔П7); решил человек, поэтому инициатор «user»
    const [prop] = await D().select().from(dbm.schema.aiProposals).where(eq(dbm.schema.aiProposals.approvalId, p.approvalId));
    expect(prop).toBeTruthy();
    expect(a.proposalId).toBe(prop.id);
    expect(a.initiator).toBe("user");
    expect(a.fingerprintAfter).toBeTruthy();
    expect(a.platformRequestId).toMatch(/^trace-/);
    const [o] = await D().select().from(dbm.schema.adsObjects).where(eq(dbm.schema.adsObjects.externalId, "s1"));
    expect(o.status).toBe("PAUSED");
    expect(o.fingerprint).toBe(a.fingerprintAfter);
    const intents = await D().select().from(dbm.schema.adsIntendedState);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ source: "human", state: "active", desired: { status: "PAUSED" } });
    const { verifyChain } = await import("@/lib/ads/actions/journal");
    expect((await verifyChain()).ok).toBe(true);
  });
});

describe("failure scenarios", () => {
  it("stale version: the object changed in the cabinet after the preparation → nothing is sent, «Устарело»", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2200 });
    server.edit("c1", { daily_budget: "3000" }); // somebody raised it by hand in Ads Manager
    const r = await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(r.settled).toBe("failed");
    expect(server.posts()).toHaveLength(0);
    const a = await action(p.actionId);
    expect(a.status).toBe("cancelled");
    expect(a.errorRedacted).toMatch(/Устарело/);
    expect((await approval(p.approvalId)).execError).toMatch(/Устарело/);
    // the local copy got the fresh value: a new decision sees 30 €
    const [o] = await D().select().from(dbm.schema.adsObjects).where(eq(dbm.schema.adsObjects.externalId, "c1"));
    expect(o.budgetDailyCents).toBe(3000);
  });

  it("stale version at decision time (the sync saw the change) → outcome «stale», nothing executes", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await D().update(dbm.schema.adsObjects).set({ fingerprint: "changed-by-sync" }).where(eq(dbm.schema.adsObjects.externalId, "s1"));
    const r = await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(r.outcome).toBe("stale");
    expect(server.posts()).toHaveLength(0);
  });

  it("double click: the second decision is refused, the second execution finds the action sent — one write only", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    await expect(AP.decide({ userId: OWNER_ID }, p.approvalId, "approve")).rejects.toThrow(/Уже не ждёт/);
    const again = await X.executeAction(p.actionId);
    expect(again.reason).toBe("already");
    expect(server.posts()).toHaveLength(1);
  });

  it("two workers race on the same queued action → exactly one write", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await D().update(dbm.schema.approvals).set({ status: "approved", decidedBy: OWNER_ID, decidedAt: new Date() }).where(eq(dbm.schema.approvals.id, p.approvalId));
    const rs = await Promise.all([X.executeAction(p.actionId), X.executeAction(p.actionId), X.executeAction(p.actionId)]);
    expect(server.posts()).toHaveLength(1);
    expect(rs.filter((r) => r.status === "ok")).toHaveLength(1);
  });

  it("no answer (5xx): `unknown`, never repeated — not by the sweep, not by «Повторить»; the owner is told", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    server.failNextWrite("500");
    const r = await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(r.settled).toBe("failed");
    expect((await action(p.actionId)).status).toBe("unknown");
    expect((await approval(p.approvalId)).execError).toMatch(/Повторной отправки не будет/);
    await AP.sweepApprovals(new Date(Date.now() + 3_600_000));
    await expect(AP.retryApproval(p.approvalId)).rejects.toThrow(/Перечитать и подготовить заново/);
    expect(server.posts()).toHaveLength(1);
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_connection"));
    expect(n.length).toBeGreaterThan(0);
    expect(n[0].title).toMatch(/неизвестен/);
  });

  it("answer lost after the write (timeout): `unknown`; «Перечитать» sees the new state → `ok`, still one write", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    server.failNextWrite("apply_then_timeout");
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect((await action(p.actionId)).status).toBe("unknown");
    const { rereadAction } = await import("@/lib/ads/actions/reconciler");
    const rr = await rereadAction(owner(), p.actionId);
    expect(rr.result).toBe("ok");
    expect((await action(p.actionId)).status).toBe("ok");
    expect(server.posts()).toHaveLength(1);
  });

  it("timeout before the write was applied: «Перечитать» sees the old state → `failed` («не применилось»), nothing resent", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    server.failNextWrite("timeout");
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect((await action(p.actionId)).status).toBe("unknown");
    const { rereadAction } = await import("@/lib/ads/actions/reconciler");
    expect((await rereadAction(owner(), p.actionId)).result).toBe("not_applied");
    expect((await action(p.actionId)).status).toBe("failed");
    expect(server.posts()).toHaveLength(1);
  });

  it("refusal (validation 400, rate limit 429) → `failed`, one call (no backoff loop on a write)", async () => {
    const { server, id } = await setupActions();
    const p1 = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    server.failNextWrite("429");
    await AP.decide({ userId: OWNER_ID }, p1.approvalId, "approve");
    const a1 = await action(p1.actionId);
    expect(a1.status).toBe("failed");
    expect(a1.errorRedacted).toMatch(/лимит/);
    expect(server.posts()).toHaveLength(1);
    const p2 = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 1800 });
    server.failNextWrite("400");
    await AP.decide({ userId: OWNER_ID }, p2.approvalId, "approve");
    expect((await action(p2.actionId)).status).toBe("failed");
    expect(server.posts()).toHaveLength(2);
  });

  it("errors never carry the token", async () => {
    const { server, id } = await setupActions();
    const { TOKEN } = await import("./fixtures/meta/fake");
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    const orig = server.fetch;
    http.setMetaFetch((async (u: URL | string | Request, init?: RequestInit) => {
      if (init?.method === "POST") return new Response(JSON.stringify({ error: { message: `bad token ${TOKEN} access_token=${TOKEN}`, code: 100 } }), { status: 400 });
      return orig(u, init);
    }) as typeof fetch);
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    const a = await action(p.actionId);
    expect(a.errorRedacted).not.toContain(TOKEN);
    expect((await approval(p.approvalId)).execError ?? "").not.toContain(TOKEN);
  });
});

describe("limits, money and scope", () => {
  it("budget step > ±20 % is blocked; ≤ 20 % passes with amount = difference × 30", async () => {
    const { id } = await setupActions();
    await expect(S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2600 })).rejects.toThrow(/больше допустимых ±20/);
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2400 });
    expect(p.plan.amountCents).toBe(400 * 30);
    expect(p.plan.raisesSpend).toBe(true);
    expect((await approval(p.approvalId)).amountCents).toBe(12_000);
  });

  it("one budget change per object in 3 days", async () => {
    const { id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2200 });
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect((await action(p.actionId)).status).toBe("ok");
    await expect(S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2400 })).rejects.toThrow(/меняли .* назад: не чаще раза в 3 дня/);
  });

  it("business ceiling on the SUM of daily budgets; without a ceiling no raise at all", async () => {
    const { id } = await setupActions({ ceilingCents: 2100 });
    await expect(S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2200 })).rejects.toThrow(/выше потолка/);
    await resetDb(); F.clearFeatureFlagCache();
    const s2 = await setupActions({ ceilingCents: null });
    await expect(S.prepareAction(author(), { objectId: s2.id("c1"), kind: "budget", budgetDailyCents: 2200 })).rejects.toThrow(/Потолок дневного бюджета бизнеса не задан/);
    // lowering is always possible
    await expect(S.prepareAction(author(), { objectId: s2.id("c1"), kind: "budget", budgetDailyCents: 1800 })).resolves.toBeTruthy();
  });

  it("resume = daily budget × 30 (critic P1-3): over the manager's limit only the owner decides", async () => {
    const { id, server } = await setupActions({ objects: [{ id: "c1", level: "campaign", status: "PAUSED", daily_budget: "2000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" }] });
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "resume" });
    expect(p.plan.amountCents).toBe(60_000);
    await expect(AP.decide({ userId: MGR_APPROVER }, p.approvalId, "approve")).rejects.toThrow(/лимита/);
    const r = await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(r.settled).toBe("done");
    expect(server.posts()[0].params.status).toBe("ACTIVE");
  });

  it("scope: a HomeStory manager cannot prepare on a Polar object; an unassigned object is the owner's (P0-2)", async () => {
    const { id } = await setupActions();
    await expect(S.prepareAction(hsManager(), { objectId: id("s1"), kind: "pause" })).rejects.toThrow(/менеджер этого бизнеса/);
    await D().update(dbm.schema.adsObjects).set({ business: null }).where(eq(dbm.schema.adsObjects.externalId, "s1"));
    await expect(S.prepareAction(author(), { objectId: id("s1"), kind: "pause" })).rejects.toThrow(/решает только владелец/);
    const p = await S.prepareAction(owner(), { objectId: id("s1"), kind: "pause" });
    expect((await approval(p.approvalId)).business).toBeNull();
    await expect(AP.decide({ userId: MGR_APPROVER }, p.approvalId, "approve")).rejects.toThrow();
  });

  it("flags off / cabinet mode off / test mode on a live campaign → nothing is prepared", async () => {
    const a = await setupActions({ flags: false });
    await expect(S.prepareAction(author(), { objectId: a.id("s1"), kind: "pause" })).rejects.toThrow(/ads\.actions/);
    await resetDb(); F.clearFeatureFlagCache();
    const b = await setupActions({ mode: "off" });
    await expect(S.prepareAction(author(), { objectId: b.id("s1"), kind: "pause" })).rejects.toThrow(/не включены/);
    await resetDb(); F.clearFeatureFlagCache();
    const c = await setupActions({ mode: "test", isTest: false });
    await expect(S.prepareAction(author(), { objectId: c.id("s1"), kind: "pause" })).rejects.toThrow(/тестовом режиме/);
  });

  it("flags switched off after the decision → the executor sends nothing", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await F.setFeatureFlag("ads.actions", false);
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(server.posts()).toHaveLength(0);
    expect((await action(p.actionId)).status).toBe("cancelled");
  });

  it("no cabinet action goes into «Утвердить зелёные», pauses included", async () => {
    const { id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await D().update(dbm.schema.approvals).set({ createdAt: new Date(Date.now() - 3_600_000) }).where(eq(dbm.schema.approvals.id, p.approvalId));
    const r = await AP.decideBatch({ userId: OWNER_ID }, [p.approvalId]);
    expect(r.approved).toHaveLength(0);
    expect(r.skipped[0].reason).toMatch(/реклама/);
  });

  it("«Переделать» = re-read and prepare again: the old approval is superseded, its queued action cancelled", async () => {
    const { id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 2200 });
    const ap = await approval(p.approvalId);
    await dbm.db().transaction((tx) => AP.redoApproval(tx as never, p.approvalId, { kind: "user", id: MGR_AUTHOR }));
    const again = await S.prepareAgain(author(), ap);
    expect(again.approvalId).not.toBe(p.approvalId);
    expect((await approval(p.approvalId)).status).toBe("superseded");
    expect((await action(p.actionId)).status).toBe("cancelled");
    expect((await action(again.actionId)).status).toBe("queued");
  });

  it("revert («Вернуть как было») of a pause: resume amount, blocked after a manual change in the cabinet", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    const back = await S.prepareAction(author(), { kind: "revert", revertOf: p.actionId });
    expect(back.plan.raisesSpend).toBe(true);
    await AP.decide({ userId: OWNER_ID }, back.approvalId, "approve");
    expect(server.posts().at(-1)!.params.status).toBe("ACTIVE");
    expect((await action(p.actionId)).status).toBe("reverted");
    // a second pause, then a manual change in the cabinet (the sync brings a new fingerprint) → revert is blocked with an explanation
    const p2 = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await AP.decide({ userId: OWNER_ID }, p2.approvalId, "approve");
    await D().update(dbm.schema.adsObjects).set({ fingerprint: "manual-edit" }).where(eq(dbm.schema.adsObjects.externalId, "s1"));
    await expect(S.prepareAction(author(), { kind: "revert", revertOf: p2.actionId })).rejects.toThrow(/менялся/);
  });
});
