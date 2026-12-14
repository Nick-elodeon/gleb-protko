/**
 * Round 4 (14.12): one number «Ждут вас» — header «✓ N» (/api/decisions/count = mineSummary), the menu badge (navCounts), the tab and
 * the title of /decisions (decisionsTabCounts) — and the plan card / plan banner count the run's Threads ideas like the board. Private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;
beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); (globalThis as { __gpFeatures?: unknown }).__gpFeatures = undefined; });

async function owner() {
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  return { userId: u!.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as unknown as import("@/lib/auth").Session;
}

describe("«Ждут вас»: one number everywhere", () => {
  it("menu badge = header = /decisions tab = rows of the list; parts add up", async () => {
    await D().insert(S().settings).values({ key: "features", business: null, value: { "ui.owner_v2": true } } as never);
    const s = await owner();
    const posts = await D().insert(S().posts).values([
      { format: "carousel", business: "polar", brief: "b", caption: "p1", status: "pending_approval" },
      { format: "post", business: "polar", brief: "b", caption: "p2", status: "pending_approval" },
    ] as never).returning();
    await D().insert(S().approvals).values([
      ...posts.map((p) => ({ kind: "post.publish", entityType: "post", entityId: p.id, title: p.caption, business: p.business, status: "pending", risk: "low" })),
      { kind: "data.retention", entityType: "retention_report", entityId: "00000000-0000-0000-0000-0000000000aa", title: "Хранение данных", summary: "Сухой прогон", business: null, status: "pending", risk: "high" },
    ] as never);
    await D().insert(S().tasks).values({ title: "T-646 Собрать слайды карусели вручную", kind: "ai_step", business: "polar", done: false } as never);
    const { mineSummary, decisionsTabCounts } = await import("@/lib/decisions/feed");
    const { navCounts } = await import("@/lib/nav-counts");
    const sum = await mineSummary(s, { hideUnmet: true });
    const nav = await navCounts(["polar", "homestory"], s);
    const tab = await decisionsTabCounts(s, { hideUnmet: true });
    expect(sum.total).toBe(sum.items.length);
    expect(nav.decisions).toBe(sum.total);
    expect(tab.mine).toBe(sum.total);
    expect(sum.groups.posts + sum.groups.decisions + sum.groups.tasks + sum.groups.assignments).toBe(sum.total);
    // plain rows: no internal task number, no old technical title
    expect(sum.items.map((i) => i.title).join(" | ")).not.toMatch(/T-\d+|Собрать слайды/u);
    const { waitingLine } = await import("@/lib/decisions/waiting-text");
    expect(waitingLine(sum.total, sum.groups)).toMatch(new RegExp(`^Ждут вас: ${sum.total} — `, "u"));
  });
});
