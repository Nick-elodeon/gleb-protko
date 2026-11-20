/**
 * П3 волна 2: `ExecState` читает `ai_proposals.status` (03-spec §4.3, §7.4): тень владельцу не показывается,
 * executing / done / failed / reverted / needs_manual видны честно, без обещаний отмены, которых нет.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { execState, type ExecInput } from "@/lib/approvals/exec-state";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const NOW = new Date("2026-11-20T10:00:00Z");
const base = (over: Partial<ExecInput> = {}): ExecInput => ({
  kind: "ads.pause", status: "approved", decidedAt: new Date("2026-11-20T09:50:00Z"), undoUntil: null, executedAt: null, execError: null, reversible: true, ...over,
});
const prop = (status: string, over: Partial<NonNullable<ExecInput["proposal"]>> = {}) => ({ status, undoUntil: null, executedAt: null, error: null, at: new Date("2026-11-20T09:55:00Z"), ...over });

describe("execState with the proposal behind the card (pure)", () => {
  it("shadow is never shown to the owner, whatever the approval says", () => {
    expect(execState(base({ status: "pending", proposal: prop("shadow") }), NOW)).toBeNull();
    expect(execState(base({ proposal: prop("shadow") }), NOW)).toBeNull();
  });
  it("executing inside the undo window counts down and offers undo; after the window it is «в очереди»", () => {
    const v = execState(base({ proposal: prop("executing", { undoUntil: new Date("2026-11-20T10:04:41Z") }) }), NOW)!;
    expect(v).toMatchObject({ state: "undo_window", text: "Выполнится через 4:41" });
    expect(execState(base({ proposal: prop("executing", { undoUntil: new Date("2026-11-20T09:59:00Z") }) }), NOW)!.state).toBe("scheduled");
  });
  it("done: the proposal's executedAt is the truth even when the approval row has none; irreversible says so", () => {
    const at = new Date("2026-11-20T09:57:00Z");
    expect(execState(base({ proposal: prop("done", { executedAt: at }) }), NOW)).toMatchObject({ state: "done", text: "Сделано 11:57" });
    expect(execState(base({ kind: "post.publish", reversible: false, proposal: prop("done", { executedAt: at }) }), NOW)).toMatchObject({ state: "done_irreversible", text: "Опубликовано 11:57 · вернуть нельзя" });
  });
  it("failed names the reason and says nothing was done; a stale approval error does not hide a finished proposal", () => {
    expect(execState(base({ proposal: prop("failed", { error: "Meta отклонила запрос" }) }), NOW)).toMatchObject({ state: "failed", text: "Не удалось: Meta отклонила запрос. Ничего не выполнено" });
    expect(execState(base({ execError: "старая ошибка", proposal: prop("done", { executedAt: NOW }) }), NOW)!.state).toBe("done");
  });
  it("reverted is «было сделано и откачено», not «ничего не сделано»", () => {
    const v = execState(base({ proposal: prop("reverted") }), NOW)!;
    expect(v.state).toBe("cancelled");
    expect(v.text).toBe("Было сделано и откачено в 11:55");
    expect(v.text).not.toMatch(/ничего не сделано/);
  });
  it("needs_manual asks for the person's step with the kind's own words", () => {
    expect(execState(base({ proposal: prop("needs_manual") }), NOW)).toMatchObject({ state: "needs_manual", text: expect.stringContaining("Ads Manager") });
  });
  it("cancelled in the undo window: nothing done", () => {
    expect(execState(base({ proposal: prop("cancelled") }), NOW)).toMatchObject({ state: "cancelled", text: "Отменено в 11:55 — ничего не сделано" });
  });
  it("no proposal: the old behaviour is untouched", () => {
    expect(execState(base({ executedAt: new Date("2026-11-20T09:58:00Z") }), NOW)).toMatchObject({ state: "done", text: "Сделано 11:58" });
    expect(execState(base(), NOW)!.state).toBe("scheduled");
  });
});

describe("approvalViews reads ai_proposals by approval_id", () => {
  let dbm: typeof import("@/lib/db");
  let ap: typeof import("@/lib/approvals");
  let feed: typeof import("@/lib/decisions/feed");
  let sess: import("@/lib/auth").Session;
  const D = () => dbm.db();
  const S = () => dbm.schema;
  beforeAll(async () => {
    dbm = await import("@/lib/db"); ap = await import("@/lib/approvals"); feed = await import("@/lib/decisions/feed");
    await resetDb();
  });
  afterAll(async () => { await D().execute(sql`truncate approvals, ai_proposals, users restart identity cascade`); });
  beforeEach(async () => {
    await D().execute(sql`truncate approvals, ai_proposals, users, notifications, audit_log, domain_events, settings restart identity cascade`);
    const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "o", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
    sess = await (await import("@/lib/auth")).sessionFromUser(u);
  });
  const card = async (status: string, over: Record<string, unknown> = {}, apStatus: "pending" | "approved" = "approved") => {
    const [a] = await D().insert(S().approvals).values({ kind: "ads.pause", title: `t-${status}`, payload: {}, risk: "low", reversible: "yes", status: apStatus, decidedAt: apStatus === "approved" ? new Date() : null, decidedBy: sess.userId } as never).returning();
    await D().insert(S().aiProposals).values({ agentKey: "a", fn: "ads.pause", payload: {}, status, approvalId: a.id, dedupeKey: `d:${a.id}`, ...over } as never);
    return a;
  };
  const view = async (a: { id: string }) => (await ap.approvalViews(sess, [(await D().select().from(S().approvals).where(eq(S().approvals.id, a.id)))[0]]))[0];

  it("each status shows honestly on the view", async () => {
    expect((await view(await card("failed", { blockedReason: "Meta отклонила" }))).exec).toMatchObject({ state: "failed", text: expect.stringContaining("Meta отклонила") });
    expect((await view(await card("reverted"))).exec?.state).toBe("cancelled");
    expect((await view(await card("needs_manual"))).exec?.state).toBe("needs_manual");
    expect((await view(await card("done", { executedAt: new Date() }))).exec?.state).toBe("done");
    expect((await view(await card("executing", { undoUntil: new Date(Date.now() + 240_000) }))).exec?.state).toBe("undo_window");
  });

  it("a card with a shadow proposal behind it is hidden from the owner's feed and exposes the proposal id otherwise", async () => {
    const sh = await card("shadow", {}, "pending");
    const pe = await card("pending", {}, "pending");
    const views = await ap.approvalViews(sess, await ap.pendingApprovalsFor(sess));
    expect(views.find((v) => v.id === sh.id)?.shadow).toBe(true);
    const { ready } = feed.partitionReady(views);
    expect(ready.map((v) => v.id)).toEqual([pe.id]);
    expect(views.find((v) => v.id === pe.id)?.proposalId).toBeTruthy();
  });
});
