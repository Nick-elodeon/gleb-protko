/**
 * M4 review: an exception AFTER the autopause request left (worker killed, DB hiccup between `sent` and the answer) is «unknown»:
 * no second pause, no «Решение» for a person, nothing repeated — the reconciler and a person settle it (M3 «unknown без повтора»).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupProtect, NOW } from "./protect-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));
vi.mock("@/lib/ads/actions/executor", async (orig) => {
  const real = await orig<typeof import("@/lib/ads/actions/executor")>();
  return {
    ...real,
    executeAction: vi.fn(async (id: string) => {
      const { db, schema } = await import("@/lib/db");
      await db().update(schema.adsActions).set({ status: "sent", attempts: 1 }).where(eq(schema.adsActions.id, id));
      throw new Error("connection terminated unexpectedly");
    }),
  };
});

let dbm: typeof import("@/lib/db"), F: typeof import("@/lib/auth/flags"), http: typeof import("@/lib/integrations/http");
beforeAll(async () => { dbm = await import("@/lib/db"); F = await import("@/lib/auth/flags"); http = await import("@/lib/integrations/http"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("autopause: crash after the request left", () => {
  it("is «unknown»: no pause decision is prepared, nothing is repeated", async () => {
    await setupProtect({ attack: true, mode: "auto", level: 4 });
    const { runProtectSweep } = await import("@/lib/ads/protect/sweep");
    await runProtectSweep(NOW, ["polar"]);
    const [a] = (await dbm.db().select().from(dbm.schema.adsAlerts)).filter((x) => x.kind !== "pacing");
    expect(a.level).toBe("autopause");
    expect(a.outcome).toBe("notify");
    expect(a.evidence.exempt).toMatch(/Неизвестно/);
    expect(await dbm.db().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.pause"))).toHaveLength(0);
    const acts = await dbm.db().select().from(dbm.schema.adsActions);
    expect(acts).toHaveLength(1);
    expect(acts[0].status).toBe("sent");
    // the next round does not try again
    await runProtectSweep(new Date(NOW.getTime() + 15 * 60_000), ["polar"]);
    expect(await dbm.db().select().from(dbm.schema.adsActions)).toHaveLength(1);
  });
});
