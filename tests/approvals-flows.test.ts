/** Wave 2B: «Решения» feed with approvals and failures, posts → post.publish, quote/campaign gates, T3 (12 items, few taps). */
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
let feed: typeof import("@/lib/decisions/feed");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const MIN = 60_000;
const ids = { owner: "", approver: "", manager: "", staff: "" };

const sess = async (id: string) => auth.sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, id)))[0]);
async function mkUser(key: keyof typeof ids, over: Partial<typeof dbm.schema.users.$inferInsert>) {
  const [u] = await D().insert(S().users).values({ email: `${key}@t.local`, name: key, passwordHash: "x", ...over }).returning();
  ids[key] = u.id;
}
const readyPost = async (over: Partial<typeof dbm.schema.posts.$inferInsert> = {}) => {
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: "x/y.jpg", mime: "image/jpeg" }).returning();
  const [p] = await D().insert(S().posts).values({ format: "post", language: "ru", caption: "Новая сессия холода", status: "ready", outputAssetIds: [a.id], business: "polar", ...over }).returning();
  return p;
};
const pending = async () => D().select().from(S().approvals).where(eq(S().approvals.status, "pending"));

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  mut = await import("@/lib/mutate");
  ap = await import("@/lib/approvals");
  ap.registerKind("task.stuck", { label: "Застряло", primary: "Принять", group: "Тест" }); // a kind from the batch white list
  feed = await import("@/lib/decisions/feed");
  auth = await import("@/lib/auth");
});

// Leave the shared test database clean for the other test files.
afterAll(async () => { await D().execute(sql`truncate approvals, ai_proposals, users, tasks, notifications, audit_log, domain_events, settings, posts, post_events, assets, quotes, orders, contacts, campaigns restart identity cascade`); });

beforeEach(async () => {
  await D().execute(sql`truncate approvals, ai_proposals, users, tasks, notifications, audit_log, domain_events, settings, posts, post_events, assets, quotes, orders, contacts, campaigns restart identity cascade`);
  enqueued.length = 0;
  await mkUser("owner", { role: "owner" });
  await mkUser("approver", { role: "manager", canApprove: true, approveLimitCents: 500_000 });
  await mkUser("manager", { role: "manager" });
  await mkUser("staff", { role: "staff" });
});

