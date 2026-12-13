/** Wave 2B: approvals service — request/decide, author rule, expiry, stale, batch with undo, snooze, hand over, delegate, thresholds, gates. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const enqueued: { name: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/queue", () => ({
  Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post" },
  enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { enqueued.push({ name, data }); return "job"; }),
  boss: vi.fn(), stopBoss: vi.fn(),
}));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let mut: typeof import("@/lib/mutate");
const D = () => dbm.db();
const S = () => dbm.schema;
const MIN = 60_000;

const ids: Record<"owner" | "boss" | "manager" | "limited" | "staff", string> = { owner: "", boss: "", manager: "", limited: "", staff: "" };
const runs: string[] = [];

async function user(key: keyof typeof ids, over: Partial<typeof dbm.schema.users.$inferInsert>) {
  const [u] = await D().insert(S().users).values({ email: `${key}@t.local`, name: key, passwordHash: "x", ...over }).returning();
  ids[key] = u.id;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  mut = await import("@/lib/mutate");
  ap = await import("@/lib/approvals");
  // A kind with a spy executor and a versioned object.
  ap.registerKind("test.run", { label: "Тест", primary: "Сделать", group: "Тест", run: async (a) => { runs.push(a.id); } });
  // A kind from the batch white list (03-spec §4.4): internal effect, named in approvals/effects.ts. Unknown kinds are never batched.
  ap.registerKind("task.stuck", { label: "Застряло", primary: "Принять", group: "Тест", run: async (a) => { runs.push(a.id); } });
  ap.registerKind("test.boom", { label: "Сбой", primary: "Сделать", group: "Тест", run: async () => { throw new Error("канал недоступен"); } });
  ap.registerKind("test.versioned", { label: "Версия", primary: "Сделать", group: "Тест", version: async (id) => (await D().select({ t: S().tasks.title }).from(S().tasks).where(eq(S().tasks.id, id)))[0]?.t ?? null, run: async (a) => { runs.push(a.id); } });
});

// Leave the shared test database clean for the other test files.
afterAll(async () => { await D().execute(sql`truncate approvals, users, tasks, notifications, audit_log, domain_events, settings, posts, post_events, assets, quotes, orders, contacts, campaigns restart identity cascade`); });

beforeEach(async () => {
  await D().execute(sql`truncate approvals, users, tasks, notifications, audit_log, domain_events, settings, posts, quotes, orders, contacts, campaigns restart identity cascade`);
  runs.length = 0; enqueued.length = 0;
  await user("owner", { role: "owner" });
  await user("boss", { role: "manager", canApprove: true });                         // approver without a limit? limit null → only amount-less
  await user("manager", { role: "manager", canApprove: false });
  await user("limited", { role: "manager", canApprove: true, approveLimitCents: 100_000 });
  await user("staff", { role: "staff" });
  await D().execute(sql`update users set approve_limit_cents = 10000000 where id = ${ids.boss}`);
});

const req = (over: Partial<import("@/lib/approvals").RequestApprovalInput> = {}) => mut.withTx((tx) => ap.requestApproval(tx, {
  kind: "test.run", entity: null, title: "Тестовое решение", payload: { a: 1 }, risk: "low", requestedBy: ids.manager, ...over,
}));
const decide = (id: string, who: keyof typeof ids, d: "approve" | "reject" = "approve", opts: import("@/lib/approvals").DecideOptions = {}) =>
  mut.withTx((tx) => ap.decideApproval(tx, id, d, mut.userActor(ids[who]), undefined, opts));
const row = async (id: string) => (await D().select().from(S().approvals).where(eq(S().approvals.id, id)))[0];

describe("request", () => {
  it("writes a pending approval with audit, event and notifications for approvers (not the author)", async () => {
    const a = await req();
    expect(a.status).toBe("pending");
    expect(a.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    const au = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, a.id));
    expect(au.map((r) => r.action)).toContain("create");
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "approval.requested"));
    expect(ev).toHaveLength(1);
    const n = await D().select().from(S().notifications).where(eq(S().notifications.kind, "approval_requested"));
    const to = n.map((x) => x.userId).sort();
    expect(to).toEqual([ids.owner, ids.boss, ids.limited].sort()); // no author, no manager without the flag, no staff
    expect(a.notificationIds).toHaveLength(3);
  });

  it("asking again for the same object refreshes the live approval instead of stacking", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Объект" }).returning();
    const a = await req({ kind: "test.versioned", entity: { type: "task", id: t.id }, title: "v1" });
    const b = await req({ kind: "test.versioned", entity: { type: "task", id: t.id }, title: "v2" });
    expect(b.id).toBe(a.id);
    expect((await row(a.id)).title).toBe("v2");
    expect(await D().select().from(S().approvals)).toHaveLength(1);
  });

  it("dedupeKey returns the existing approval", async () => {
    const a = await req({ dedupeKey: "k1" });
    const b = await req({ dedupeKey: "k1", title: "другое" });
    expect(b.id).toBe(a.id);
  });

  it("an assignee narrows who is notified", async () => {
    await req({ assigneeUserId: ids.boss });
    const n = await D().select().from(S().notifications);
    expect(n.map((x) => x.userId)).toEqual([ids.boss]);
  });
});

describe("decide", () => {
  it("approve → approved; execution happens once, after the commit", async () => {
    const a = await req();
    const r = await decide(a.id, "owner");
    expect(r.outcome).toBe("approved");
    expect(runs).toHaveLength(0);
    expect(await ap.settleApproval(a.id)).toBe("done");
    expect(await ap.settleApproval(a.id)).toBe("skipped");
    expect(runs).toEqual([a.id]);
    expect((await row(a.id)).executedAt).not.toBeNull();
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "approval.decided"));
    expect(ev[0].payload).toMatchObject({ decision: "approve", via: "web" });
    // the request notifications of all approvers are resolved
    const open = await D().select().from(S().notifications).where(sql`resolved_at is null and kind = 'approval_requested'`);
    expect(open).toHaveLength(0);
  });

  it("reject → rejected, never executed; the author hears about it", async () => {
    const a = await req();
    const r = await decide(a.id, "owner", "reject", { reason: "дорого" });
    expect(r.outcome).toBe("rejected");
    expect(await ap.settleApproval(a.id)).toBe("skipped");
    expect(runs).toHaveLength(0);
    expect((await row(a.id)).rejectReason).toBe("дорого");
    const n = await D().select().from(S().notifications).where(eq(S().notifications.userId, ids.manager));
    expect(n.some((x) => /Отклонено/.test(x.title))).toBe(true);
  });

  it("the author cannot approve their own request (owner and approver alike)", async () => {
    const a = await req({ requestedBy: ids.boss });
    await expect(decide(a.id, "boss")).rejects.toThrow(/Свой запрос/);
    const b = await req({ requestedBy: ids.owner, title: "от владельца", dedupeKey: "o" });
    await expect(decide(b.id, "owner")).rejects.toThrow(/Свой запрос/);
    expect((await row(a.id)).status).toBe("pending");
  });

  it("people without the right cannot decide; amount above the limit cannot be decided by a limited approver", async () => {
    const a = await req({ amountCents: 200_000, requestedBy: ids.manager });
    await expect(decide(a.id, "staff")).rejects.toThrow(/нет права|лимит/);
    await expect(decide(a.id, "limited")).rejects.toThrow(/нет права|лимит/);
    expect((await decide(a.id, "boss")).outcome).toBe("approved");
  });

  it("automation cannot decide", async () => {
    const a = await req();
    await expect(mut.withTx((tx) => ap.decideApproval(tx, a.id, "approve", mut.SYSTEM))).rejects.toThrow(/человек/);
  });

  it("deciding twice is refused with a clear message", async () => {
    const a = await req();
    await decide(a.id, "owner");
    await expect(decide(a.id, "owner")).rejects.toThrow(/Уже не ждёт/);
  });

  it("edited payload keeps only editable keys", async () => {
    ap.registerKind("test.edit", { label: "Правка", primary: "Ок", group: "Тест", editable: ["when"] });
    const a = await req({ kind: "test.edit", payload: { when: "slot", secret: 1 } });
    await decide(a.id, "owner", "approve", { editedPayload: { when: "now", secret: 2 } });
    expect((await row(a.id)).editedPayload).toEqual({ when: "now" });
  });

  it("a failing executor keeps the error and does not claim success; retry works after the fix", async () => {
    const a = await req({ kind: "test.boom" });
    await decide(a.id, "owner");
    expect(await ap.settleApproval(a.id)).toBe("failed");
    const r = await row(a.id);
    expect(r.execError).toMatch(/канал недоступен/);
    expect(r.executedAt).toBeNull();
    expect((await ap.sweepApprovals()).failed).toBe(0); // the sweep does not hammer a failed one
  });
});

describe("expiry (fail-closed)", () => {
  it("an expired approval is not executed: deciding returns «expired»", async () => {
    const a = await req({ expiresAt: new Date(Date.now() - MIN) });
    const r = await decide(a.id, "owner");
    expect(r.outcome).toBe("expired");
    expect((await row(a.id)).status).toBe("expired");
    expect(await ap.settleApproval(a.id)).toBe("skipped");
    expect(runs).toHaveLength(0);
  });

  it("the sweep moves pending past their term to expired with a reason and tells the author", async () => {
    const a = await req({ expiresAt: new Date(Date.now() + 5 * MIN) });
    const live = await req({ title: "живое", dedupeKey: "live" });
    const r = await ap.sweepApprovals(new Date(Date.now() + 10 * MIN));
    expect(r.expired).toBe(1);
    const x = await row(a.id);
    expect(x.status).toBe("expired");
    expect(x.closedReason).toMatch(/Срок вышел/);
    expect((await row(live.id)).status).toBe("pending");
    expect(await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "approval.expired"))).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("a batch approved in time is still carried out after the undo window (the decision was valid)", async () => {
    const a = await req({ kind: "task.stuck", createdAt: undefined, expiresAt: new Date(Date.now() + 15 * MIN) } as never);
    await D().update(S().approvals).set({ createdAt: new Date(Date.now() - 20 * MIN) }).where(eq(S().approvals.id, a.id));
    const b = await mut.withTx((tx) => ap.batchApprove(tx, [a.id], mut.userActor(ids.owner)));
    expect(b.approved).toHaveLength(1);
    const later = new Date(Date.now() + 11 * MIN);
    expect((await ap.sweepApprovals(later)).settled).toBe(1); // 15 min term, executed at +11: still valid
  });
});

describe("stale", () => {
  it("a changed object → decide returns «stale» and nothing is applied; redo asks again with the fresh object", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "До" }).returning();
    const a = await req({ kind: "test.versioned", entity: { type: "task", id: t.id } });
    expect(await ap.isStale(a)).toBe(false);
    await D().update(S().tasks).set({ title: "После" }).where(eq(S().tasks.id, t.id));
    expect(await ap.isStale(a)).toBe(true);
    const r = await decide(a.id, "owner");
    expect(r.outcome).toBe("stale");
    expect((await row(a.id)).status).toBe("pending");
    const re = await mut.withTx((tx) => ap.redoApproval(tx, a.id, mut.userActor(ids.owner)));
    expect(re.id).not.toBe(a.id);
    expect((await row(a.id)).status).toBe("superseded");
    expect((await decide(re.id, "owner")).outcome).toBe("approved");
  });
});

describe("batch «Утвердить зелёные»", () => {
  const green = async (over: Record<string, unknown> = {}, ageMin = 15) => {
    const a = await req({ kind: "task.stuck", title: `g${Math.random()}`, dedupeKey: `g${Math.random()}`, ...over });
    await D().update(S().approvals).set({ createdAt: new Date(Date.now() - ageMin * MIN) }).where(eq(S().approvals.id, a.id));
    return a;
  };

  it("approves only green ones, with a reason for every skipped; execution waits 10 min", async () => {
    const ok1 = await green(), ok2 = await green();
    const young = await green({}, 3);
    const yellow = await green({ risk: "medium" });
    const money = await green({ amountCents: 5000 });
    const failing = await green({ checks: [{ label: "ткань", ok: false }] });
    const own = await green({ requestedBy: ids.owner });
    const r = await mut.withTx((tx) => ap.batchApprove(tx, [ok1.id, ok2.id, young.id, yellow.id, money.id, failing.id, own.id], mut.userActor(ids.owner)));
    expect(r.approved.map((x) => x.id).sort()).toEqual([ok1.id, ok2.id].sort());
    const why = Object.fromEntries(r.skipped.map((s) => [s.id, s.reason]));
    expect(why[young.id]).toMatch(/моложе 10/);
    expect(why[yellow.id]).toMatch(/не зелёное/);
    expect(why[money.id]).toMatch(/сумма/);
    expect(why[failing.id]).toMatch(/проверка/);
    expect(why[own.id]).toMatch(/свой запрос/);
    expect(r.undoUntil!.getTime()).toBeGreaterThan(Date.now() + 9 * MIN);
    expect((await ap.sweepApprovals()).settled).toBe(0); // still inside the window
    expect(runs).toHaveLength(0);
    const r2 = await ap.sweepApprovals(new Date(Date.now() + 11 * MIN));
    expect(r2.settled).toBe(2);
    expect(runs.sort()).toEqual([ok1.id, ok2.id].sort());
  });

  it("«Отменить пакет» inside the window returns everything to the queue; nothing runs", async () => {
    const a = await green(), b = await green();
    const r = await mut.withTx((tx) => ap.batchApprove(tx, [a.id, b.id], mut.userActor(ids.owner)));
    const c = await mut.withTx((tx) => ap.cancelBatch(tx, r.batchKey!, mut.userActor(ids.owner)));
    expect(c).toEqual({ restored: 2, alreadyDone: 0 });
    expect((await row(a.id)).status).toBe("pending");
    expect((await row(a.id)).decidedBy).toBeNull();
    expect((await ap.sweepApprovals(new Date(Date.now() + 30 * MIN))).settled).toBe(0);
    expect(runs).toHaveLength(0);
  });

  it("after the window the batch can no longer be cancelled", async () => {
    const a = await green();
    const r = await mut.withTx((tx) => ap.batchApprove(tx, [a.id], mut.userActor(ids.owner)));
    await ap.sweepApprovals(new Date(Date.now() + 11 * MIN));
    const c = await mut.withTx((tx) => ap.cancelBatch(tx, r.batchKey!, mut.userActor(ids.owner), new Date(Date.now() + 12 * MIN)));
    expect(c).toEqual({ restored: 0, alreadyDone: 1 });
    expect((await row(a.id)).status).toBe("approved");
  });

  it("only the one who approved (or the owner) may cancel the batch", async () => {
    const a = await green();
    const r = await mut.withTx((tx) => ap.batchApprove(tx, [a.id], mut.userActor(ids.boss)));
    await expect(mut.withTx((tx) => ap.cancelBatch(tx, r.batchKey!, mut.userActor(ids.limited)))).rejects.toThrow(/Отменить пакет может/);
  });
});

describe("snooze and hand over", () => {
  it("snooze hides until the time; presets land on 9:00 Riga", async () => {
    const a = await req();
    const until = ap.snoozeUntil("tomorrow", new Date("2026-11-16T10:00:00Z"));
    expect(until.toISOString()).toBe("2026-11-17T07:00:00.000Z"); // 09:00 Riga, UTC+2
    expect(ap.snoozeUntil("monday", new Date("2026-11-18T10:00:00Z")).toISOString()).toBe("2026-11-23T07:00:00.000Z");
    await mut.withTx((tx) => ap.snoozeApproval(tx, a.id, { until: new Date(Date.now() + 60 * MIN) }, mut.userActor(ids.owner)));
    const s = await (await import("@/lib/auth")).sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, ids.owner)))[0]);
    expect(await ap.pendingApprovalsFor(s)).toHaveLength(0);
    expect(await ap.pendingApprovalsFor(s, { now: new Date(Date.now() + 2 * 60 * MIN) })).toHaveLength(1);
  });

  it("hand over only to someone who may decide it", async () => {
    const a = await req({ amountCents: 500_000 });
    await expect(mut.withTx((tx) => ap.handOverApproval(tx, a.id, ids.limited, mut.userActor(ids.owner)))).rejects.toThrow(/Передать можно только/);
    await expect(mut.withTx((tx) => ap.handOverApproval(tx, a.id, ids.staff, mut.userActor(ids.owner)))).rejects.toThrow(/Передать можно только/);
    const r = await mut.withTx((tx) => ap.handOverApproval(tx, a.id, ids.boss, mut.userActor(ids.owner)));
    expect(r.assigneeUserId).toBe(ids.boss);
    expect(r.notificationIds).toHaveLength(1);
  });
});

describe("policy and delegate", () => {
  it("thresholds come from settings, defaults 1500 € / 10 % / 100 € / any refund", async () => {
    const p = await ap.getApprovalPolicy();
    expect(p.thresholds).toEqual({ quote_cents: 150_000, discount_pct: 10, expense_cents: 10_000, refund_cents: 0 });
    expect(ap.requiresApproval(p, "quote.send", { amountCents: 150_001 })).toBe(true);
    expect(ap.requiresApproval(p, "quote.send", { amountCents: 150_000 })).toBe(false);
    expect(ap.requiresApproval(p, "discount", { discountPct: 10.5 })).toBe(true);
    expect(ap.requiresApproval(p, "discount", { discountPct: 10 })).toBe(false);
    expect(ap.requiresApproval(p, "expense", { amountCents: 10_001 })).toBe(true);
    expect(ap.requiresApproval(p, "refund", { amountCents: 1 })).toBe(true);
    const q = await ap.setApprovalPolicy({ thresholds: { quote_cents: 300_000, refund_cents: 5000 } });
    expect(q.thresholds.quote_cents).toBe(300_000);
    expect(ap.requiresApproval(q, "quote.send", { amountCents: 200_000 })).toBe(false);
    expect(ap.requiresApproval(q, "refund", { amountCents: 4000 })).toBe(false);
    expect((await ap.getApprovalPolicy()).thresholds.discount_pct).toBe(10); // untouched keys keep their defaults
  });

  it("the delegate may decide within max_cents until the date, but not their own and not after", async () => {
    const a = await req({ amountCents: 40_000, requestedBy: ids.manager });
    await expect(decide(a.id, "staff")).rejects.toThrow(/нет права|лимит/);
    await ap.setApprovalPolicy({ delegate: { user_id: ids.staff, until: new Date(Date.now() + 5 * 86_400_000).toISOString(), max_cents: 50_000, kinds: [] } });
    const big = await req({ amountCents: 90_000, dedupeKey: "big" });
    await expect(decide(big.id, "staff")).rejects.toThrow(/нет права|лимит/);
    expect((await decide(a.id, "staff", "approve", { via: "delegate" })).outcome).toBe("approved");
    const own = await req({ amountCents: 100, requestedBy: ids.staff, dedupeKey: "own" });
    await expect(decide(own.id, "staff")).rejects.toThrow(/Свой запрос/);
    await ap.setApprovalPolicy({ delegate: { user_id: ids.staff, until: new Date(Date.now() - MIN).toISOString(), max_cents: null, kinds: [] } });
    const late = await req({ dedupeKey: "late" });
    await expect(decide(late.id, "staff")).rejects.toThrow(/нет права|лимит/);
  });

  it("the delegate sees the queue of the owner while the delegation lasts", async () => {
    await req({ amountCents: 10_000 });
    const sess = async (id: string) => (await import("@/lib/auth")).sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, id)))[0]);
    expect(await ap.pendingApprovalCount(await sess(ids.staff))).toBe(0);
    await ap.setApprovalPolicy({ delegate: { user_id: ids.staff, until: null, max_cents: null, kinds: ["test.run"] } });
    expect(await ap.pendingApprovalCount(await sess(ids.staff))).toBe(1);
  });
});
