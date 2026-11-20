/**
 * П5 ИИ-контур (03-spec §7.1–7.2): жизненный цикл `ai_proposals`, решение Глеба через карточку, комментарий → правило,
 * `lessonsFor` в контексте агента, жёсткие правила блокируют предложение до показа, ✕ убирает правило сразу.
 * Сквозной случай «Готово, когда»: комментарий «не в субботу» становится правилом и меняет следующее предложение.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let loop: typeof import("@/lib/ai/loop");
let fb: typeof import("@/lib/ai/loop/feedback");
let ap: typeof import("@/lib/approvals");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let flags: typeof import("@/lib/auth/flags");
let ownerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;
const SAT = fromZonedTime("2026-11-21T12:00:00", "Europe/Riga"); // суббота
const FRI = fromZonedTime("2026-11-20T12:00:00", "Europe/Riga");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  loop = await import("@/lib/ai/loop");
  fb = await import("@/lib/ai/loop/feedback");
  ap = await import("@/lib/approvals");
  client = await import("@/lib/ai/client");
  envm = await import("@/lib/env");
  flags = await import("@/lib/auth/flags");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test";
  envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings restart identity cascade`);
  flags.clearFeatureFlagCache();
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  ownerId = u.id;
  client.setFixtureClient(null);
});

const slotProposal = (key: string, at: Date, over: Partial<Parameters<typeof loop.proposeAction>[0]> = {}) => loop.proposeAction({
  agentKey: "content_plan_writer", fn: "content.slot", business: "polar", subject: { type: "content_idea", id: key },
  payload: { title: "Пост про ритуал" }, facts: { slot: { value: 1 } }, dedupeKey: `slot:${key}`, check: { at },
  approval: { kind: "content.plan", entity: null, title: "Пост про ритуал", payload: {}, risk: "low", requestedBy: null }, ...over,
});

describe("proposeAction: lifecycle", () => {
  it("pending with a card, dedupe returns the same, decision with comment is written, comment → rule", async () => {
    const r = await slotProposal("i1", FRI);
    expect(r).toMatchObject({ status: "pending", created: true, autoExecute: false, blocked: null });
    expect(r.approvalId).toBeTruthy();
    const again = await slotProposal("i1", FRI);
    expect(again.created).toBe(false);
    expect(again.proposal!.id).toBe(r.proposal!.id);

    await ap.decide({ userId: ownerId }, r.approvalId!, "reject", { comment: "Без эмодзи, пожалуйста", reason: "off_brand_tone" });
    const [p] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, r.proposal!.id));
    expect(p).toMatchObject({ status: "rejected", decisionComment: "Без эмодзи, пожалуйста", reasonCode: "off_brand_tone", feedbackState: "pending", decidedBy: ownerId });

    const f = fixture(() => ({ kind: "preference", rule_text: "Подписи без эмодзи", polarity: "dont", area: "caption", topic: "content", agent_keys: ["carousel_composer"], fns: [], constraint: null }));
    client.setFixtureClient(f.client);
    expect(await fb.processFeedback(p.id)).toBe("done");
    const t = promptText(f.calls[0]);
    expect(t).toContain("Без эмодзи, пожалуйста");
    expect(t).not.toContain("Пост про ритуал".repeat(2));
    const [after] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, p.id));
    expect(after.feedbackState).toBe("done");
    const [l] = await D().select().from(S().designLessons).where(eq(S().designLessons.id, after.lessonIds[0]));
    expect(l).toMatchObject({ status: "active", ownerDirect: true, kind: "preference", rule: "Подписи без эмодзи", sourceProposalId: p.id });
  });

  it("комментарий менеджера не становится правилом сразу: кандидат «Предложил менеджер: принять?», включает владелец", async () => {
    const [m] = await D().insert(S().users).values({ email: "m@t.local", name: "Мария", passwordHash: "x", role: "manager", businesses: ["polar", "homestory"] } as never).returning();
    const r = await slotProposal("im1", FRI);
    await D().update(S().aiProposals).set({ status: "rejected", decidedBy: m.id, decidedAt: FRI, decisionComment: "Без эмодзи", feedbackState: "pending" }).where(eq(S().aiProposals.id, r.proposal!.id));
    client.setFixtureClient(fixture(() => ({ kind: "preference", rule_text: "Подписи без эмодзи (менеджер)", polarity: "dont", area: "caption", topic: "content", agent_keys: ["carousel_composer"], fns: [], constraint: null })).client);
    expect(await fb.processFeedback(r.proposal!.id)).toBe("done");
    const [after] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, r.proposal!.id));
    const [l] = await D().select().from(S().designLessons).where(eq(S().designLessons.id, after.lessonIds[0]));
    expect(l).toMatchObject({ status: "candidate", ownerDirect: false, createdBy: m.id });
    const { listLessons, activateLesson } = await import("@/lib/ai/loop/lessons");
    const view = (await listLessons(["polar", "homestory"])).find((x) => x.id === l.id)!;
    expect(view).toMatchObject({ status: "candidate", proposedBy: "Мария" });
    expect(await fb.decidedByOwner(m.id)).toBe(false);
    expect(await fb.decidedByOwner(ownerId)).toBe(true);
    await activateLesson(l.id);
    expect((await D().select().from(S().designLessons).where(eq(S().designLessons.id, l.id)))[0].status).toBe("active");
  });

  it("a decided card without a proposal still gets a record (comments are never lost)", async () => {
    const a = await dbm.db().transaction((tx) => ap.requestApproval(tx as never, { kind: "post.publish", entity: { type: "post", id: crypto.randomUUID() }, title: "Пост", payload: {}, risk: "low", requestedBy: null }));
    await ap.decide({ userId: ownerId }, a.id, "reject", { comment: "не сейчас" });
    const [p] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.approvalId, a.id));
    expect(p).toMatchObject({ fn: "post.publish", status: "rejected", decisionComment: "не сейчас", reasonCode: "other", source: "rule" });
  });

  it("level 1 → shadow (no card); level 0 → not shown; ai.loop off → nothing written", async () => {
    const sh = await loop.proposeAction({ agentKey: "rule:G2", fn: "ads.pause", business: "homestory", subject: { type: "meta_object", id: "c1" }, payload: {}, dedupeKey: "g2:c1" });
    expect(sh).toMatchObject({ status: "shadow", tier: 1, approvalId: null });
    await loop.setFnLevel("ads.pause", "homestory", 0, ownerId);
    const offFn = await loop.proposeAction({ agentKey: "rule:G2", fn: "ads.pause", business: "homestory", payload: {}, dedupeKey: "g2:c2" });
    expect(offFn.status).toBe("cancelled");
    await flags.setFeatureFlag("ai.loop", false);
    const off = await loop.proposeAction({ agentKey: "x", fn: "content.slot", business: "polar", payload: {}, dedupeKey: "off:1" });
    expect(off).toMatchObject({ status: "off", proposal: null });
    expect((await D().select().from(S().aiProposals).where(eq(S().aiProposals.dedupeKey, "off:1"))).length).toBe(0);
  });

  it("expired card → expired proposal; executed card → done with the outcome due date", async () => {
    const r1 = await slotProposal("e1", FRI);
    const r2 = await slotProposal("e2", FRI);
    await D().update(S().approvals).set({ status: "expired" }).where(eq(S().approvals.id, r1.approvalId!));
    await ap.decide({ userId: ownerId }, r2.approvalId!, "approve");
    await D().update(S().approvals).set({ executedAt: new Date() }).where(eq(S().approvals.id, r2.approvalId!));
    await loop.syncProposals();
    const rows = await D().select().from(S().aiProposals);
    expect(rows.find((x) => x.id === r1.proposal!.id)!.status).toBe("expired");
    const done = rows.find((x) => x.id === r2.proposal!.id)!;
    expect(done.status).toBe("done");
    expect(done.outcomeDueAt!.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("lessons: constraint-block, inject, ✕ archive", () => {
  it("«не в субботу» → rule → the next Saturday proposal is blocked before it is shown; Friday passes; ✕ lifts it", async () => {
    const first = await slotProposal("s1", SAT);
    expect(first.status).toBe("pending");
    await ap.decide({ userId: ownerId }, first.approvalId!, "reject", { comment: "не в субботу" });
    const f = fixture(() => ({ kind: "rule", rule_text: "Не публиковать посты по субботам", polarity: "dont", area: "plan", topic: "content", agent_keys: ["content_plan_writer"], fns: ["content.slot", "content.plan", "post.publish"], constraint: { type: "quiet_hours", weekdays: [6] } }));
    client.setFixtureClient(f.client);
    expect(await fb.processPendingFeedback()).toMatchObject({ done: 1 });
    const [lesson] = await D().select().from(S().designLessons);
    expect(lesson).toMatchObject({ status: "active", ownerDirect: true, constraint: { type: "quiet_hours", weekdays: [6] } });

    const sat = await slotProposal("s2", SAT);
    expect(sat.status).toBe("cancelled");
    expect(sat.approvalId).toBeNull();
    expect(sat.blocked![0].text).toMatch(/не в субботу/);
    expect((await slotProposal("s3", FRI)).status).toBe("pending");

    const rules = await loop.lessonsFor("content_plan_writer", "polar");
    expect(rules.map((x) => x.rule)).toContain("Не публиковать посты по субботам");
    expect(rules[0].ref).toBe("a");

    expect(await loop.archiveLesson(lesson.id, ownerId)).toBe(true);
    expect(await loop.lessonsFor("content_plan_writer", "polar")).toEqual([]);
    expect((await slotProposal("s4", SAT)).status).toBe("pending");
  });

  it("lessonsFor goes into the agent prompt (owner_rules + skill), {r:x} refs are checked and stripped, rules_applied is written", async () => {
    await loop.createLesson({ business: null, area: "brief", rule: "Сначала деньги, потом остальное", kind: "preference", ownerDirect: true });
    const f = fixture(() => ({ headline: "Спокойный день {r:a}", actions: [], risks: [] }));
    client.setFixtureClient(f.client);
    const { dailyBrief } = await import("@/lib/ai");
    const out = await dailyBrief({ kind: "daily", at: new Date(), lines: [{ key: "ok", text: "Задач нет" }], facts: {} });
    expect(out?.headline).toBe("Спокойный день");
    const t = promptText(f.calls[0]);
    expect(t).toContain("Сначала деньги, потом остальное");
    expect(t).toContain("owner_rules");
    expect(t).toContain("Утренняя сводка владельцу"); // skill owner-brief
    const [run] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "daily_brief"));
    expect(run.rulesApplied).toHaveLength(1);
    expect(Object.keys(run.skillVersions ?? {})).toEqual(["owner-brief"]);
    const [l] = await D().select().from(S().designLessons);
    expect(l.hits).toBe(1);
  });

  it("an unknown {r:x} reference fails validation", async () => {
    await loop.createLesson({ business: null, area: "brief", rule: "Коротко", kind: "preference", ownerDirect: true });
    client.setFixtureClient(fixture(() => ({ headline: "День {r:k}", actions: [], risks: [] })).client);
    const { dailyBrief } = await import("@/lib/ai");
    expect(await dailyBrief({ kind: "daily", at: new Date(), lines: [{ key: "ok", text: "Задач нет" }], facts: {} })).toBeNull();
    const [run] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "daily_brief"));
    expect(JSON.stringify(run.issues)).toMatch(/r:k/);
  });

  it("money/ads rule → candidate «Запомнить как правило?»; never_touch only on this proposal's object; activation", async () => {
    const r = await loop.proposeAction({ agentKey: "marketing_insights", fn: "ads.budget", business: "homestory", subject: { type: "meta_object", id: "camp-9" }, payload: { title: "Поднять бюджет" }, dedupeKey: "b:1", visible: true,
      approval: { kind: "content.plan", entity: null, title: "Поднять бюджет", payload: {}, risk: "medium", requestedBy: null } });
    await ap.decide({ userId: ownerId }, r.approvalId!, "reject", { comment: "эту кампанию не трогай" });
    client.setFixtureClient(fixture(() => ({ kind: "rule", rule_text: "Кампанию не трогать", polarity: "dont", area: "ads", topic: "ads", agent_keys: ["marketing_insights"], fns: [], constraint: { type: "never_touch", objectId: "camp-9" } })).client);
    await fb.processPendingFeedback();
    const pend = await loop.pendingRuleFor(r.approvalId!);
    expect(pend).toMatchObject({ text: "Кампанию не трогать" });
    // кандидат ещё не действует
    expect((await loop.proposeAction({ agentKey: "rule:G4", fn: "ads.budget", business: "homestory", subject: { type: "meta_object", id: "camp-9" }, payload: {}, dedupeKey: "b:2", visible: true })).status).toBe("pending");
    expect(await loop.activateLesson(pend!.lessonId)).toBe(true);
    expect((await loop.proposeAction({ agentKey: "rule:G4", fn: "ads.budget", business: "homestory", subject: { type: "meta_object", id: "camp-9" }, payload: {}, dedupeKey: "b:3", visible: true })).status).toBe("cancelled");
    expect((await loop.proposeAction({ agentKey: "rule:G4", fn: "ads.budget", business: "homestory", subject: { type: "meta_object", id: "camp-1" }, payload: {}, dedupeKey: "b:4", visible: true })).status).toBe("pending");
  });

  it("without AI the comment becomes a candidate word for word; a health comment never goes to a model or a rule", async () => {
    process.env.ANTHROPIC_API_KEY = ""; envm.resetEnvCache();
    const a = await slotProposal("n1", FRI);
    await ap.decide({ userId: ownerId }, a.approvalId!, "reject", { comment: "реже про акции" });
    const b = await slotProposal("n2", FRI);
    await ap.decide({ userId: ownerId }, b.approvalId!, "reject", { comment: "у клиентки травма спины, не пиши ей" });
    await fb.processPendingFeedback();
    const lessons = await D().select().from(S().designLessons);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ rule: "реже про акции", status: "candidate", ownerDirect: false });
    const [pb] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.approvalId, b.approvalId!));
    expect(pb.feedbackState).toBe("skipped");
    expect((await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "feedback_to_rule"))).filter((r) => r.mode === "ai" && r.status === "succeeded")).toHaveLength(0);
  });

  it("aiWillLearn: only where lessonsFor is wired", () => {
    expect(loop.aiWillLearn("content.slot")).toBe(true);
    expect(loop.aiWillLearn("ads.pause")).toBe(true);
    expect(loop.aiWillLearn("brief.daily")).toBe(true);
    expect(loop.aiWillLearn("message.send")).toBe(false);
    expect(loop.aiWillLearn("quote.send")).toBe(false);
  });
});

describe("autonomy: tiers and limits in one place", () => {
  const base = { fn: "ads.pause", effect: "external_reversible" as const, configured: 4, preset: "bold" as const, autonomyFlag: true, stopped: false, outboundPaused: false, night: false, requireReview: false };
  it("level 4 with an external effect only with the flag, «Смело», no stop, not at night, no «спрашивать меня»", () => {
    expect(loop.computeTier(base).tier).toBe(4);
    expect(loop.computeTier({ ...base, autonomyFlag: false }).tier).toBe(3);
    expect(loop.computeTier({ ...base, preset: "normal" }).tier).toBe(3);
    expect(loop.computeTier({ ...base, stopped: true }).tier).toBe(3);
    expect(loop.computeTier({ ...base, night: true }).tier).toBe(3);
    expect(loop.computeTier({ ...base, requireReview: true }).reason).toMatch(/спрашивать/);
    expect(loop.computeTier({ ...base, effect: "external_irreversible" }).tier).toBe(3);
    expect(loop.computeTier({ ...base, effect: "internal", preset: "careful", autonomyFlag: false }).tier).toBe(4);
    expect(loop.computeTier({ ...base, configured: 1 }).tier).toBe(1);
  });
  it("бюджет ИИ — один источник правды (ai_config): лимиты автономии читают его, старое число в settings не мешает", async () => {
    const { updateAiConfig, getAiConfig } = await import("@/lib/ai/config");
    await updateAiConfig({ monthlyCents: 6000, alertPercent: 80 }, { kind: "user", id: ownerId });
    // как на бою: в settings.autonomy_limits осталось старое 20 €
    await D().execute(sql`insert into settings (key, business, value) values ('autonomy_limits', null, '{"preset":"normal","aiBudget":{"monthlyCents":2000,"warnPercent":50}}'::jsonb)
      on conflict (key, (coalesce(business, ''))) do update set value = excluded.value`);
    expect((await loop.getAutonomyLimits()).aiBudget).toEqual({ monthlyCents: 6000, warnPercent: 80 });
    const r = await loop.setAutonomyLimits({ preset: "careful", aiBudget: { monthlyCents: 100, warnPercent: 10 } });
    expect(r.aiBudget).toEqual({ monthlyCents: 6000, warnPercent: 80 });
    expect((await getAiConfig()).monthlyCents).toBe(6000);
    const [row] = (await D().execute(sql`select value from settings where key = 'autonomy_limits'`)) as unknown as { value: Record<string, unknown> }[];
    expect(row.value.aiBudget).toBeUndefined();
    await updateAiConfig({ monthlyCents: 9000 }, { kind: "user", id: ownerId });
    expect((await loop.getAutonomyLimits()).aiBudget.monthlyCents).toBe(9000);
  });
  it("presets: «Обычно» by default, stored and merged; messages only 09–20", async () => {
    expect((await loop.getAutonomyLimits()).preset).toBe("normal");
    await loop.setAutonomyLimits({ preset: "careful" });
    expect((await loop.getAutonomyLimits()).preset).toBe("careful");
    expect(loop.mergeLimits({ preset: "wild", messages: { fromHour: 99 } })).toMatchObject({ preset: "normal", messages: { fromHour: 23 } });
    // «Осторожно»: автосообщения клиентам без «Да» не уходят даже днём (находка 3 проверки W2; раньше тест закреплял ошибку)
    expect(await loop.checkAutonomy("message", { now: fromZonedTime("2026-11-20T10:00:00", "Europe/Riga") })).toMatchObject({ ok: false, code: "preset" });
    await loop.setAutonomyLimits({ preset: "normal" });
    expect(await loop.checkAutonomy("message", { now: fromZonedTime("2026-11-20T21:30:00", "Europe/Riga") })).toMatchObject({ ok: false });
    expect(await loop.checkAutonomy("message", { now: fromZonedTime("2026-11-20T10:00:00", "Europe/Riga") })).toMatchObject({ ok: true });
    expect(await loop.checkAutonomy("money", {})).toMatchObject({ ok: false });
    expect(await loop.checkAutonomy("ads", { now: FRI })).toMatchObject({ ok: false, reason: expect.stringMatching(/Обычно.*реклама только через/) });
    await loop.setAutonomyLimits({ preset: "bold" });
    expect(await loop.checkAutonomy("ads", { now: FRI })).toMatchObject({ ok: false, reason: expect.stringMatching(/месячный потолок/) });
  });
});
