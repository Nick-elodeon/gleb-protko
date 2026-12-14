/**
 * Round 2 (13.12): ONE definition of «пост ждёт одобрения» (awaiting-approval.ts) — the Library filter said 0, the calendar 0,
 * the Queue «На проверке · 3», the header 8. Every counter now agrees, and the business filter is respected. Private test DB.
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

const FROM = new Date(Date.UTC(2026, 11, 14)), TO = new Date(Date.UTC(2026, 11, 21));
const at = (d: number, h = 9) => new Date(Date.UTC(2026, 11, d, h));

async function owner() {
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  return { userId: u!.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as unknown as import("@/lib/auth").Session;
}

/** Polar: 2 pending_approval + 1 ready with an open card = 3 waiting; a ready without a card, a deleted one, a draft do not wait. HomeStory: 1 waiting. */
async function seed() {
  const p = (o: Record<string, unknown>) => ({ format: "carousel" as const, business: "polar" as const, brief: "b", caption: "c", scheduledAt: at(15), ...o });
  const rows = await D().insert(S().posts).values([
    p({ status: "pending_approval", caption: "pa1" }),
    p({ status: "pending_approval", caption: "pa2", scheduledAt: at(16) }),
    p({ status: "ready", caption: "ready+card", scheduledAt: at(17) }),
    p({ status: "ready", caption: "ready no card", scheduledAt: at(18) }),
    p({ status: "pending_approval", caption: "deleted", deletedAt: new Date() }),
    p({ status: "draft", caption: "draft" }),
    p({ business: "homestory", status: "pending_approval", caption: "hs" }),
  ] as never).returning();
  const by = (c: string) => rows.find((r) => r.caption === c)!;
  // the open approval card of the ready post; a closed (decided) card of the other ready post does not count
  await D().insert(S().approvals).values([
    { kind: "post.publish", entityType: "post", entityId: by("ready+card").id, title: "r", business: "polar", status: "pending" },
    { kind: "post.publish", entityType: "post", entityId: by("ready no card").id, title: "r", business: "polar", status: "rejected" },
  ] as never);
  return by;
}