describe("«Решения»: approvals and failures in the queue", () => {
  it("«Ждут меня» holds approvals for those who may decide, sorted red → yellow → green; the badge counts the same", async () => {
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.a", entity: null, title: "зелёное", payload: {}, risk: "low", requestedBy: null }));
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.b", entity: null, title: "красное", payload: {}, risk: "high", requestedBy: null, amountCents: 100_000 }));
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.c", entity: null, title: "жёлтое", payload: {}, risk: "medium", requestedBy: null }));
    const owner = await sess(ids.owner);
    const items = await feed.decisionsFeed(owner, "mine");
    expect(items.filter((i) => i.kind === "approval").map((i) => i.title)).toEqual(["красное", "жёлтое", "зелёное"]);
    expect(await feed.decisionsCount(owner)).toBe(3);
    expect((await feed.decisionsTabCounts(owner)).mine).toBe(3);
    // the approver has a limit: the big one is not theirs; a manager without the right and staff see none
    expect((await feed.decisionsFeed(await sess(ids.approver), "mine")).filter((i) => i.kind === "approval")).toHaveLength(3);
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.d", entity: null, title: "дорогое", payload: {}, risk: "high", requestedBy: null, amountCents: 900_000 }));
    expect((await feed.decisionsFeed(await sess(ids.approver), "mine")).filter((i) => i.kind === "approval")).toHaveLength(3);
    expect(await feed.decisionsCount(await sess(ids.manager))).toBe(0);
    expect(await feed.decisionsCount(await sess(ids.staff))).toBe(0);
  });

  it("the author does not see their own request in their queue; the request notification is not duplicated as an FYI", async () => {
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.a", entity: null, title: "моё", payload: {}, risk: "low", requestedBy: ids.approver }));
    const a = await sess(ids.approver);
    expect((await feed.decisionsFeed(a, "mine")).filter((i) => i.kind === "approval")).toHaveLength(0);
    expect((await feed.decisionsFeed(await sess(ids.owner), "mine")).filter((i) => i.kind === "approval")).toHaveLength(1);
    // deciding by link is refused by the author rule; the card offers «Отозвать запрос»
    const [row] = await pending();
    await expect(mut.withTx((tx) => ap.decideApproval(tx, row.id, "approve", mut.userActor(ids.approver)))).rejects.toThrow(/Свой запрос/);
    const all = await feed.decisionsFeed(await sess(ids.owner), "all");
    expect(all.filter((i) => i.kind === "info")).toHaveLength(0);
  });

  it("snoozed approvals leave the queue until the time; handed over ones go to the new owner only", async () => {
    const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.a", entity: null, title: "x", payload: {}, risk: "low", requestedBy: null }));
    await mut.withTx((tx) => ap.snoozeApproval(tx, a.id, { until: new Date(Date.now() + 60 * MIN) }, mut.userActor(ids.owner)));
    expect(await feed.decisionsCount(await sess(ids.owner))).toBe(0);
    await D().update(S().approvals).set({ snoozedUntil: null }).where(eq(S().approvals.id, a.id));
    await mut.withTx((tx) => ap.handOverApproval(tx, a.id, ids.approver, mut.userActor(ids.owner)));
    expect(await feed.decisionsCount(await sess(ids.owner))).toBe(0);
    expect(await feed.decisionsCount(await sess(ids.approver))).toBe(1);
  });

  it("«Решено» shows who decided and how; «Истекло» shows the reason", async () => {
    const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.a", entity: null, title: "решённое", payload: {}, risk: "low", requestedBy: null }));
    const b = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.a", entity: null, title: "забытое", payload: {}, risk: "low", requestedBy: null, expiresAt: new Date(Date.now() + MIN) }));
    await ap.decide(await sess(ids.owner), a.id, "approve");
    await ap.sweepApprovals(new Date(Date.now() + 5 * MIN));
    const owner = await sess(ids.owner);
    const res = (await feed.decisionsFeed(owner, "resolved")).find((i) => i.kind === "approval")!;
    expect(res.approval).toMatchObject({ title: "решённое", status: "approved", decidedByName: "owner", decidedVia: "web" });
    const exp = (await feed.decisionsFeed(owner, "expired")).find((i) => i.approval?.id === b.id)!;
    expect(exp.approval).toMatchObject({ status: "expired" });
    expect(exp.approval!.closedReason).toMatch(/Срок вышел/);
  });

  it("failures: only the owner sees them; «✓ Видел» removes them; a failed execution shows up with its reason", async () => {
    await D().insert(S().domainEvents).values({ name: "task.created", failedAt: new Date(), error: "boom", attempts: 5 });
    ap.registerKind("test.boom2", { label: "Сбой", primary: "Ок", group: "Тест", run: async () => { throw new Error("канал отключён"); } });
    const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.boom2", entity: null, title: "падающее", payload: {}, risk: "low", requestedBy: null }));
    await ap.decide(await sess(ids.owner), a.id, "approve");
    const owner = await sess(ids.owner);
    const fails = (await feed.decisionsFeed(owner, "mine")).filter((i) => i.kind === "failure");
    expect(fails.map((f) => f.title).sort()).toEqual(["Не выполнено: падающее", "Сбой обработки: task.created"]);
    expect(fails.find((f) => f.failure?.source === "approval")!.failure!.body).toMatch(/канал отключён/);
    expect(await feed.decisionsCount(owner)).toBe(2);
    expect((await feed.decisionsFeed(await sess(ids.approver), "mine")).filter((i) => i.kind === "failure")).toHaveLength(0);
    const ev = fails.find((f) => f.failure?.source === "event")!;
    await mut.withTx((tx) => mut.mutate(tx, { entityType: "domain_event", entityId: ev.id.split(":")[2] ?? ev.id.replace("failure:event:", ""), changes: { seen: [null, true] }, actor: mut.userActor(ids.owner) }));
    expect((await feed.decisionsFeed(owner, "mine")).filter((i) => i.kind === "failure")).toHaveLength(1);
  });

  it("a kind filter works with approval kinds (the old content/approvals redirect target)", async () => {
    await readyPost();
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.a", entity: null, title: "другое", payload: {}, risk: "low", requestedBy: null }));
    const owner = await sess(ids.owner);
    const only = await feed.decisionsFeed(owner, "mine", { kind: "post.publish" });
    expect(only).toHaveLength(1);
    expect(only[0].approval!.kind).toBe("post.publish");
  });
});

