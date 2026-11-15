/**
 * T17: idea → hypotheses → plan → launch → numbers → result → decision → «Применить» → knowledge.
 * One scenario, two ways: without an AI key (manual steps: tasks with a form) and with a key (fixture model, drafts + approvals).
 * The verdict is the code's in both.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetLabDb } from "./lab-setup";
import { fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let lab: typeof import("@/lib/lab");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let ap: typeof import("@/lib/approvals");
let ai: typeof import("@/lib/ai");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
const DAY = 86_400_000;
let owner: import("@/lib/auth").Session;
let smm: import("@/lib/auth").Session;
const act = (s: import("@/lib/auth").Session) => ({ kind: "user" as const, id: s.userId });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetLabDb();
  mut = await import("@/lib/mutate"); auth = await import("@/lib/auth"); ap = await import("@/lib/approvals");
  lab = await import("@/lib/lab"); ai = await import("@/lib/ai"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
});
afterAll(async () => { client.setFixtureClient(null); });
beforeEach(async () => {
  await resetLabDb();
  await D().execute(sql`truncate agent_settings, ai_config, users, tasks, notifications, subscriptions, approvals, posts, settings restart identity cascade`);
  const { clearSettingsCache } = await import("@/lib/settings"); clearSettingsCache();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  const [s] = await D().insert(S().users).values({ email: "s@t.l", name: "Мария", passwordHash: "x", role: "staff", job: "smm", businesses: ["polar"] }).returning();
  owner = await auth.sessionFromUser(o); smm = await auth.sessionFromUser(s);
  client.setFixtureClient(null);
  delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
});

const item = async (id: string) => (await D().select().from(S().labItems).where(eq(S().labItems.id, id)))[0];
const pending = async (kind: string) => (await D().select().from(S().approvals).where(eq(S().approvals.kind, kind))).filter((a) => a.status === "pending");
async function approve(kind: string) {
  const [a] = await pending(kind);
  expect(a, `approval ${kind}`).toBeTruthy();
  const r = await ap.decide(owner, a.id, "approve");
  expect(r.outcome).toBe("approved");
}
const dayStr = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);

/** Move a running test into the past so that its term is over today and its days are all closed. */
async function ageBy(id: string, days: number) {
  await D().execute(sql`update lab_items set started_at = started_at - make_interval(days => ${days}), ends_at = ends_at - make_interval(days => ${days}) where id = ${id}`);
  return item(id);
}
async function seedTerm(id: string, perDay: number) {
  const it = await item(id);
  for (let i = 0; i < 14; i++) await D().insert(S().metricDaily).values({ business: "polar", metricKey: "polar.first_visits", day: dayStr(new Date(it.startedAt!.getTime() + i * DAY)), value: String(perDay), n: 0 });
}

const HYP = { hypotheses: [{ title: "Видео реакций новичков", if: "публиковать 2 Reels «первый раз» в неделю", then: "первых визитов станет больше", because: "40 % новичков боятся первого раза", metric_key: "polar.first_visits", target: 6 }] };
const PLAN = { channel: "Instagram", audience: "новички", duration_days: 14, budget_cents: 0, touches_price: false, success_rule: { op: "gte", value: 6 }, stop_rule: { op: "lt", value: 5 }, prep_tasks: [{ title: "Снять 2 Reels", assignee_job: "smm", due_days: 3 }], content_briefs: ["Реакции новичков после купели"] };
const DECISION = { decision: "scale", keep: ["реакции"], improve: [], remove: [], next_hypotheses: [], actions: [{ title: "Снять ещё 3 реакции", assignee_job: "smm", due_days: 3 }] };

describe("T17 without a key: every step is a manual form", () => {
  it("the whole cycle", async () => {
    expect((await ai.aiStatus()).ready ?? false).toBe(false);
    const idea = await mut.withTx((t) => lab.createIdea(t, { title: "Видео про реакции новичков", business: "polar" }, act(owner)));
    const run1 = await lab.formulate(idea.id, act(owner));
    expect(run1.mode).toBe("manual");
    expect(run1.taskId).toBeTruthy();
    expect((await lab.formulate(idea.id, act(owner))).reused).toBe(true); // one open step per agent and card
    await ai.submitManualStep(run1.taskId!, HYP, act(owner));
    const [exp] = await D().select().from(S().labItems).where(eq(S().labItems.kind, "experiment"));
    expect(exp).toMatchObject({ step: "hypothesis", parentId: idea.id });
    expect((exp.data as { authored_by?: string }).authored_by).toBe("human");
    expect(await pending("lab.hypotheses")).toHaveLength(0); // a person wrote it: nothing to approve

    expect((await lab.requestMove(owner, exp.id, "plan")).applied).toBe(true);
    const run2 = await lab.runLabAgent("experiment_designer", exp.id, act(owner));
    expect(run2.mode).toBe("manual");
    await ai.submitManualStep(run2.taskId!, PLAN, act(owner));
    expect(await lab.requestMove(owner, exp.id, "running").then((r) => r.applied)).toBe(true);
    const running = await item(exp.id);
    expect(running.step).toBe("running");
    expect((await D().select().from(S().tasks).where(eq(S().tasks.title, "Снять 2 Reels"))).length).toBe(1);
    expect((await D().select().from(S().posts)).length).toBe(0); // drafts of materials come with «Масштабировать»

    await ageBy(exp.id, 20);
    await seedTerm(exp.id, 1);
    expect((await lab.syncAuto(exp.id)).written).toBeGreaterThanOrEqual(14);
    await lab.requestMove(owner, exp.id, "result");
    const res = await item(exp.id);
    expect(res).toMatchObject({ step: "result", verdict: "works" });

    const run3 = await lab.runLabAgent("results_analyst", exp.id, act(owner));
    expect(run3.mode).toBe("manual");
    await ai.submitManualStep(run3.taskId!, { tested: "Тест видео про реакции новичков за две недели", got: "Работает: первых визитов стало больше порога", caveats: ["Совпали с каникулами"] }, act(owner));
    await lab.requestMove(owner, exp.id, "decision");
    const run4 = await lab.runLabAgent("conclusion_author", exp.id, act(owner));
    await ai.submitManualStep(run4.taskId!, DECISION, act(owner));
    expect((await lab.requestMove(owner, exp.id, "closed")).applied).toBe(true);
    expect((await item(exp.id)).step).toBe("closed");
    expect((await D().select().from(S().tasks).where(eq(S().tasks.title, "Снять ещё 3 реакции"))).length).toBe(1);
    const learning = await mut.withTx((t) => lab.saveLearning(t, exp.id, "Реакции новичков дают рост первых визитов", act(owner)));
    expect(learning).toMatchObject({ kind: "learning", verdict: "works" });
    expect((await D().select().from(S().posts)).length).toBe(1); // «Масштабировать» → a draft from the brief
    expect((await item(idea.id)).step).toBe("done");
    // no model was ever asked
    expect(await D().select().from(S().aiRuns).where(eq(S().aiRuns.status, "succeeded"))).toHaveLength(0);
  });

  it("a person cannot submit a form with a metric outside the catalog", async () => {
    const idea = await mut.withTx((t) => lab.createIdea(t, { title: "Идея", business: "polar" }, act(owner)));
    const run = await lab.formulate(idea.id, act(owner));
    await expect(ai.submitManualStep(run.taskId!, { hypotheses: [{ ...HYP.hypotheses[0], metric_key: "polar.nonsense" }] }, act(owner))).rejects.toThrow(/каталог/);
  });
});

