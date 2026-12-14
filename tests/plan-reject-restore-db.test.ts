/**
 * Incident 14.12: «Отклонить» on the plan dropped all ideas of the week in one click. «Вернуть план» (`restoreRejectedPlan`, plan API
 * `restoreRun`) brings back exactly the ideas the rejection dropped (not ideas dropped by hand earlier), sets the run back to `done`
 * and puts a new pending card into «Решения». Rights and business scope like «Запросить снова». Private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel", publishPost: "publish-post", renderPost: "render-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let plan: typeof import("@/lib/content/d/plan");
let planData: typeof import("@/lib/content/d/plan-data");
let consumers: typeof import("@/lib/engine/consumers");
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await import("@/lib/content/kinds");
  await import("@/lib/approvals/registry");
  await import("@/lib/content/d/rules"); // registers the consumer `content.plan_rejected`
  plan = await import("@/lib/content/d/plan");
  planData = await import("@/lib/content/d/plan-data");
  consumers = await import("@/lib/engine/consumers");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetAiDb(); });

type Sess = import("@/lib/auth").Session;
async function owner(): Promise<Sess> {
  const u = (await D().insert(S().users).values({ email: "o@t.l", name: "Owner", passwordHash: "x", role: "owner", job: "owner" as never }).returning())[0]!;
  return { userId: u.id, role: "owner", name: "Owner", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
}
const as = (s: Sess, patch: Partial<Sess>): Sess => ({ ...s, ...patch }) as Sess;
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date());
const plusDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** A finished HomeStory plan run of this week with `n` proposals and one idea of the run the person had dropped by hand before. */
async function seedRun(n = 4) {
  const from = today();
  const [run] = await D().insert(S().planRuns).values({ businesses: ["homestory"], status: "done", params: { from, days: 7, weeks: 1, trial: false, remainingWeeks: 0, goal: "" } } as never).returning();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [row] = await D().insert(S().contentIdeas).values({ business: "homestory", title: `Идея ${i + 1}`, format: "carousel", pillar: "education", hook: "h", cta: "", status: "new", source: "plan", planRunId: run!.id, plannedAt: new Date(`${plusDays(from, i)}T10:00:00Z`) } as never).returning();
    ids.push(row!.id);
  }
  const [manual] = await D().insert(S().contentIdeas).values({ business: "homestory", title: "Убрана вручную раньше", format: "post", pillar: "education", hook: "h", cta: "", status: "dropped", used: true, source: "plan", planRunId: run!.id, updatedAt: new Date(Date.now() - 3_600_000) } as never).returning();
  await D().update(S().planRuns).set({ result: { perBusiness: { homestory: { mode: "ai", ideaIds: ids } }, from, days: 7 } }).where(eq(S().planRuns.id, run!.id));
  await planData.requestPlanCard(run!.id);
  return { runId: run!.id, ids, manualId: manual!.id };
}
async function pendingCard(runId: string) {
  return (await D().select().from(S().approvals).where(and(eq(S().approvals.kind, "content.plan"), eq(S().approvals.entityId, runId), eq(S().approvals.status, "pending"))))[0] ?? null;
}
async function reject(s: Sess, runId: string) {
  const ap = (await pendingCard(runId))!;
  const { decideApproval } = await import("@/lib/approvals/service");
  const { withTx, userActor } = await import("@/lib/mutate");
  await withTx((tx) => decideApproval(tx, ap.id, "reject", userActor(s.userId)));
  return ap.id;
}
/** What the worker does after the «Нет»: the consumer of `approval.decided`. */
async function runConsumer(approvalId: string) {
  for (const c of consumers.consumersFor("approval.decided").filter((x) => x.key === "content.plan_rejected")) {
    await c.run({ id: 1, name: "approval.decided", entityType: "approval", entityId: approvalId, payload: { kind: "content.plan", decision: "reject" } } as never);
  }
}
const statuses = async (ids: string[]) => Object.fromEntries((await D().select().from(S().contentIdeas)).filter((r) => ids.includes(r.id)).map((r) => [r.id, `${r.status}${r.used ? ":used" : ""}`]));