describe("posts → post.publish", () => {
  it("a ready post gets one approval (no notifications spam); approving it schedules the publication", async () => {
    const p = await readyPost();
    const owner = await sess(ids.owner);
    expect(await feed.decisionsCount(owner)).toBe(1); // counted before the first sync
    await feed.decisionsFeed(owner, "mine");
    await feed.decisionsFeed(owner, "mine"); // idempotent
    const list = await pending();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "post.publish", entityType: "post", entityId: p.id, risk: "low", business: "polar" });
    expect(list[0].checks.every((c) => c.ok)).toBe(true);
    expect(await D().select().from(S().notifications)).toHaveLength(0);
    const r = await ap.decide(owner, list[0].id, "approve", { editedPayload: { when: "now" } });
    expect(r.settled).toBe("done");
    expect((await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0].status).toBe("approved");
    expect(enqueued.at(-1)?.name).toBe("publish-post");
  });

  it("the Telegram/editor path (approvePost / rejectPost) closes the approval from the side", async () => {
    const posts = await import("@/lib/posts");
    const a = await readyPost(), b = await readyPost({ caption: "Второй" });
    await feed.decisionsFeed(await sess(ids.owner), "mine");
    await posts.approvePost(a.id, "now", "Telegram");
    await posts.rejectPost(b.id, "Telegram");
    const rows = await D().select().from(S().approvals);
    expect(rows.find((r) => r.entityId === a.id)).toMatchObject({ status: "approved", decidedVia: "telegram" });
    expect(rows.find((r) => r.entityId === b.id)).toMatchObject({ status: "rejected" });
    expect(await pending()).toHaveLength(0);
  });

  it("a post that left «ready» elsewhere leaves the queue; editing the caption makes the approval stale", async () => {
    const p = await readyPost();
    await ap.syncPostApprovals();
    const [row] = await pending();
    await D().update(S().posts).set({ caption: "Совсем другой текст" }).where(eq(S().posts.id, p.id));
    expect(await ap.isStale(row)).toBe(true);
    expect((await ap.decide(await sess(ids.owner), row.id, "approve")).outcome).toBe("stale");
    await D().update(S().posts).set({ status: "draft" }).where(eq(S().posts.id, p.id));
    await ap.syncPostApprovals();
    expect(await pending()).toHaveLength(0);
    expect((await D().select().from(S().approvals).where(eq(S().approvals.id, row.id)))[0].status).toBe("superseded");
  });

  it("an owner's own post is not «his request»; an SMM's post is", async () => {
    const [smm] = await D().insert(S().users).values({ email: "smm@t.local", name: "smm", passwordHash: "x", role: "staff", job: "smm" }).returning();
    await readyPost({ createdBy: ids.owner });
    await readyPost({ createdBy: smm.id, caption: "От SMM" });
    await ap.syncPostApprovals();
    const rows = await pending();
    expect(rows.find((r) => r.title.includes("Новая сессия"))!.requestedBy).toBeNull();
    expect(rows.find((r) => r.title.includes("От SMM"))!.requestedBy).toBe(smm.id);
  });
});

