/** 3A: manual mode (ai_step + form from zod), same apply, «Пусть сделает ИИ», idempotency/debounce/singleton, daily_brief. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ai: typeof import("@/lib/ai");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let ownerId: string;
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = () => ({ kind: "user" as const, id: ownerId });
const applied: { out: unknown; mode: string }[] = [];

const Hyp = z.object({
  hypotheses: z.array(z.object({
    if: z.string().min(3).describe("Если…"), then: z.string().min(3).describe("то…"), metric_key: z.enum(["bookings", "leads"]), baseline: z.number(),
  })).min(1).max(3),
});

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ai = await import("@/lib/ai");
  client = await import("@/lib/ai/client");
  envm = await import("@/lib/env");
  ai.defineAgent({
    key: "t_hyp", title: "Сформулировать гипотезы", purpose: "Предложить 1–3 гипотезы по идее.",
    input: z.object({ idea: z.string() }), output: Hyp,
    context: (_e, i) => ({ facts: { idea: i.idea, baseline_bookings: 42 }, hint: "База: 42 записи за 8 недель" }),
    humanForm: { prefill: () => ({ hypotheses: [{ if: "", then: "", metric_key: "bookings", baseline: 42 }] }), step: { n: 2, of: 5 } },
    apply: async (out, c) => { applied.push({ out, mode: c.mode }); },
  });
  ai.defineAgent({
    key: "t_appr", title: "С апрувом", purpose: "x", input: z.object({}), output: z.object({ v: z.number() }), approval: "lab.hypotheses",
    context: () => ({ facts: {} }), apply: async (out, c) => { applied.push({ out, mode: c.mode }); },
  });
  ai.defineAgent({
    key: "t_deb", title: "Дебаунс", purpose: "x", input: z.object({}), output: z.object({ v: z.number() }), debounceMs: 60_000,
    context: () => ({ facts: {} }),
  });
  ai.defineAgent({
    key: "t_single", title: "Один", purpose: "x", input: z.object({}), output: z.object({ v: z.number() }), singleton: true,
    context: () => ({ facts: {} }),
  });
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  applied.length = 0;
  client.setFixtureClient(null);
});

const SYS = { kind: "system" as const };
const ent = { type: "lab_item", id: "00000000-0000-0000-0000-000000000001" };

describe("without a key: manual step", () => {
  it("creates an ai_step task for the owner with a form from the output schema and a prefill from facts", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    const r = await ai.runAgent("t_hyp", ent, { idea: "Утренние сеансы" }, SYS);
    expect(r).toMatchObject({ mode: "manual", reason: "no_key", reasonText: "ИИ не подключён — шаг делает человек." });
    expect(r.output).toBeUndefined();
    const [t] = await D().select().from(S().tasks).where(eq(S().tasks.id, r.aiStepTaskId!));
    expect(t).toMatchObject({ kind: "ai_step", assigneeId: ownerId, subjectType: "lab_item", subjectId: ent.id, title: "Сформулировать гипотезы", status: "todo" });
    const step = ai.aiStepOf(t)!;
    expect(step.aiRunId).toBe(r.runId);
    expect(step.hint).toBe("База: 42 записи за 8 недель");
    expect(step.step).toEqual({ n: 2, of: 5 });
    expect((step.form as { properties: Record<string, unknown> }).properties.hypotheses).toBeTruthy();
    expect(step.prefill).toEqual({ hypotheses: [{ if: "", then: "", metric_key: "bookings", baseline: 42 }] });
    const [run] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.id, r.runId));
    expect(run).toMatchObject({ mode: "human", status: "manual_pending", taskId: t.id, costCents: null });
    // The owner sees it in «Решения» (notification «assigned»).
    const n = await D().select().from(S().notifications).where(and(eq(S().notifications.userId, ownerId), eq(S().notifications.kind, "assigned")));
    expect(n.length).toBe(1);
  });

  it("submit: invalid → 422 with the field; valid → task done, run manual_done, the same apply", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    const r = await ai.runAgent("t_hyp", ent, { idea: "Утро" }, SYS);
    await expect(ai.submitManualStep(r.aiStepTaskId!, { hypotheses: [] }, actor())).rejects.toMatchObject({ httpStatus: 422 });
    const out = { hypotheses: [{ if: "Если открыть 7:00", then: "то записей больше", metric_key: "bookings", baseline: 42 }] };
    await ai.submitManualStep(r.aiStepTaskId!, out, actor());
    expect(applied).toEqual([{ out, mode: "manual" }]);
    const [t] = await D().select().from(S().tasks).where(eq(S().tasks.id, r.aiStepTaskId!));
    expect(t.status).toBe("done");
    const [run] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.id, r.runId));
    expect(run).toMatchObject({ status: "manual_done", output: out });
    await expect(ai.submitManualStep(r.aiStepTaskId!, out, actor())).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("«Пусть сделает ИИ» after the key appears: draft in the form, nothing applied until saved; same values → accepted", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    const r = await ai.runAgent("t_hyp", ent, { idea: "Утро" }, SYS);
    process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
    const draft = { hypotheses: [{ if: "Если 7:00", then: "то +10 %", metric_key: "bookings", baseline: 42 }] };
    client.setFixtureClient(fixture(() => draft).client);
    const d = await ai.requestAiForStep(r.aiStepTaskId!, actor());
    expect(d.mode).toBe("ai");
    expect(applied.length).toBe(0);
    const [t] = await D().select().from(S().tasks).where(eq(S().tasks.id, r.aiStepTaskId!));
    expect(ai.aiStepOf(t)!.aiDraft).toEqual(draft);
    await ai.submitManualStep(r.aiStepTaskId!, draft, actor());
    const [ar] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.id, d.runId));
    expect(ar.review).toBe("accepted");
    expect(applied.length).toBe(1);
  });
});

describe("with a key", () => {
  it("AI result → apply (mode ai); with approval → needsApproval, apply not called", async () => {
    client.setFixtureClient(fixture((p) => (p.messages[0].content.at(-1).text.includes("1–3") ? { hypotheses: [{ if: "Если 7:00", then: "то больше", metric_key: "leads", baseline: 42 }] } : { v: 1 })).client);
    const r = await ai.runAgent("t_hyp", ent, { idea: "Утро" }, SYS);
    expect(r.mode).toBe("ai");
    expect(applied[0].mode).toBe("ai");
    const a = await ai.runAgent("t_appr", null, {}, SYS);
    expect(a).toMatchObject({ mode: "ai", needsApproval: true, output: { v: 1 } });
    expect(applied.length).toBe(1);
  });

  it("invalid model answer → manual step (ai_failed); the failed attempt keeps its cost", async () => {
    client.setFixtureClient(fixture(() => ({ hypotheses: "не массив" })).client);
    const r = await ai.runAgent("t_hyp", ent, { idea: "Утро" }, SYS);
    expect(r).toMatchObject({ mode: "manual", reason: "ai_failed" });
    const rows = await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "t_hyp"));
    expect(rows.length).toBe(2);
    const failed = rows.find((x) => x.mode === "ai")!;
    expect(failed.status).toBe("failed");
    expect(failed.costCents).toBeGreaterThan(0);
    expect(failed.issues).toBeTruthy();
    expect(rows.find((x) => x.mode === "human")!.taskId).toBe(r.aiStepTaskId);
  });

  it("idempotency key, debounce and singleton do not call the model twice", async () => {
    let calls = 0;
    client.setFixtureClient({ create: async (p) => { calls++; await new Promise((res) => setTimeout(res, 50)); return fixture(() => ({ v: calls })).client.create(p, { timeoutMs: 1 }); } });
    const a = await ai.runAgent("t_appr", null, {}, SYS, { idempotencyKey: "k1" });
    const b = await ai.runAgent("t_appr", null, {}, SYS, { idempotencyKey: "k1" });
    expect(b).toMatchObject({ runId: a.runId, reused: true, output: a.output });
    expect(calls).toBe(1);
    const e = { type: "post", id: "p1" };
    const d1 = await ai.runAgent("t_deb", e, {}, SYS);
    const d2 = await ai.runAgent("t_deb", e, {}, SYS);
    expect(d2.runId).toBe(d1.runId);
    expect(calls).toBe(2);
    const [s1, s2] = await Promise.all([ai.runAgent("t_single", e, {}, SYS), ai.runAgent("t_single", e, {}, SYS)]);
    expect(s1.runId).toBe(s2.runId);
    expect(calls).toBe(3);
  });

  it("a refused attempt does not block a retry with the same idempotency key", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    const brief = { kind: "daily" as const, at: new Date("2026-11-15T06:00:00Z"), lines: [{ key: "bookings", text: "Записей сегодня: 12" }], facts: { bookings: 12 } };
    expect(await ai.dailyBrief(brief)).toBeNull();
    expect((await D().select().from(S().tasks)).length).toBe(0); // no manual step for daily_brief
    process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
    client.setFixtureClient(fixture(() => ({ headline: "Спокойный день: 12 записей", actions: [{ text: "Проверить смену", factId: "bookings" }], risks: [] })).client);
    const b = await ai.dailyBrief(brief);
    expect(b?.headline).toBe("Спокойный день: 12 записей");
    expect(ai.briefText(b!)).toBe("Спокойный день: 12 записей\n→ Проверить смену");
  });
});

describe("daily_brief validator", () => {
  it("rejects numbers that are not in the facts and unknown factIds", async () => {
    const { validateBrief } = await import("@/lib/ai/agents/daily-brief");
    const input = { lines: [{ key: "revenue", text: "Выручка вчера: 1 250 €" }, { key: "debts", text: "Долги: 3 клиента" }], facts: { revenue: 125000, debts: 3 } };
    expect(validateBrief({ headline: "Выручка 1 250 €, долги у 3 клиентов", actions: [{ text: "Напомнить 3 клиентам", factId: "debts" }], risks: [] }, input)).toEqual([]);
    const bad = validateBrief({ headline: "Выручка выросла на 15 %", actions: [{ text: "Позвонить", factId: "calls" }], risks: [] }, input);
    expect(bad.some((x) => x.includes("«15»"))).toBe(true);
    expect(bad.some((x) => x.includes("calls"))).toBe(true);
    client.setFixtureClient(fixture(() => ({ headline: "Выручка 9 999 €", actions: [], risks: [] })).client);
    expect(await ai.dailyBrief({ kind: "daily", at: new Date(), ...input })).toBeNull();
  });
});
