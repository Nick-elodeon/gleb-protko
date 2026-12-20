/** contentCounts on a private DB: Library chips, Queue badge and the headline agree for the same posts; proposals are counted apart. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;
beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function owner() {
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  return { userId: u!.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as unknown as import("@/lib/auth").Session;
}

describe("contentCounts: the same numbers in every view", () => {
  it("Library chips, Queue badge and the headline say the same; an idea is not a post", async () => {
    const s = await owner();
    const p = (o: Record<string, unknown>) => ({ format: "carousel" as const, business: "polar" as const, brief: "b", caption: "c", scheduledAt: new Date(Date.UTC(2026, 11, 22, 9)), ...o });
    const rows = await D().insert(S().posts).values([
      p({ status: "pending_approval", caption: "pa" }), p({ status: "ready", caption: "rc" }), p({ status: "ready", caption: "rn" }),
      p({ status: "scheduled", caption: "sc" }), p({ status: "draft", caption: "dr" }), p({ status: "pending_approval", caption: "del", deletedAt: new Date() }),
      p({ business: "homestory", status: "scheduled", caption: "hs" }),
    ] as never).returning();
    await D().insert(S().approvals).values({ kind: "post.publish", entityType: "post", entityId: rows.find((r) => r.caption === "rc")!.id, title: "r", business: "polar", status: "pending" } as never);
    const [run] = await D().insert(S().planRuns).values({ businesses: ["polar"], status: "done", params: {} } as never).returning();
    await D().insert(S().contentIdeas).values([{ title: "i1", format: "post", pillar: "community", business: "polar", status: "new", planRunId: run!.id }, { title: "i2", format: "post", pillar: "community", business: "polar", status: "new", planRunId: run!.id }] as never);

    const { contentCounts } = await import("@/lib/content/counts");
    const { libraryList } = await import("@/lib/content/d/library");
    const { loadQueue } = await import("@/lib/content/publish/queue-view");
    const c = await contentCounts(["polar"]);
    expect(c.total).toBe(5);
    expect(c.byStatus).toMatchObject({ waitingApproval: 2, scheduled: 1, ready: 1, draft: 1 });
    expect(c.proposals).toBe(2);
    const lib = await libraryList(s, { businesses: ["polar"] });
    expect(Object.values(lib.counts).reduce((a, b) => a + b, 0)).toBe(c.total);
    expect(lib.counts.pending_approval).toBe(c.byStatus.waitingApproval);
    const q = await loadQueue(["polar"]);
    expect(q.counts.review).toBe(c.byStatus.waitingApproval);
    expect((await contentCounts(["polar", "homestory"])).total).toBe(6);
    expect((await contentCounts("homestory")).proposals).toBe(0);
  });
});
