/**
 * Round 9 (tester 5/10): «Взять в план» never puts a proposal on a time that has passed — a feed idea moves to the business's nearest free
 * posting slot, a Threads text keeps its hour on the nearest day ahead; the answer names the new time. Built on the round-8 fixtures.
 *
 * Round 8 (owner 14.12): the AI's proposals of a plan that waits for a decision are NOT in the calendar grid; they wait in «Предложения ИИ»
 * under it. «Взять в план» accepts one (it moves into the calendar at its time, the others stay proposals, the plan card stays pending),
 * «Убрать» drops one (it comes back as a proposal), taking everything = the plan approved, «Отклонить все…» + «Вернуть план», and the
 * «Ждут вас» card reads «Предложения ИИ: N на {даты}». Rights as for the plan card. Private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel", publishPost: "publish-post", renderPost: "render-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let P: typeof import("@/lib/content/d/plan-proposals");
let plan: typeof import("@/lib/content/d/plan");
let planData: typeof import("@/lib/content/d/plan-data");
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await import("@/lib/content/kinds");
  await import("@/lib/approvals/registry");
  await import("@/lib/content/d/rules");
  P = await import("@/lib/content/d/plan-proposals");
  plan = await import("@/lib/content/d/plan");
  planData = await import("@/lib/content/d/plan-data");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetAiDb(); });

type Sess = import("@/lib/auth").Session;
async function owner(): Promise<Sess> {
  const u = (await D().insert(S().users).values({ email: "o@t.l", name: "Owner", passwordHash: "x", role: "owner", job: "owner" as never }).returning())[0]!;
  return { userId: u.id, role: "owner", name: "Owner", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
}
async function staff(): Promise<Sess> {
  const u = (await D().insert(S().users).values({ email: "s@t.l", name: "Staff", passwordHash: "x", role: "staff", job: "smm" as never }).returning())[0]!;
  return { userId: u.id, role: "staff", name: "Staff", job: "smm", businesses: ["homestory"], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} } as never;
}
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date());
const plusDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mondayOf = (ymd: string) => { const d = new Date(`${ymd}T12:00:00Z`); return plusDays(ymd, -((d.getUTCDay() + 6) % 7)); };

/** A HomeStory plan of NEXT week waiting for its decision: `n` feed proposals + one Threads text of the plan, and its pending card. */
async function seedRun(n = 3) {
  const from = mondayOf(plusDays(today(), 7));
  const [run] = await D().insert(S().planRuns).values({ businesses: ["homestory"], status: "done", params: { from, days: 7, weeks: 1, trial: false, remainingWeeks: 0, goal: "" } } as never).returning();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [row] = await D().insert(S().contentIdeas).values({ business: "homestory", title: `Идея ${i + 1}`, format: "carousel", pillar: "education", hook: "Первая фраза", cta: "", status: "new", source: "plan", planRunId: run!.id, plannedAt: new Date(`${plusDays(from, i)}T08:00:00Z`) } as never).returning();
    ids.push(row!.id);
  }
  const [th] = await D().insert(S().contentIdeas).values({ business: "homestory", title: "Threads", format: "post", pillar: "education", hook: "", cta: "", status: "new", source: "threads", planRunId: run!.id, plannedAt: new Date(`${plusDays(from, 1)}T17:00:00Z`), details: { threads: { origin: "plan", weekStart: from, text: "Готовый текст" } } } as never).returning();
  await D().update(S().planRuns).set({ result: { perBusiness: { homestory: { mode: "ai", ideaIds: ids } }, from, days: 7 } }).where(eq(S().planRuns.id, run!.id));
  await planData.requestPlanCard(run!.id);
  return { runId: run!.id, ids, threadsId: th!.id, from };
}

describe("round 9: a proposal whose time has passed", () => {
  it("«Взять в план» moves it ahead (the answer says where); a proposal still ahead keeps its time", async () => {
    const s = await owner();
    const { ids, threadsId } = await seedRun(2);
    const past = new Date(Date.now() - 3 * 3600_000);
    await D().update(S().contentIdeas).set({ plannedAt: past }).where(eq(S().contentIdeas.id, ids[0]!));
    await D().update(S().contentIdeas).set({ plannedAt: new Date(Date.now() - 26 * 3600_000) }).where(eq(S().contentIdeas.id, threadsId));
    const keep = (await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, ids[1]!)))[0]!.plannedAt!;
    const r = await P.acceptProposals(s, [ids[0]!, ids[1]!, threadsId]);
    expect(r.accepted).toBe(3);
    const row = async (id: string) => (await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, id)))[0]!;
    const moved = await row(ids[0]!);
    expect(moved.status).toBe("planned");
    expect(moved.plannedAt!.getTime()).toBeGreaterThan(Date.now());
    const th = await row(threadsId);
    expect(th.plannedAt!.getTime()).toBeGreaterThan(Date.now());
    expect(th.plannedAt!.getUTCHours()).toBe(new Date(Date.now() - 26 * 3600_000).getUTCHours()); // same hour, a day ahead
    expect((await row(ids[1]!)).plannedAt!.getTime()).toBe(keep.getTime());
    expect(r.moved.map((m) => m.id).sort()).toEqual([ids[0]!, threadsId].sort());
    for (const m of r.moved) { expect(m.date).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(m.time).toMatch(/^\d{2}:\d{2}$/); }
    const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, ids[0]!));
    expect(audit.some((a) => JSON.stringify(a.changes).includes("plan.accept_past"))).toBe(true);
  });
  it("laterTimeFor: nothing for a time ahead or without a time", async () => {
    const ahead = new Date(Date.now() + 3600_000);
    expect(await P.laterTimeFor({ plannedAt: ahead, format: "carousel", business: "homestory", source: "plan" })).toBeNull();
    expect(await P.laterTimeFor({ plannedAt: null, format: "carousel", business: "homestory", source: "plan" })).toBeNull();
  });
  it("the plan builder leaves out today's slots whose time has passed", async () => {
    const t = today();
    const w = await planData.planWindow("homestory", t, 1, { now: new Date() });
    const now = Date.now();
    for (const sl of w.slots) expect(new Date(`${sl.date}T${sl.time}:00+02:00`).getTime()).toBeGreaterThan(now);
    const all = await planData.planWindow("homestory", t, 1);
    expect(all.slots.length).toBeGreaterThanOrEqual(w.slots.length);
  });
});
