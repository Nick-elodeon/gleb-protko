/** M3-1 «Аварийный стоп»: set in two taps without a code (reason required), only pauses pass while on, released by the owner with step-up. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, author, approver, owner, hsManager, OWNER_ID } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/actions/service"), K: typeof import("@/lib/ads/actions/killswitch"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/actions/service"); K = await import("@/lib/ads/actions/killswitch");
  AP = await import("@/lib/approvals/service"); http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("kill switch", () => {
  it("a manager sets it for their business without a code; a reason is required; another business is refused", async () => {
    await setupActions();
    await expect(K.setKillSwitch(approver(), "polar", "")).rejects.toThrow(/причину/);
    await expect(K.setKillSwitch(hsManager(), "polar", "проверка")).rejects.toThrow(/менеджер этого бизнеса/);
    await expect(K.setKillSwitch(approver(), "_unassigned", "проверка")).rejects.toThrow(/владелец/);
    await K.setKillSwitch(approver(), "polar", "странные клики");
    expect(await K.isStopped("polar")).toBe(true);
    expect(await K.isStopped("homestory")).toBe(false);
    expect(await K.isStopped(null)).toBe(true); // unassigned money: stopped while any stop is on
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_killswitch"));
    expect(n.length).toBeGreaterThan(0);
  });

  it("while on: budget and resume cannot be prepared; a pause can, and it executes", async () => {
    const { server, id } = await setupActions();
    await K.setKillSwitch(approver(), "polar", "стоп");
    await expect(S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 1800 })).rejects.toThrow(/аварийный стоп/);
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(server.posts()).toHaveLength(1);
  });

  it("an approved budget change waiting for execution is not sent after the stop", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 1800 });
    await K.setKillSwitch(approver(), "polar", "стоп");
    const r = await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(r.settled).toBe("failed");
    expect(server.posts()).toHaveLength(0);
    const [a] = await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, p.actionId));
    expect(a.status).toBe("cancelled");
    expect(a.errorRedacted).toMatch(/стоп/);
  });

  it("release: not a manager, not the owner without a fresh step-up; the owner with step-up — yes", async () => {
    await setupActions();
    await K.setKillSwitch(approver(), "polar", "стоп");
    await expect(K.releaseKillSwitch(approver(), "polar")).rejects.toThrow(/владелец/);
    await expect(K.releaseKillSwitch(owner(), "polar")).rejects.toThrow(/владелец/);
    await K.releaseKillSwitch({ ...owner(), stepUpUntil: Date.now() + 60_000 }, "polar");
    expect(await K.isStopped("polar")).toBe(false);
    const audit = await D().select().from(dbm.schema.auditLog).where(eq(dbm.schema.auditLog.entityType, "ads_killswitch"));
    expect(audit.length).toBe(2);
  });
});