describe("quotes and campaigns: thresholds from settings", () => {
  async function quoteWith(lines: { title: string; qty: number; unit: string; price: number }[], discountPercent = 0) {
    const [c] = await D().insert(S().contacts).values({ name: "Анна", businesses: ["homestory"] }).returning();
    const n = 7000 + Math.floor(Math.random() * 900_000);
    const [o] = await D().insert(S().orders).values({ number: n, kind: "sewing", contactId: c.id }).returning();
    const [q] = await D().insert(S().quotes).values({ orderId: o.id, number: `${n}-1`, lines, discountPercent: String(discountPercent), token: `t${Math.random()}`.slice(2) + "xxxxxxxxxxxxxxxxxxxxxx" }).returning();
    return q;
  }
  const L = (price: number) => [{ title: "Шторы", qty: 1, unit: "шт", price }];

  it("over the amount threshold: a manager without the right asks, the owner sends at once", async () => {
    const q = await quoteWith(L(1800));
    const gate = await ap.gateQuoteSend(await sess(ids.manager), q.id);
    expect(gate).toMatchObject({ kind: "quote.send", risk: "high", requestedBy: ids.manager });
    expect(gate!.amountCents).toBeGreaterThan(150_000);
    expect(gate!.checks.some((c) => !c.ok)).toBe(true);
    expect((await D().select().from(S().quotes).where(eq(S().quotes.id, q.id)))[0].status).toBe("draft");
    expect(await ap.gateQuoteSend(await sess(ids.owner), q.id)).toBeNull();
    // the approver with a 5 000 € limit may send 1 800 € himself, but not 6 000 €
    expect(await ap.gateQuoteSend(await sess(ids.approver), q.id)).toBeNull();
    const big = await quoteWith(L(6000));
    expect(await ap.gateQuoteSend(await sess(ids.approver), big.id)).not.toBeNull();
  });

  it("approving sends the quote exactly as it was; editing it after the request makes it «Устарел»", async () => {
    const q = await quoteWith(L(1800));
    const gate = (await ap.gateQuoteSend(await sess(ids.manager), q.id))!;
    const r = await ap.decide(await sess(ids.owner), gate.id, "approve");
    expect(r.settled).toBe("done");
    expect((await D().select().from(S().quotes).where(eq(S().quotes.id, q.id)))[0].status).toBe("sent");
    const q2 = await quoteWith(L(1900));
    const g2 = (await ap.gateQuoteSend(await sess(ids.manager), q2.id))!;
    await D().update(S().quotes).set({ lines: L(1000) }).where(eq(S().quotes.id, q2.id));
    expect((await ap.decide(await sess(ids.owner), g2.id, "approve")).outcome).toBe("stale");
    expect((await D().select().from(S().quotes).where(eq(S().quotes.id, q2.id)))[0].status).toBe("draft");
  });

  it("a discount above the threshold alone gives kind «discount»; below both — no approval; the thresholds are editable", async () => {
    const d = await quoteWith(L(500), 15);
    expect(await ap.gateQuoteSend(await sess(ids.manager), d.id)).toMatchObject({ kind: "discount", risk: "medium" });
    const fine = await quoteWith(L(500), 10);
    expect(await ap.gateQuoteSend(await sess(ids.manager), fine.id)).toBeNull();
    await ap.setApprovalPolicy({ thresholds: { discount_pct: 5 } });
    expect(await ap.gateQuoteSend(await sess(ids.manager), fine.id)).toMatchObject({ kind: "discount" });
  });

  it("an already sent quote is never gated; an approved campaign goes to the queue once", async () => {
    const q = await quoteWith(L(5000));
    await D().update(S().quotes).set({ status: "sent" }).where(eq(S().quotes.id, q.id));
    expect(await ap.gateQuoteSend(await sess(ids.manager), q.id)).toBeNull();
    const [c] = await D().insert(S().campaigns).values({ business: "polar", name: "Осень", channel: "whatsapp", text: "Скидка" }).returning();
    const gate = (await ap.gateCampaignSend(await sess(ids.manager), c.id))!;
    expect(gate.kind).toBe("campaign.send");
    expect(await ap.gateCampaignSend(await sess(ids.owner), c.id)).toBeNull();
    await ap.decide(await sess(ids.owner), gate.id, "approve");
    expect((await D().select().from(S().campaigns).where(eq(S().campaigns.id, c.id)))[0].status).toBe("scheduled");
    expect(enqueued.filter((e) => e.name === "send-campaign")).toHaveLength(1);
  });

  it("expense/refund thresholds: a refund of any size asks, a small expense does not", async () => {
    const m = await sess(ids.manager);
    expect(await ap.gateAmount(m, "expense", { title: "Ткань", amountCents: 9_000 })).toBeNull();
    expect(await ap.gateAmount(m, "expense", { title: "Ткань", amountCents: 20_000 })).toMatchObject({ kind: "expense", risk: "high" });
    expect(await ap.gateAmount(m, "refund", { title: "Возврат", amountCents: 500, entity: { type: "payment", id: "p1" } })).toMatchObject({ kind: "refund" });
    expect(await ap.gateAmount(await sess(ids.owner), "refund", { title: "Возврат", amountCents: 500 })).toBeNull();
  });
});