describe("«Вернуть план» after a rejected plan (DB)", () => {
  it("the rejection records the dropped ideas; restore brings back exactly them, the run is done again, a new pending card exists", async () => {
    const s = await owner();
    const { runId, ids, manualId } = await seedRun(4);
    const oldCard = await reject(s, runId);
    await runConsumer(oldCard);
    const [rejected] = await D().select().from(S().planRuns).where(eq(S().planRuns.id, runId));
    expect(rejected!.status).toBe("rejected");
    expect(((rejected!.params as { rejection?: { ideaIds: string[] } }).rejection?.ideaIds ?? []).sort()).toEqual([...ids].sort());
    expect(Object.values(await statuses(ids))).toEqual(["dropped:used", "dropped:used", "dropped:used", "dropped:used"]);

    // the plan screen offers «Вернуть план» for it
    const offer = await plan.latestRejectedRun(s);
    expect(offer).toMatchObject({ runId, businesses: ["homestory"], ideas: 4, from: today() });

    const r = await plan.restoreRejectedPlan(s, runId);
    expect(r.restored).toBe(4);
    expect(Object.values(await statuses(ids))).toEqual(["new", "new", "new", "new"]);
    expect((await statuses([manualId]))[manualId]).toBe("dropped:used"); // dropped by hand before: stays «убранной»
    const [back] = await D().select().from(S().planRuns).where(eq(S().planRuns.id, runId));
    expect(back!.status).toBe("done");
    expect((back!.params as Record<string, unknown>).rejection).toBeUndefined();
    const card = await pendingCard(runId);
    expect(card).not.toBeNull();
    expect(card!.id).not.toBe(oldCard);
    expect(r.approvalId).toBe(card!.id);
    // the plan screen shows the waiting banner again, the rejected banner is gone
    expect((await plan.latestOpenRun(s))?.run.id).toBe(runId);
    expect(await plan.latestRejectedRun(s)).toBeNull();
    // audit: the run and every idea
    const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, runId));
    expect(audit.some((a) => JSON.stringify(a.changes).includes("restoredIdeas"))).toBe(true);
    // the restored plan can be approved (the new card is not «stale»)
    const { decideApproval } = await import("@/lib/approvals/service");
    const { withTx, userActor } = await import("@/lib/mutate");
    const d = await withTx((tx) => decideApproval(tx, card!.id, "approve", userActor(s.userId)));
    expect(d.outcome).toBe("approved");
  });

  it("a second restore and a restore of a waiting plan are refused (409)", async () => {
    const s = await owner();
    const { runId } = await seedRun(2);
    await expect(plan.restoreRejectedPlan(s, runId)).rejects.toMatchObject({ httpStatus: 409 });
    const card = await reject(s, runId);
    await runConsumer(card);
    await plan.restoreRejectedPlan(s, runId);
    await expect(plan.restoreRejectedPlan(s, runId)).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("«Отменить» before the worker dropped the ideas: only a new card; the late consumer leaves the restored plan alone", async () => {
    const s = await owner();
    const { runId, ids } = await seedRun(3);
    const oldCard = await reject(s, runId);
    const r = await plan.restoreRejectedPlan(s, runId);
    expect(r.restored).toBe(0);
    expect(await pendingCard(runId)).not.toBeNull();
    await runConsumer(oldCard); // the consumer of the old «Нет» comes late
    expect(Object.values(await statuses(ids))).toEqual(["new", "new", "new"]);
    expect((await D().select().from(S().planRuns).where(eq(S().planRuns.id, runId)))[0]!.status).toBe("done");
  });

  it("runs rejected before this deploy (no recorded ids): the ideas dropped at or after the rejection come back, earlier ones stay", async () => {
    const s = await owner();
    const { runId, ids, manualId } = await seedRun(3);
    const card = await reject(s, runId);
    const [ap] = await D().select().from(S().approvals).where(eq(S().approvals.id, card));
    // the old consumer: no `rejection` on the run, ideas dropped a moment after the decision
    await D().update(S().contentIdeas).set({ status: "dropped", used: true, updatedAt: new Date(ap!.decidedAt!.getTime() + 1500) }).where(and(eq(S().contentIdeas.planRunId, runId), eq(S().contentIdeas.status, "new")));
    await D().update(S().planRuns).set({ status: "rejected" }).where(eq(S().planRuns.id, runId));
    const r = await plan.restoreRejectedPlan(s, runId);
    expect(r.restored).toBe(3);
    expect(Object.values(await statuses(ids))).toEqual(["new", "new", "new"]);
    expect((await statuses([manualId]))[manualId]).toBe("dropped:used");
  });

  it("rights and business: another business → not found; no content.write → 403; a newer plan of the week → 409", async () => {
    const s = await owner();
    const { runId } = await seedRun(2);
    const card = await reject(s, runId);
    await runConsumer(card);
    await expect(plan.restoreRejectedPlan(as(s, { businesses: ["polar"] }), runId)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(plan.restoreRejectedPlan(as(s, { role: "viewer" } as never), runId)).rejects.toMatchObject({ httpStatus: 403 });
    expect(await plan.latestRejectedRun(as(s, { businesses: ["polar"] }))).toBeNull();
    // a new plan of the same week was built after the rejection: the old one does not come back over it
    await D().insert(S().planRuns).values({ businesses: ["homestory"], status: "done", params: { from: today(), days: 7 } } as never);
    await expect(plan.restoreRejectedPlan(s, runId)).rejects.toMatchObject({ httpStatus: 409 });
    // round 6: the plate stays on that week but offers no «Вернуть план» — «На эту неделю уже есть новый план»
    expect(await plan.latestRejectedRun(s)).toMatchObject({ runId, newer: true });
    // nothing changed
    expect((await D().select().from(S().planRuns).where(eq(S().planRuns.id, runId)))[0]!.status).toBe("rejected");
  });
});
