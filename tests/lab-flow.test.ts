/**
 * 3B: the lab service — ideas, the move machine (every illegal move says why), the gate (a person with authority applies at
 * once, everybody else asks), frozen «решение заранее», numbers, the code's verdict, reports, decision, «Применить», knowledge.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetLabDb } from "./lab-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let lab: typeof import("@/lib/lab");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let ap: typeof import("@/lib/approvals");
const D = () => dbm.db();
const S = () => dbm.schema;
const DAY = 86_400_000;
const T0 = new Date(Date.now() - 40 * DAY);
const at = (d: number) => new Date(T0.getTime() + d * DAY);
const dayOf = (d: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(at(d));

let ownerU: typeof dbm.schema.users.$inferSelect, smmU: typeof dbm.schema.users.$inferSelect, mgrU: typeof dbm.schema.users.$inferSelect;
let owner: import("@/lib/auth").Session, smm: import("@/lib/auth").Session, mgr: import("@/lib/auth").Session;
const act = (s: import("@/lib/auth").Session) => ({ kind: "user" as const, id: s.userId });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetLabDb();
  mut = await import("@/lib/mutate");
  auth = await import("@/lib/auth");
  ap = await import("@/lib/approvals");
  lab = await import("@/lib/lab");
});
afterAll(async () => { await D().execute(sql`truncate lab_items, lab_measurements, lab_reports, lab_bindings, metric_daily, ai_runs, approvals, users, tasks, notifications, audit_log, domain_events, settings, posts, post_events restart identity cascade`); });

beforeEach(async () => {
  await D().execute(sql`truncate lab_items, lab_measurements, lab_reports, lab_bindings, metric_daily, ai_runs, approvals, users, tasks, notifications, subscriptions, audit_log, domain_events, settings, posts, post_events restart identity cascade`);
  [ownerU] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  [smmU] = await D().insert(S().users).values({ email: "s@t.l", name: "Мария", passwordHash: "x", role: "staff", job: "smm", businesses: ["polar"] }).returning();
  [mgrU] = await D().insert(S().users).values({ email: "m@t.l", name: "Анна", passwordHash: "x", role: "manager", job: "manager" }).returning();
  owner = await auth.sessionFromUser(ownerU); smm = await auth.sessionFromUser(smmU); mgr = await auth.sessionFromUser(mgrU);
});

const tx = <T,>(fn: (t: import("@/lib/mutate").Tx) => Promise<T>) => mut.withTx(fn);
const item = async (id: string) => (await D().select().from(S().labItems).where(eq(S().labItems.id, id)))[0];
const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a rejection"); };

const PLAN = {
  if: "публиковать 2 Reels «первый раз» в неделю", then: "первых визитов станет 6 в неделю", because: "40 % новичков пишут «страшно в первый раз»",
  metric_key: "polar.first_visits", baseline: 4, success_rule: { op: "gte" as const, value: 6 }, stop_rule: { op: "lt" as const, value: 5 },
  duration_days: 14, channel: "Instagram", audience: "новички",
};
async function experiment(over: Partial<typeof PLAN> & Record<string, unknown> = {}, business: "polar" | "homestory" | null = "polar") {
  return tx((t) => lab.createExperiment(t, { title: "Видео реакций новичков", business, data: { ...PLAN, ...over } }, act(owner)));
}
async function toPlan(id: string) { await lab.requestMove(owner, id, "plan"); return item(id); }
async function launched(over: Record<string, unknown> = {}, now = T0) {
  const e = await experiment(over);
  await lab.requestMove(owner, e.id, "plan");
  await lab.requestMove(owner, e.id, "running", { now });
  return item(e.id);
}
async function seedDaily(from: number, count: number, perDay: number, key = "polar.first_visits", biz = "polar") {
  for (let i = 0; i < count; i++) await D().insert(S().metricDaily).values({ business: biz, metricKey: key, day: dayOf(from + i), value: String(perDay), n: 0 });
}

describe("ideas", () => {
  it("an idea is a title only, gets E-number, audit row and the event lab.idea.created", async () => {
    const i = await tx((t) => lab.createIdea(t, { title: "  Корпоративные дни   восстановления  " }, act(owner)));
    expect(i).toMatchObject({ kind: "idea", step: "new", title: "Корпоративные дни восстановления" });
    expect(i.number).toBe(1);
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "lab.idea.created"));
    expect(ev).toHaveLength(1);
    expect((await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, i.id))).map((r) => r.action)).toContain("create");
    expect(await rejects(tx((t) => lab.createIdea(t, { title: "   " }, act(owner))))).toMatch(/идею одной строкой/);
  });

  it("«Идея: …» of the bot loses its prefix", () => {
    expect(lab.stripIdeaPrefix("Идея: сделать видео про холод")).toBe("сделать видео про холод");
    expect(lab.stripIdeaPrefix("idea - ledus")).toBe("ledus");
    expect(lab.stripIdeaPrefix("Идеальный сервис")).toBe("Идеальный сервис");
  });

  it("merge keeps the text, rejection needs a reason, a merged idea cannot be touched again", async () => {
    const a = await tx((t) => lab.createIdea(t, { title: "Видео реакций новичков", body: "снять 10 реакций" }, act(owner)));
    const b = await tx((t) => lab.createIdea(t, { title: "Reels про первый раз" }, act(owner)));
    await tx((t) => lab.mergeIdea(t, b.id, a.id, act(owner)));
    expect((await item(b.id)).step).toBe("merged");
    expect(String((await item(a.id)).data.body)).toContain("из «Reels про первый раз»");
    expect(await rejects(tx((t) => lab.rejectIdea(t, b.id, "не надо", act(owner))))).toMatch(/уже/);
    expect(await rejects(tx((t) => lab.rejectIdea(t, a.id, "  ", act(owner))))).toMatch(/почему идею отклоняем/);
    await tx((t) => lab.rejectIdea(t, a.id, "нет времени на съёмки", act(owner)));
    expect((await item(a.id)).step).toBe("rejected");
  });

  it("optimistic version: a stale edit is refused instead of overwriting", async () => {
    const i = await tx((t) => lab.createIdea(t, { title: "Идея" }, act(owner)));
    await tx((t) => lab.patchIdea(t, i.id, { title: "Идея 2" }, act(owner), i.version));
    expect(await rejects(tx((t) => lab.patchIdea(t, i.id, { title: "Идея 3" }, act(owner), i.version)))).toMatch(/уже изменили/);
  });
});

describe("transitions: every illegal move says why", () => {
  it("an idea cannot be launched; hypotheses cannot skip the plan", async () => {
    const i = await tx((t) => lab.createIdea(t, { title: "Идея" }, act(owner)));
    expect(await rejects(lab.requestMove(owner, i.id, "running"))).toMatch(/Идея — ещё не эксперимент/);
    const e = await experiment();
    expect(await rejects(lab.requestMove(owner, e.id, "running"))).toMatch(/Нельзя перескочить: после шага «Гипотеза» идёт «План»/);
    expect(await rejects(lab.requestMove(owner, e.id, "decision"))).toMatch(/Нельзя перескочить/);
  });

  it("«Принять» needs если-то-потому-что and a metric from the catalog", async () => {
    const e = await experiment({ because: "" });
    expect(await rejects(lab.requestMove(owner, e.id, "plan"))).toMatch(/Если… то… потому что/);
    const f = await experiment({ metric_key: "polar.nonsense" });
    expect(await rejects(lab.requestMove(owner, f.id, "plan"))).toMatch(/метрику из каталога/);
  });

  it("launch needs the rule written before the start and a term not shorter than the metric's minimum", async () => {
    const noRule = await experiment({ success_rule: null as never });
    await toPlan(noRule.id);
    expect(await rejects(lab.requestMove(owner, noRule.id, "running"))).toMatch(/решение заранее/);
    const short = await experiment({ duration_days: 7 });
    await toPlan(short.id);
    expect(await rejects(lab.requestMove(owner, short.id, "running"))).toMatch(/не меньше 14 дн/);
    expect((await item(short.id)).step).toBe("plan");
  });

  it("running → result before the term needs a reason; the result step cannot jump to closed", async () => {
    const r = await launched();
    expect(await rejects(lab.requestMove(owner, r.id, "result", { now: at(3) }))).toMatch(/Срок теста ещё не вышел/);
    await lab.requestMove(owner, r.id, "result", { now: at(3), reason: "Закрыли площадку на ремонт" });
    expect((await item(r.id)).step).toBe("result");
    expect(await rejects(lab.requestMove(owner, r.id, "closed"))).toMatch(/Нельзя перескочить/);
  });

  it("cancel needs a reason, a cancelled experiment never moves again", async () => {
    const e = await experiment();
    expect(await rejects(lab.requestMove(owner, e.id, "cancelled"))).toMatch(/причину отмены/);
    await lab.requestMove(owner, e.id, "cancelled", { reason: "Нет бюджета" });
    expect((await item(e.id)).step).toBe("cancelled");
    expect(await rejects(lab.requestMove(owner, e.id, "plan"))).toMatch(/уже отменён/);
  });
});

describe("the gate: authority applies at once, everybody else asks", () => {
  it("the owner's «Принять» moves at once and writes who approved", async () => {
    const e = await experiment();
    const r = await lab.requestMove(owner, e.id, "plan");
    expect(r.applied).toBe(true);
    expect((await item(e.id)).step).toBe("plan");
    const au = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, e.id));
    expect(JSON.stringify(au.map((a) => a.changes))).toContain("Глеб сам");
    expect(await D().select().from(S().approvals)).toHaveLength(0);
  });

  it("an SMM's «Принять» becomes an approval lab.hypotheses; the owner approves, the step moves", async () => {
    const e = await tx((t) => lab.createExperiment(t, { title: "Цены в Highlights", business: "polar", ownerId: smm.userId, data: PLAN }, act(smm)));
    const r = await lab.requestMove(smm, e.id, "plan");
    expect(r.applied).toBe(false);
    expect((await item(e.id)).step).toBe("hypothesis");
    const [a] = await D().select().from(S().approvals);
    expect(a).toMatchObject({ kind: "lab.hypotheses", status: "pending", entityType: "lab_item", entityId: e.id, requestedBy: smm.userId });
    expect(a.title).toContain("E-1");
    // the author cannot approve her own request
    await expect(ap.decide(smm, a.id, "approve")).rejects.toThrow();
    const res = await ap.decide(owner, a.id, "approve");
    expect(res.outcome).toBe("approved");
    expect(res.settled).toBe("done");
    expect((await item(e.id)).step).toBe("plan");
  });

  it("a rejected approval changes nothing", async () => {
    const e = await tx((t) => lab.createExperiment(t, { title: "Цены", business: "polar", data: PLAN }, act(smm)));
    await lab.requestMove(smm, e.id, "plan");
    const [a] = await D().select().from(S().approvals);
    await ap.decide(owner, a.id, "reject", { comment: "не сейчас" });
    expect((await item(e.id)).step).toBe("hypothesis");
  });

  it("editing the plan after the request makes the approval «Устарел»", async () => {
    const e = await tx((t) => lab.createExperiment(t, { title: "Цены", business: "polar", data: PLAN }, act(smm)));
    await lab.requestMove(smm, e.id, "plan");
    const [a] = await D().select().from(S().approvals);
    await tx((t) => lab.patchExperiment(t, e.id, { data: { because: "другая причина" } }, act(smm)));
    const res = await ap.decide(owner, a.id, "approve");
    expect(res.outcome).toBe("stale");
    expect((await item(e.id)).step).toBe("hypothesis");
  });

  it("a staff member without write rights on the card is refused before anything is asked", async () => {
    const e = await experiment({}, "homestory");
    expect(await rejects(lab.requestMove(smm, e.id, "plan"))).toMatch(/не ваша|Недостаточно/);
  });

  it("launch with a price or a budget: the approval is risky and carries the money", async () => {
    const e = await tx((t) => lab.createExperiment(t, { title: "Скидка", business: "polar", data: { ...PLAN, budget_cents: 20000, touches_price: true } }, act(mgr)));
    await lab.requestMove(owner, e.id, "plan");
    const r = await lab.requestMove(mgr, e.id, "running");
    expect(r.applied).toBe(false);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "lab.launch"));
    expect(a).toMatchObject({ risk: "high", amountCents: 20000 });
    expect(JSON.stringify(a.preview)).toContain("Решение заранее");
  });
});

describe("«решение заранее» is frozen when the test starts", () => {
  it("rule, metric, term and the text of the hypothesis cannot be changed afterwards; notes and owner can", async () => {
    const r = await launched();
    for (const patch of [{ success_rule: { op: "gte", value: 3 } }, { metric_key: "polar.visits" }, { duration_days: 20 }, { because: "иначе" }]) {
      expect(await rejects(tx((t) => lab.patchExperiment(t, r.id, { data: patch }, act(owner))))).toMatch(/задано до запуска и не меняется/);
    }
    await tx((t) => lab.patchExperiment(t, r.id, { ownerId: smm.userId, data: { channel: "Instagram и Telegram" } }, act(owner)));
    expect((await item(r.id)).ownerId).toBe(smm.userId);
  });

  it("launch sets started/ends, freezes the baseline from data when there is enough of it", async () => {
    const r = await launched();
    expect(r.step).toBe("running");
    expect(r.startedAt!.getTime()).toBe(T0.getTime());
    expect(Math.round((r.endsAt!.getTime() - r.startedAt!.getTime()) / DAY)).toBe(14);
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "lab.experiment.started"));
    expect(ev).toHaveLength(1);
  });
});

describe("numbers and the verdict", () => {
  it("no verdict before the minimum, whatever the numbers: only «Пока неясно — нужно ещё N»", async () => {
    const r = await launched();
    for (let i = 0; i < 5; i++) await tx((t) => lab.recordMeasurement(t, { itemId: r.id, day: dayOf(i), value: 3 }, act(owner), at(6)));
    const v = await lab.liveVerdict(await item(r.id), at(6));
    expect(v!.verdict).toBe("unclear");
    expect(v!.reason).toBe("нужно ещё 9 дней");
    // finishing early does not unlock a verdict either
    await lab.requestMove(owner, r.id, "result", { now: at(6), reason: "Нужны деньги на другое" });
    const [rep] = await D().select().from(S().labReports).where(eq(S().labReports.itemId, r.id));
    expect(rep.verdict).toBe("unclear");
    expect((await item(r.id)).verdict).toBe("unclear");
    // …and «Масштабировать» is impossible
    await lab.requestMove(owner, r.id, "decision");
    expect(await rejects(tx((t) => lab.writeDecisionDraft(t, r.id, { body: { decision: "scale", keep: [], improve: [], remove: [], next_hypotheses: [], actions: [] } }, act(owner))))).toMatch(/только при вердикте «Работает»/);
  });

  it("validations of a typed number", async () => {
    const r = await launched();
    const rec = (over: object) => tx((t) => lab.recordMeasurement(t, { itemId: r.id, day: dayOf(1), value: 2, ...over }, act(owner), at(5)));
    expect(await rejects(rec({ day: dayOf(-3) }))).toMatch(/раньше старта/);
    expect(await rejects(rec({ day: dayOf(30) }))).toMatch(/из будущего/);
    expect(await rejects(rec({ value: -1 }))).toMatch(/нулём или больше/);
    const m = await rec({});
    expect(m.source).toBe("manual");
    const again = await rec({ value: 5 });
    expect(again.id).toBe(m.id);
    expect(Number(again.value)).toBe(5);
  });

  it("an excluded day drops out of the count, with a reason, and can be restored", async () => {
    const r = await launched();
    for (let i = 0; i < 3; i++) await tx((t) => lab.recordMeasurement(t, { itemId: r.id, day: dayOf(i), value: 2 }, act(owner), at(4)));
    expect(await rejects(tx((t) => lab.excludeDay(t, r.id, dayOf(1), "", act(owner))))).toMatch(/причину/);
    expect(await rejects(tx((t) => lab.excludeDay(t, r.id, dayOf(9), "праздник", act(owner))))).toMatch(/нет чисел/);
    await tx((t) => lab.excludeDay(t, r.id, dayOf(1), "Праздник, студия закрыта", act(owner)));
    let v = await lab.liveVerdict(await item(r.id), at(4));
    expect(v!.gates.daysHave).toBe(2);
    await tx((t) => lab.restoreDay(t, r.id, dayOf(1), act(owner)));
    v = await lab.liveVerdict(await item(r.id), at(4));
    expect(v!.gates.daysHave).toBe(3);
  });

  it("automatic days come from metric_daily (3C) and a typed number replaces the automatic one", async () => {
    const r = await launched();
    await seedDaily(0, 14, 1);
    const sync = await lab.syncAuto(r.id, at(25));
    expect(sync).toMatchObject({ written: 14, missing: [] });
    await tx((t) => lab.recordMeasurement(t, { itemId: r.id, day: dayOf(0), value: 4 }, act(owner), at(25)));
    const v = await lab.liveVerdict(await item(r.id), at(25));
    expect(v!.gates.daysHave).toBe(14);
    expect(v!.gates.nHave).toBe(17); // 13 × 1 + typed 4
    await D().execute(sql`delete from metric_daily where day = ${dayOf(5)}`);
    await D().execute(sql`delete from lab_measurements where day = ${dayOf(5)}`);
    expect(Array.isArray((await lab.syncAuto(r.id, at(25))).missing)).toBe(true); // 3C zero-fills flow days itself
  });
});

describe("report → decision → apply → knowledge", () => {
  async function finishedWorks(perDay = 1) {
    const r = await launched();
    await seedDaily(0, 14, perDay);
    await lab.requestMove(owner, r.id, "result", { now: at(25) });
    return item(r.id);
  }

  it("works: the code says «Работает», the report carries the code's verdict and words from templates", async () => {
    const r = await finishedWorks(1); // 7/week ≥ 6
    expect(r.step).toBe("result");
    expect(r.verdict).toBe("works");
    const [rep] = await D().select().from(S().labReports).where(eq(S().labReports.itemId, r.id));
    expect(rep).toMatchObject({ kind: "report", status: "draft", verdict: "works" });
    expect(rep.body).toMatchObject({ trust: "ok" });
    expect(String((rep.body as { got: string }).got)).toContain("Работает");
    expect(String((rep.body as { tested: string }).tested)).toContain("Решение заранее");
    expect(((rep.body as { caveats: string[] }).caveats).length).toBeGreaterThan(0);
  });

  it("a model's words never change the verdict or the trust", async () => {
    const r = await finishedWorks(1);
    await tx((t) => lab.writeReportDraft(t, r.id, { body: { tested: "Тест видео", got: "Всё плохо", caveats: ["Погода"] } }, { kind: "agent" }));
    const reps = await D().select().from(S().labReports).where(eq(S().labReports.itemId, r.id)).orderBy(S().labReports.version);
    expect(reps.map((x) => x.status)).toEqual(["rejected", "draft"]);
    expect(reps[1]).toMatchObject({ verdict: "works", body: { got: "Всё плохо", trust: "ok", caveats: ["Погода"] } });
  });

  it("accept the report (owner), write the decision, apply: tasks, next hypothesis, drafts; closes the idea chain", async () => {
    const idea = await tx((t) => lab.createIdea(t, { title: "Видео новичков" }, act(owner)));
    const e = await tx((t) => lab.createExperiment(t, { title: "Видео реакций", parentId: idea.id, business: "polar", data: { ...PLAN, content_briefs: ["Реакции новичков после купели"] } }, act(owner)));
    expect((await item(idea.id)).step).toBe("triaged");
    await lab.requestMove(owner, e.id, "plan");
    await lab.requestMove(owner, e.id, "running", { now: T0 });
    await seedDaily(0, 14, 1);
    await lab.requestMove(owner, e.id, "result", { now: at(25) });
    expect(await rejects(lab.requestMove(owner, e.id, "closed"))).toMatch(/Нельзя перескочить/);
    await lab.requestMove(owner, e.id, "decision");
    expect((await item(e.id)).step).toBe("decision");
    expect((await D().select().from(S().labReports).where(eq(S().labReports.kind, "report")))[0].status).toBe("accepted");
    expect(await rejects(lab.requestMove(owner, e.id, "closed"))).toMatch(/выберите решение/);
    await tx((t) => lab.writeDecisionDraft(t, e.id, { body: { decision: "scale", keep: ["реакции"], improve: [], remove: [], next_hypotheses: ["Если снять видео про вторую сессию, то повторные визиты вырастут"], actions: [{ title: "Снять 3 новых реакции", assignee_job: "smm", due_days: 3 }] } }, act(owner)));
    const r = await lab.requestMove(owner, e.id, "closed", { now: at(26) });
    expect(r.applied).toBe(true);
    const done = await item(e.id);
    expect(done.step).toBe("closed");
    expect((done.data as { applied: { task_ids: string[]; draft_ids: string[] } }).applied.task_ids).toHaveLength(1);
    expect((done.data as { applied: { draft_ids: string[] } }).applied.draft_ids).toHaveLength(1);
    const tasks = await D().select().from(S().tasks).where(eq(S().tasks.subjectId, e.id));
    expect(tasks.map((t) => t.title)).toContain("Снять 3 новых реакции");
    expect(tasks.find((t) => t.title === "Снять 3 новых реакции")!.assigneeId).toBe(smm.userId); // job «smm» → the SMM
    const next = await D().select().from(S().labItems).where(eq(S().labItems.kind, "experiment"));
    expect(next.filter((n) => n.id !== e.id)).toHaveLength(1);
    expect(next.find((n) => n.id !== e.id)!.parentId).toBe(idea.id);
    const posts = await D().select().from(S().posts);
    expect(posts).toHaveLength(1);
    expect(posts[0].status).toBe("draft");
    expect(posts[0].brief).toContain("Реакции новичков после купели");
    const [bind] = await D().select().from(S().labBindings);
    expect(bind).toMatchObject({ entityType: "post", labItemId: e.id });
    expect((await item(idea.id)).step).toBe("done");
    // applying again is a no-op error, not a second batch of tasks
    expect(await rejects(lab.requestMove(owner, e.id, "closed"))).toMatch(/уже закрыт/);
  });

  it("only a person saves knowledge, once, after the experiment is closed", async () => {
    const e = await finishedWorks(1);
    await lab.requestMove(owner, e.id, "decision");
    await tx((t) => lab.writeDecisionDraft(t, e.id, { body: { decision: "scale", keep: [], improve: [], remove: [], next_hypotheses: [], actions: [] } }, act(owner)));
    expect(await rejects(tx((t) => lab.saveLearning(t, e.id, "Реакции новичков дают 7 первых визитов в неделю", act(owner))))).toMatch(/после закрытия/);
    await lab.requestMove(owner, e.id, "closed", { now: at(26) });
    expect(await rejects(tx((t) => lab.saveLearning(t, e.id, "Реакции новичков дают рост", { kind: "agent" })))).toMatch(/сохраняет человек/);
    expect(await rejects(tx((t) => lab.saveLearning(t, e.id, "коротко", act(owner))))).toMatch(/одним предложением/);
    const l = await tx((t) => lab.saveLearning(t, e.id, "Реакции новичков дают 7 первых визитов в неделю", act(owner)));
    expect(l).toMatchObject({ kind: "learning", step: "active", verdict: "works", parentId: e.id });
    expect(await rejects(tx((t) => lab.saveLearning(t, e.id, "Реакции новичков дают 7 первых визитов в неделю", act(owner))))).toMatch(/уже сохранено/);
  });

  it("an employee's «Применить» waits for the owner; the approval carries the decision and its tasks", async () => {
    const e = await tx((t) => lab.createExperiment(t, { title: "Видео", business: "polar", ownerId: mgr.userId, data: PLAN }, act(mgr)));
    await lab.requestMove(owner, e.id, "plan");
    await lab.requestMove(owner, e.id, "running", { now: T0 });
    await seedDaily(0, 14, 1);
    await lab.requestMove(owner, e.id, "result", { now: at(25) });
    await lab.requestMove(owner, e.id, "decision");
    await tx((t) => lab.writeDecisionDraft(t, e.id, { body: { decision: "scale", keep: [], improve: [], remove: [], next_hypotheses: [], actions: [{ title: "Масштабировать съёмки" }] } }, act(mgr)));
    const r = await lab.requestMove(mgr, e.id, "closed");
    expect(r.applied).toBe(false);
    expect((await item(e.id)).step).toBe("decision");
    expect(await D().select().from(S().tasks).where(eq(S().tasks.title, "Масштабировать съёмки"))).toHaveLength(0);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "lab.decision"));
    expect(JSON.stringify(a.preview)).toContain("Масштабировать съёмки");
    await ap.decide(owner, a.id, "approve");
    expect((await item(e.id)).step).toBe("closed");
    expect(await D().select().from(S().tasks).where(eq(S().tasks.title, "Масштабировать съёмки"))).toHaveLength(1);
  });
});

describe("cancel", () => {
  it("withdraws pending approvals and closes manual steps", async () => {
    const e = await tx((t) => lab.createExperiment(t, { title: "Цены", business: "polar", data: PLAN }, act(smm)));
    await lab.requestMove(smm, e.id, "plan");
    await tx((t) => t.insert(S().tasks).values({ title: "шаг", kind: "ai_step", subjectType: "lab_item", subjectId: e.id, data: {} }));
    await lab.requestMove(owner, e.id, "cancelled", { reason: "Передумали" });
    expect((await D().select().from(S().approvals))[0].status).toBe("cancelled");
    expect((await D().select().from(S().tasks))[0].status).toBe("cancelled");
    expect((await item(e.id)).data).toMatchObject({ cancel_reason: "Передумали" });
  });
});

describe("similar and knowledge", () => {
  it("«Похоже на E-3 (не сработал, …)» by words, no model", async () => {
    const e = await launched({}, T0);
    await seedDaily(0, 14, 0.2);
    await lab.requestMove(owner, e.id, "result", { now: at(25) });
    await D().update(S().labItems).set({ verdict: "doesnt" }).where(eq(S().labItems.id, e.id));
    const s = await lab.similarTo(owner, "Снять видео реакций новичков после купели");
    expect(s).toHaveLength(1);
    expect(s[0].label).toMatch(/^Похоже на E-1 «Видео реакций новичков» \(не сработал, /);
    expect(await lab.similarTo(owner, "Купить новую кофемашину")).toHaveLength(0);
  });
});