describe("T3: 12 items to an empty queue in a few taps, a time-out and the author rule", () => {
  it("9 green + 3 others: one batch tap, then 3 single decisions; the queue is empty", async () => {
    for (let i = 0; i < 9; i++) {
      const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "task.stuck", entity: null, title: `пост ${i}`, payload: {}, risk: "low", requestedBy: null, dedupeKey: `g${i}` }));
      await D().update(S().approvals).set({ createdAt: new Date(Date.now() - 20 * MIN) }).where(eq(S().approvals.id, a.id));
    }
    for (let i = 0; i < 2; i++) await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.b", entity: null, title: `КП ${i}`, payload: {}, risk: "high", amountCents: 200_000, requestedBy: ids.manager, dedupeKey: `r${i}` }));
    await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.c", entity: null, title: "жёлтое", payload: {}, risk: "medium", requestedBy: null }));
    const owner = await sess(ids.owner);
    expect(await feed.decisionsCount(owner)).toBe(12);
    const views = await ap.approvalViews(owner, await ap.pendingApprovalsFor(owner));
    const greens = views.filter((v) => v.green).map((v) => v.id);
    expect(greens).toHaveLength(9);
    let taps = 0;
    const b = await ap.decideBatch(owner, greens); taps++;
    expect(b.approved).toHaveLength(9);
    expect(await feed.decisionsCount(owner)).toBe(3);
    for (const v of views.filter((x) => !x.green)) { await ap.decide(owner, v.id, "approve"); taps++; }
    expect(await feed.decisionsCount(owner)).toBe(0);
    expect(taps).toBe(4);
    expect((await ap.sweepApprovals(new Date(Date.now() + 11 * MIN))).settled).toBe(9);
  });

  it("expired → «Истекло» and not executed; the author cannot approve themselves", async () => {
    const ran: string[] = [];
    ap.registerKind("test.ran", { label: "t", primary: "ok", group: "t", run: async (a) => { ran.push(a.id); } });
    const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.ran", entity: null, title: "старое", payload: {}, risk: "low", requestedBy: null, expiresAt: new Date(Date.now() + MIN) }));
    const own = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.ran", entity: null, title: "своё", payload: {}, risk: "low", requestedBy: ids.approver }));
    await expect(ap.decide(await sess(ids.approver), own.id, "approve")).rejects.toThrow(/Свой запрос/);
    const later = new Date(Date.now() + 2 * MIN);
    await ap.sweepApprovals(later);
    const row = (await D().select().from(S().approvals).where(eq(S().approvals.id, a.id)))[0];
    expect(row.status).toBe("expired");
    await expect(ap.decide(await sess(ids.owner), a.id, "approve")).rejects.toThrow(/Уже не ждёт решения: истекло/);
    expect(ran).toHaveLength(0);
  });
});
