/**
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
async function card(runId: string) {
  return (await D().select().from(S().approvals).where(and(eq(S().approvals.kind, "content.plan"), eq(S().approvals.entityId, runId))).orderBy(S().approvals.createdAt)).at(-1) ?? null;
}
const status = async (id: string) => (await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, id)))[0]!.status;
async function calendarIdeas(s: Sess, from: string) {
  const { readCalendar } = await import("@/lib/content/d/calendar-read");
  const cal = await readCalendar(s, ["homestory"], { from: new Date(`${from}T00:00:00+02:00`), to: new Date(`${plusDays(from, 7)}T00:00:00+02:00`) });
  return cal.entries.map((e) => e.ideaId).filter(Boolean) as string[];
}

describe("proposals are not in the calendar grid (DB)", () => {
  it("a waiting plan: the calendar shows none of its ideas; the block lists all of them (the Threads text too)", async () => {
    const s = await owner();
    const { runId, ids, threadsId, from } = await seedRun(3);
    expect(await calendarIdeas(s, from)).toEqual([]);
    const p = await P.listProposals(s);
    expect(p.runs.map((r) => r.runId)).toEqual([runId]);
    expect(p.runs[0]!.approvalStatus).toBe("pending");
    expect(p.ideas.map((i) => i.id).sort()).toEqual([...ids, threadsId].sort());
    // «Ждут вас»: «Предложения ИИ: 4 на … — …» and the split
    const ap = (await card(runId))!;
    const labels = await P.planCardLabels([ap]);
    expect(labels.get(ap.id)!.title).toMatch(/^Предложения ИИ: 4 на /);
    expect(labels.get(ap.id)!.summary).toBe("3 для Instagram/Facebook и 1 для Threads");
  });
});

describe("«Взять в план» one proposal (DB)", () => {
  it("it moves into the calendar at its time; the others stay proposals; the plan card stays pending; no post is made; audited", async () => {
    const s = await owner();
    const { runId, ids, from } = await seedRun(3);
    const r = await P.acceptProposals(s, [ids[1]!]);
    expect(r.accepted).toBe(1);
    expect(r.closed[runId]).toBeNull();
    expect(await status(ids[1]!)).toBe("planned");
    expect(await status(ids[0]!)).toBe("new");
    expect(await calendarIdeas(s, from)).toEqual([ids[1]]);
    expect((await P.listProposals(s)).ideas.map((i) => i.id)).not.toContain(ids[1]);
    expect((await card(runId))!.status).toBe("pending");
    expect(await D().select().from(S().posts)).toEqual([]);
    const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, ids[1]!));
    expect(audit.some((a) => JSON.stringify(a.changes).includes("plan.accept_one"))).toBe(true);
    // the card's text follows the live proposals: 3 left
    expect((await P.planCardLabels([(await card(runId))!])).get((await card(runId))!.id)!.title).toMatch(/^Предложения ИИ: 3 на /);
    // a second accept of the same idea: not a proposal any more
    await expect(P.acceptProposals(s, [ids[1]!])).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("taking every proposal = the plan approved (card approved, run accepted), still no posts", async () => {
    const s = await owner();
    const { runId, ids, threadsId } = await seedRun(3);
    await P.acceptProposals(s, [ids[0]!]);
    const r = await P.acceptProposals(s, [ids[1]!, ids[2]!, threadsId]);
    expect(r.closed[runId]).toBe("approved");
    expect((await card(runId))!.status).toBe("approved");
    expect((await D().select().from(S().planRuns).where(eq(S().planRuns.id, runId)))[0]!.status).toBe("accepted");
    for (const id of [...ids, threadsId]) expect(await status(id)).toBe("planned");
    expect(await D().select().from(S().posts)).toEqual([]);
    expect((await P.listProposals(s)).ideas).toEqual([]);
  });

  it("a person who may not decide the plan card cannot take or drop a proposal", async () => {
    await owner();
    const st = await staff();
    const { ids } = await seedRun(2);
    await expect(P.acceptProposals(st, [ids[0]!])).rejects.toMatchObject({ httpStatus: 403 });
    await expect(P.dropProposal(st, ids[0]!)).rejects.toMatchObject({ httpStatus: 403 });
    expect(await status(ids[0]!)).toBe("new");
  });
});

describe("«Убрать» one proposal (DB)", () => {
  it("dropped, restorable as a proposal while the plan waits; dropping the last one rejects the plan and «Вернуть план» brings them back", async () => {
    const s = await owner();
    const { runId, ids, threadsId } = await seedRun(2);
    const d = await P.dropProposal(s, ids[0]!);
    expect(d.closed).toBeNull();
    expect(await status(ids[0]!)).toBe("dropped");
    // «Отменить» / «Вернуть»: back as a proposal, not straight into the calendar
    const { restoreIdea } = await import("@/lib/content/d/ideas");
    await restoreIdea(s, ids[0]!);
    expect(await status(ids[0]!)).toBe("new");
    // drop all three (2 feed + the Threads text): the plan is rejected, the card closed, «Вернуть план» works
    await P.dropProposal(s, ids[0]!);
    await P.dropProposal(s, ids[1]!);
    const last = await P.dropProposal(s, threadsId);
    expect(last.closed).toBe("rejected");
    expect((await card(runId))!.status).toBe("rejected");
    const [run] = await D().select().from(S().planRuns).where(eq(S().planRuns.id, runId));
    expect(run!.status).toBe("rejected");
    expect((await plan.latestRejectedRun(s))?.runId).toBe(runId);
    const back = await plan.restoreRejectedPlan(s, runId);
    expect(back.restored).toBe(3);
    expect((await P.listProposals(s)).ideas.length).toBe(3);
    expect((await card(runId))!.status).toBe("pending");
  });
});

describe("«Отклонить все…» and «Вернуть план» (DB)", () => {
  it("rejects the card and drops the proposals at once; restore brings back the proposals and a new pending card", async () => {
    const s = await owner();
    const { runId, ids } = await seedRun(3);
    await P.acceptProposals(s, [ids[0]!]); // one already taken: it stays in the plan
    const r = await P.rejectRun(s, runId);
    expect(r.dropped).toBe(3); // 2 feed proposals + the Threads text
    expect((await card(runId))!.status).toBe("rejected");
    expect(await status(ids[0]!)).toBe("planned");
    expect(await status(ids[1]!)).toBe("dropped");
    expect((await P.listProposals(s)).ideas).toEqual([]);
    await plan.restoreRejectedPlan(s, runId);
    expect(await status(ids[1]!)).toBe("new");
    expect((await P.listProposals(s)).ideas.length).toBe(3);
    expect((await card(runId))!.status).toBe("pending");
  });
});
