/**
 * M3-11 / critic P1-2: the worker dies in the middle of a write. The row is already `sent` (committed before the call); the reconciler
 * re-reads it after 5 minutes: applied → `ok`, not applied / unclear → `unknown`. It never sends the write again. Orphans of rejected
 * decisions are cancelled.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, author, OWNER_ID, MGR_APPROVER } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/actions/service"), X: typeof import("@/lib/ads/actions/executor"), R: typeof import("@/lib/ads/actions/reconciler"), P: typeof import("@/lib/ads/actions/platform"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const action = async (id: string) => (await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, id)))[0];

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/actions/service"); X = await import("@/lib/ads/actions/executor"); R = await import("@/lib/ads/actions/reconciler");
  P = await import("@/lib/ads/actions/platform"); AP = await import("@/lib/approvals/service"); http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); P.setMutatorForTests("meta", null); });

/** A mutator whose write never returns (the process is killed while waiting); reads go to the fake server. */
async function hangingWrites(server: { state: Map<string, { status: string }> }, applyBeforeDeath: boolean) {
  const { metaMutator } = await import("@/lib/ads/providers/meta");
  let writes = 0;
  P.setMutatorForTests("meta", {
    platform: "meta",
    readObject: (ctx, t) => metaMutator.readObject(ctx, t),
    mutate: (_ctx, t, op) => {
      writes++;
      if (applyBeforeDeath && op.op === "status") server.state.get(t.externalId)!.status = op.status;
      return new Promise(() => undefined);
    },
  });
  return () => writes;
}

async function approved(id: (e: string) => string) {
  const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
  await D().update(dbm.schema.approvals).set({ status: "approved", decidedBy: OWNER_ID, decidedAt: new Date() }).where(eq(dbm.schema.approvals.id, p.approvalId));
  return p;
}
const tick = () => new Promise((r) => setTimeout(r, 50));

describe("worker crash during a write", () => {
  it("applied before the crash → `sent` → reconciler (after 5 min) → `ok`, no second write", async () => {
    const { server, id } = await setupActions();
    const writes = await hangingWrites(server, true);
    const p = await approved(id);
    void X.executeAction(p.actionId); // never settles: the «process» died here
    await tick();
    expect((await action(p.actionId)).status).toBe("sent");
    // within 5 minutes nothing happens
    expect((await R.reconcile(new Date(Date.now() + 60_000))).ok).toBe(0);
    const r = await R.reconcile(new Date(Date.now() + 6 * 60_000));
    expect(r.ok).toBe(1);
    expect((await action(p.actionId)).status).toBe("ok");
    expect(writes()).toBe(1);
    expect((await D().select().from(dbm.schema.adsIntendedState)).length).toBe(1);
  });

  it("not applied before the crash → `unknown` (a person decides), no second write, the owner is told", async () => {
    const { server, id } = await setupActions();
    const writes = await hangingWrites(server, false);
    const p = await approved(id);
    void X.executeAction(p.actionId);
    await tick();
    const r = await R.reconcile(new Date(Date.now() + 6 * 60_000));
    expect(r.unknown).toBe(1);
    expect((await action(p.actionId)).status).toBe("unknown");
    // a later sweep does not repeat anything
    await R.reconcile(new Date(Date.now() + 60 * 60_000));
    await AP.sweepApprovals(new Date(Date.now() + 60 * 60_000));
    expect(writes()).toBe(1);
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_connection"));
    expect(n.length).toBeGreaterThan(0);
  });

  it("a rejected decision leaves its queued action cancelled (never executed later)", async () => {
    const { id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    await AP.decide({ userId: MGR_APPROVER }, p.approvalId, "reject", { reason: "не сейчас" });
    const r = await R.reconcile();
    expect(r.cancelled).toBe(1);
    expect((await action(p.actionId)).status).toBe("cancelled");
  });
});