describe("T17 with a key: the model drafts, a person decides at every step", () => {
  it("the whole cycle", async () => {
    process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
    const replies: unknown[] = [HYP, PLAN, { tested: "Тест видео про реакции новичков за две недели", got: "Работает: первых визитов стало больше порога", trust: "high", caveats: ["Совпали с каникулами"] }, DECISION];
    const f = fixture((_p, n) => replies[n - 1]);
    client.setFixtureClient(f.client);

    const idea = await mut.withTx((t) => lab.createIdea(t, { title: "Видео про реакции новичков", business: "polar" }, act(owner)));
    const r1 = await lab.formulate(idea.id, act(smm));
    expect(r1.mode).toBe("ai");
    const [exp] = await D().select().from(S().labItems).where(eq(S().labItems.kind, "experiment"));
    expect((exp.data as { authored_by?: string }).authored_by).toBe("ai");
    expect(exp.step).toBe("hypothesis");
    const [a1] = await pending("lab.hypotheses");
    expect(a1.requestedBy).toBeNull(); // the model never approves itself
    await approve("lab.hypotheses");
    expect((await item(exp.id)).step).toBe("plan");

    expect((await lab.runLabAgent("experiment_designer", exp.id, act(smm))).mode).toBe("ai");
    expect((await item(exp.id)).step).toBe("plan");
    await approve("lab.launch");
    expect((await item(exp.id)).step).toBe("running");

    await ageBy(exp.id, 20);
    await seedTerm(exp.id, 1);
    await lab.requestMove(owner, exp.id, "result");
    expect((await item(exp.id)).verdict).toBe("works");
    expect((await lab.runLabAgent("results_analyst", exp.id, act(smm))).mode).toBe("ai");
    const reps = await D().select().from(S().labReports).where(eq(S().labReports.itemId, exp.id)).orderBy(S().labReports.version);
    expect(reps.at(-1)).toMatchObject({ status: "draft", verdict: "works" });
    expect((reps.at(-1)!.body as { trust: string }).trust).not.toBe("high"); // the code's trust, not the model's claim (14 days, no history)
    await approve("lab.report");
    expect((await item(exp.id)).step).toBe("decision");

    expect((await lab.runLabAgent("conclusion_author", exp.id, act(smm))).mode).toBe("ai");
    expect(await D().select().from(S().tasks).where(eq(S().tasks.title, "Снять ещё 3 реакции"))).toHaveLength(0); // nothing before «Применить»
    await approve("lab.decision");
    const done = await item(exp.id);
    expect(done.step).toBe("closed");
    expect(await D().select().from(S().tasks).where(eq(S().tasks.title, "Снять ещё 3 реакции"))).toHaveLength(1);
    expect(f.calls).toHaveLength(4);
  });

  it("a model's wrong verdict word is refused by the validator, not saved", async () => {
    process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
    client.setFixtureClient(fixture(() => ({ tested: "Тест видео про реакции новичков", got: "Не работает: ничего не выросло", trust: "ok", caveats: [] })).client);
    const e = await mut.withTx((t) => lab.createExperiment(t, { title: "Видео", business: "polar", data: { if: "публиковать Reels", then: "визитов станет больше", because: "новички боятся", metric_key: "polar.first_visits", success_rule: { op: "gte", value: 6 }, duration_days: 14 } }, act(owner)));
    await lab.requestMove(owner, e.id, "plan");
    await lab.requestMove(owner, e.id, "running");
    await ageBy(e.id, 20);
    await seedTerm(e.id, 1);
    await lab.requestMove(owner, e.id, "result");
    const r = await lab.runLabAgent("results_analyst", e.id, act(owner));
    expect(r.mode).toBe("manual"); // fell back to a person
    const reps = await D().select().from(S().labReports).where(eq(S().labReports.itemId, e.id));
    expect(JSON.stringify(reps)).not.toContain("Не работает: ничего");
  });
});
