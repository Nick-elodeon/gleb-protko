/**
 * Сборка волны 2: встречные запросы пакетов, закрытые интегратором.
 *  - ежедневный обход `levelChangeSweep` в расписании ИИ-контура;
 *  - `lab.decision_card` идёт тем же обходом движка, что и `lab.report` (`runSweeps`);
 *  - `addDecisionComment` — официальный вход для комментария к уже принятому решению, бот пользуется им;
 *  - `ai.polar_triage_text` выключен по умолчанию; `ai_proposals` чистится общим truncate.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let loop: typeof import("@/lib/ai/loop");
let jobs: typeof import("@/lib/ai/loop/jobs");
let flags: typeof import("@/lib/auth/flags");
let ownerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  loop = await import("@/lib/ai/loop");
  jobs = await import("@/lib/ai/loop/jobs");
  flags = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings, lab_items, lab_reports, lab_measurements restart identity cascade`);
  flags.clearFeatureFlagCache();
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  ownerId = u.id;
});

const proposal = (over: Record<string, unknown> = {}) => D().insert(S().aiProposals).values({
  agentKey: "t", agentVersion: 1, fn: "content.plan", business: "homestory", source: "ai", facts: {}, payload: {}, why: "", risk: "low", effect: "internal",
  tier: 3, dedupeKey: `t:${Math.random()}`, status: "approved", decidedAt: new Date(), decidedBy: ownerId, decidedVia: "web", ...over,
} as never).returning().then((r) => r[0]);

describe("ежедневный обход «10 «Да» подряд»", () => {
  it("стоит в расписании ИИ-контура раз в день", () => {
    const row = jobs.AI_LOOP_SCHEDULES.find((s) => s[0] === "levels");
    expect(row?.[1]).toMatch(/^\d+ \d+ \* \* \*$/);
  });

  it("задача находит ряд, у которого карточка не появилась сама, и кладёт её один раз", async () => {
    for (let i = 0; i < 10; i++) await proposal({ decidedAt: new Date(Date.now() - i * 60_000) });
    const first = (await jobs.runAiLoopJob("levels")) as string[];
    expect(first).toHaveLength(1);
    const [c] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"));
    expect(c).toMatchObject({ status: "pending", business: "homestory" });
    expect((await jobs.runAiLoopJob("levels")) as string[]).toEqual([]); // второй день подряд: карточка уже ждёт
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"))).toHaveLength(1);
  });

  it("при выключенном ai.loop обход пропускается", async () => {
    await flags.setFeatureFlag("ai.loop", false);
    for (let i = 0; i < 10; i++) await proposal();
    expect(await jobs.runAiLoopJob("levels")).toMatchObject({ skipped: expect.any(String) });
    expect(await D().select().from(S().approvals)).toHaveLength(0);
  });
});

describe("addDecisionComment", () => {
  it("дописывает комментарий к принятому решению и ставит разбор в очередь воркера, запись есть в журнале", async () => {
    const [a] = await D().insert(S().approvals).values({ kind: "content.plan", title: "План", status: "approved", payload: {}, dedupeKey: "a1" } as never).returning();
    const p = await proposal({ approvalId: a.id, decisionComment: "ок" });
    expect(await loop.addDecisionComment({ approvalId: a.id }, "  но без цен  ", { actorId: ownerId, via: "telegram" })).toBe(true);
    const [after] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, p.id));
    expect(after.decisionComment).toBe("ок\nно без цен");
    expect(after.feedbackState).toBe("pending");
    const log = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, a.id));
    expect(log.length).toBeGreaterThan(0);
  });

  it("по номеру предложения тоже; пустой текст и ожидающее решение не трогает", async () => {
    const done = await proposal();
    const open = await proposal({ status: "pending", decidedAt: null });
    expect(await loop.addDecisionComment({ proposalId: done.id }, "позже короче")).toBe(true);
    expect(await loop.addDecisionComment({ proposalId: done.id }, "   ")).toBe(false);
    expect(await loop.addDecisionComment({ proposalId: open.id }, "рано")).toBe(false);
    const [o] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, open.id));
    expect(o.decisionComment).toBeNull();
  });

  it("бот пишет комментарий только через неё, а не прямо в таблицу", () => {
    const src = readFileSync("src/lib/tgpult/wiring.ts", "utf8");
    expect(src).toContain("addDecisionComment");
    expect(src).not.toMatch(/update\(P\)|schema\.aiProposals/);
  });
});

describe("движок: lab.decision_card стоит рядом с lab.report", () => {
  it("тот же обход `runSweeps` кладёт решение по пробе в ленту, без ручного вызова правила", async () => {
    const E = await import("@/lib/engine");
    await import("@/lib/lab/rules");
    await E.ensureEngineRules();
    const [item] = await D().insert(S().labItems).values({ kind: "experiment", title: "Реклама на новичков", business: "polar", step: "decision", data: { budget_cents: 15_000, duration_days: 14 } } as never).returning();
    await D().insert(S().labReports).values({ itemId: item.id, kind: "decision", version: 1, verdict: "doesnt", body: { decision: "kill", keep: [], improve: [], remove: ["Реклама"], next_hypotheses: [], actions: [] }, status: "draft" } as never);
    const out = await E.runSweeps(new Date());
    expect(String(out["rule sweeps"])).not.toMatch(/^error/);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "lab.decision"));
    expect(a).toMatchObject({ status: "pending", entityId: item.id });
  });
});

describe("флаги и общий truncate", () => {
  it("текст клиентов Polar в ИИ по умолчанию выключен, контур включён, автономия выключена", () => {
    expect(flags.FEATURE_DEFAULTS["ai.polar_triage_text"]).toBe(false);
    expect(flags.FEATURE_DEFAULTS["ai.loop"]).toBe(true);
    expect(flags.FEATURE_DEFAULTS["ai.autonomy"]).toBe(false);
  });
  it("ai_proposals входит в общий truncate тестов", () => {
    expect(readFileSync("tests/setup-db.ts", "utf8")).toMatch(/truncate [^`]*\bai_proposals\b/);
  });
});
