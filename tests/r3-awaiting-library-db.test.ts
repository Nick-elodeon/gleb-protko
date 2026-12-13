/**
 * Round 3 (14.12): «Посты» showed fewer «Ждёт одобрения» posts than the calendar and «Ждут меня»: an archived waiting post was hidden and a
 * waiting post with a queued delivery was counted as «Запланирован». Library chip, filter and «Все посты» now follow awaitingApprovalCond.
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
beforeEach(async () => { await resetDb(); });
const at = (d: number, h = 9) => new Date(Date.UTC(2026, 11, d, h));

it("Library: all 3 waiting posts (one archived, one with a queued delivery) are in «Ждёт одобрения» and in «Все посты»", async () => {
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  const s = { userId: u!.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as unknown as import("@/lib/auth").Session;
  const p = (o: Record<string, unknown>) => ({ format: "carousel" as const, business: "polar" as const, brief: "b", caption: "c", scheduledAt: at(15), ...o });
  const rows = await D().insert(S().posts).values([
    p({ status: "pending_approval", caption: "plain" }),
    p({ status: "pending_approval", caption: "archived", archivedAt: new Date() }),
    p({ status: "pending_approval", caption: "queued" }),
    p({ status: "draft", caption: "draft", archivedAt: new Date() }),
  ] as never).returning();
  const queued = rows.find((r) => r.caption === "queued")!;
  await D().insert(S().publicationDeliveries).values({ business: "polar", postId: queued.id, channel: "instagram", format: "feed", status: "queued", scheduledAt: at(15), requestKey: "rk-1" } as never);
  const { libraryList } = await import("@/lib/content/d/library");
  const { countAwaitingApproval } = await import("@/lib/content/awaiting-approval");
  expect(await countAwaitingApproval(["polar"])).toBe(3);
  const all = await libraryList(s, { businesses: ["polar"] });
  expect(all.counts.pending_approval).toBe(3);
  expect(all.total).toBe(3);
  expect(Object.values(all.counts).reduce((a, b) => a + b, 0)).toBe(3); // «Все посты» = the sum of the chips
  expect(all.items.every((i) => i.shown === "pending_approval")).toBe(true);
  const only = await libraryList(s, { businesses: ["polar"], statuses: ["pending_approval"] });
  expect(only.items.map((i) => i.post.caption).sort()).toEqual(["archived", "plain", "queued"]);
  const attention = await libraryList(s, { businesses: ["polar"], sort: "attention" });
  expect(attention.items.map((i) => i.post.caption).sort()).toEqual(["archived", "plain", "queued"]);
  // the archive holds the archived draft, not the waiting post
  const archive = await libraryList(s, { businesses: ["polar"], archived: true });
  expect(archive.items.map((i) => i.post.caption)).toEqual(["draft"]);
});