describe("«Ждёт одобрения»: one number everywhere", () => {
  it("pure rule: pending_approval always, ready only with an open card, a deleted post never", async () => {
    const { awaitsApproval } = await import("@/lib/content/awaiting-approval");
    expect(awaitsApproval({ status: "pending_approval" }, false)).toBe(true);
    expect(awaitsApproval({ status: "ready" }, true)).toBe(true);
    expect(awaitsApproval({ status: "ready" }, false)).toBe(false);
    expect(awaitsApproval({ status: "pending_approval", deletedAt: new Date() }, true)).toBe(false);
    expect(awaitsApproval({ status: "draft" }, true)).toBe(false);
  });

  it("Library chip and filter, Queue, calendar, home «Ваша работа», menu badge and «Внимание» all say 3 for Polar and 1 for HomeStory", async () => {
    const s = await owner();
    const by = await seed();
    const { countAwaitingApproval } = await import("@/lib/content/awaiting-approval");
    const { libraryList } = await import("@/lib/content/d/library");
    const { loadQueue } = await import("@/lib/content/publish/queue-view");
    const { contentOverview } = await import("@/lib/content/home-overview");
    const { readCalendar } = await import("@/lib/content/d/calendar-read");
    const { navCounts } = await import("@/lib/nav-counts");
    const { attention } = await import("@/lib/overview");

    expect(await countAwaitingApproval(["polar"])).toBe(3);
    expect(await countAwaitingApproval(["homestory"])).toBe(1);
    expect(await countAwaitingApproval(["polar", "homestory"])).toBe(4);

    const lib = await libraryList(s, { businesses: ["polar"] });
    expect(lib.counts.pending_approval).toBe(3);
    expect(lib.counts.ready).toBe(1); // the ready post without an open card stays «Готов»
    const filtered = await libraryList(s, { businesses: ["polar"], statuses: ["pending_approval"] });
    expect(filtered.total).toBe(3);
    expect(filtered.items.map((i) => i.post.caption).sort()).toEqual(["pa1", "pa2", "ready+card"]);
    expect(filtered.items.every((i) => i.shown === "pending_approval")).toBe(true);
    expect(filtered.items.some((i) => i.post.business === "homestory")).toBe(false);
    const page = await libraryList(s, { businesses: ["polar"] });
    expect(page.items.find((i) => i.post.id === by("ready+card").id)!.shown).toBe("pending_approval");
    expect(page.items.find((i) => i.post.id === by("ready no card").id)!.shown).toBe("ready");

    const q = await loadQueue(["polar"]);
    expect(q.counts.review).toBe(3);
    expect(q.items.some((i) => i.id === by("ready no card").id)).toBe(false);
    expect((await loadQueue(["homestory"])).counts.review).toBe(1);

    expect((await contentOverview(s, "polar")).reviewCount).toBe(3);
    expect((await contentOverview(s, "homestory")).reviewCount).toBe(1);

    const cal = await readCalendar(s, ["polar"], { from: FROM, to: TO }, at(14, 12));
    expect(cal.awaitingApproval).toEqual({ polar: 3 });
    expect(cal.entries.filter((e) => e.status === "review").length).toBe(3);
    expect(cal.entries.find((e) => e.contentId === by("ready no card").id)!.status).toBe("draft");
    const calHs = await readCalendar(s, ["homestory"], { from: FROM, to: TO }, at(14, 12));
    expect(calHs.awaitingApproval).toEqual({ homestory: 1 });
    expect(calHs.entries.every((e) => e.brand === "homestory")).toBe(true);

    expect((await navCounts(["polar"], null)).approvals).toBe(3);
    expect((await attention(["polar"])).approvals).toBe(3);
  });

  it("«Ждут меня»: the header number is the rows of its list, posts and technical tasks are separate groups, the business filter holds", async () => {
    const s = await owner();
    const P = S().posts;
    const posts = await D().insert(P).values([
      { format: "carousel", business: "polar", brief: "b", caption: "p1", status: "pending_approval" },
      { format: "carousel", business: "polar", brief: "b", caption: "p2", status: "pending_approval" },
      { format: "carousel", business: "homestory", brief: "b", caption: "h1", status: "pending_approval" },
    ] as never).returning();
    await D().insert(S().approvals).values([
      ...posts.map((p) => ({ kind: "post.publish", entityType: "post", entityId: p.id, title: p.caption, business: p.business, status: "pending", risk: "low" })),
      { kind: "data.retention", entityType: "retention_report", entityId: "00000000-0000-0000-0000-0000000000aa", title: "Хранение данных", summary: "Сухой прогон", business: null, status: "pending", risk: "high" },
    ] as never);
    await D().insert(S().tasks).values({ title: "Собрать слайды карусели вручную", kind: "ai_step", business: "polar", done: false } as never);
    const { mineSummary, decisionsTabCounts } = await import("@/lib/decisions/feed");
    const { groupFeed } = await import("@/lib/decisions/groups");
    const all = await mineSummary(s, {});
    expect(all.groups).toEqual({ posts: 3, decisions: 0, tasks: 2, assignments: 0 });
    expect(all.total).toBe(all.items.length);
    expect((await decisionsTabCounts(s, {})).mine).toBe(all.items.length);
    const grouped = groupFeed(all.items, (i) => ({ kind: i.kind, approvalKind: i.approval?.kind ?? null }));
    expect(grouped.map((g) => g.group)).toEqual(["posts", "tasks"]);
    expect(grouped[1]!.items.map((i) => i.title).sort()).toEqual(["Сделать слайды карусели без ИИ", "Хранение данных"]);
    // HomeStory chosen in the header: no Polar post in the list, and the number is its rows
    const hs = await mineSummary(s, { business: "homestory" });
    expect(hs.items.filter((i) => i.approval?.kind === "post.publish").map((i) => i.business)).toEqual(["homestory"]);
    expect(hs.groups.posts).toBe(1);
    expect(hs.total).toBe(hs.items.length);
    // the posts group says the same number as the Library / Queue for that business
    const { countAwaitingApproval } = await import("@/lib/content/awaiting-approval");
    expect(hs.groups.posts).toBe(await countAwaitingApproval(["homestory"]));
    expect((await mineSummary(s, { business: "polar" })).groups.posts).toBe(await countAwaitingApproval(["polar"]));
  });
});

describe("«Фото и видео»: «Все · N» is what the months add up to", () => {
  it("needs_decision overlaps inbox/ready/hold: the total is every material that is not archived or trashed", async () => {
    const s = await owner();
    const M = S().materialItems;
    await D().insert(M).values([
      { business: "polar", kind: "photo", state: "inbox", peopleState: "unknown", capturedAt: new Date(Date.UTC(2026, 9, 3)) },
      { business: "polar", kind: "photo", state: "inbox", peopleState: "none", capturedAt: new Date(Date.UTC(2026, 10, 3)) },
      { business: "polar", kind: "photo", state: "ready", peopleState: "unknown", capturedAt: new Date(Date.UTC(2026, 10, 9)) },
      { business: "polar", kind: "photo", state: "hold", peopleState: "none", capturedAt: new Date(Date.UTC(2026, 11, 1)) },
      { business: "polar", kind: "photo", state: "archived", peopleState: "none", capturedAt: new Date(Date.UTC(2026, 11, 2)) },
    ] as never);
    const { poolCounts, poolMonths, listMaterials } = await import("@/lib/pool/query");
    const c = await poolCounts(s, ["polar"]);
    const months = await poolMonths(s, { biz: ["polar"] });
    const list = await listMaterials(s, { biz: ["polar"] });
    expect(c.all).toBe(4);
    expect(c.inbox + c.needs + c.ready).toBe(6); // the old «Все» double-counted
    expect(months.reduce((n, m) => n + m.n, 0)).toBe(c.all);
    expect(list.items.length).toBe(c.all);
  });
});
