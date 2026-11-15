import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetMetricsDb } from "./metrics-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let m: typeof import("@/lib/metrics/index");
let eng: typeof import("@/lib/engine");
let ap: typeof import("@/lib/approvals");
const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2030-01-16T08:00:00+02:00");
const RULE = "hs.quote_followup";
let ownerId = "";

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetMetricsDb();
  eng = await import("@/lib/engine");
  await import("@/lib/metrics/rules"); // подключает процессы 3C (интегратор добавит import в engine/index.ts)
  m = await import("@/lib/metrics/index");
  ap = await import("@/lib/approvals");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate metric_daily, automation_rules, automation_runs, domain_events, approvals, settings, users restart identity cascade`);
  (await import("@/lib/settings")).clearSettingsCache();
  const [u] = await D().insert(S().users).values({ email: "owner@t.local", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = u.id;
  await eng.ensureEngineRules();
  await eng.setRuleEngine(RULE, true);
  await eng.updateRule(RULE, { level: 3 });
});

/** n решений по процессу за последние дни: `clean` без правок, `edited` с правками, `rejected` отклонено. */
async function decisions(ruleKey: string, o: { clean: number; edited?: number; rejected?: number; daysAgo?: number }) {
  const mk = async (status: "approved" | "rejected", edited: boolean) => {
    const [run] = await D().insert(S().automationRuns).values({ ruleKey, triggerKind: "event", status: "succeeded", idempotencyKey: crypto.randomUUID() }).returning();
    await D().insert(S().approvals).values({
      kind: "quote.send", title: "КП", status, runId: run.id, decidedBy: ownerId, decidedAt: new Date(NOW.getTime() - (o.daysAgo ?? 3) * 86_400_000),
      editedPayload: edited ? { text: "правка" } : null,
    });
  };
  for (let i = 0; i < o.clean; i++) await mk("approved", false);
  for (let i = 0; i < (o.edited ?? 0); i++) await mk("approved", true);
  for (let i = 0; i < (o.rejected ?? 0); i++) await mk("rejected", false);
}

describe("autopilot.level_suggestions", () => {
  it("≥90 % без правок за месяц при ≥10 решениях → одно предложение в «Решениях», уровень сам не меняется", async () => {
    await decisions(RULE, { clean: 18, edited: 2 }); // 90 %
    const r = await m.requestLevelSuggestions(NOW);
    expect(r.suggested).toEqual([RULE]);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"));
    expect(a).toMatchObject({ status: "pending", assigneeRole: "owner", payload: { ruleKey: RULE, fromLevel: 3, toLevel: 4 } });
    expect(a.summary).toMatch(/18 из 20/);
    expect((await eng.ruleConfig(RULE)).level).toBe(3); // только предложение
    // повтор в тот же месяц — без дубля
    expect((await m.requestLevelSuggestions(NOW)).suggested).toEqual([]);
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"))).toHaveLength(1);
  });

  it("не предлагает: мало решений, <90 %, старые решения, уровень не «Спросить меня», процесс выключен, отклонённые считаются", async () => {
    await decisions(RULE, { clean: 9 });
    expect(await m.levelSuggestions(NOW)).toHaveLength(0); // 9 < 10
    await decisions(RULE, { clean: 0, edited: 3 });
    expect(await m.levelSuggestions(NOW)).toHaveLength(0); // 9 из 12 = 75 %
    await D().execute(sql`truncate approvals, automation_runs`);
    await decisions(RULE, { clean: 20, daysAgo: 40 });
    expect(await m.levelSuggestions(NOW)).toHaveLength(0); // старше месяца
    await D().execute(sql`truncate approvals, automation_runs`);
    await decisions(RULE, { clean: 9, rejected: 1 });
    expect((await m.levelSuggestions(NOW)).map((x) => x.ruleKey)).toEqual([RULE]); // 90 % ровно
    await decisions(RULE, { clean: 0, rejected: 1 });
    expect(await m.levelSuggestions(NOW)).toHaveLength(0); // 9 из 11 = 81,8 %
    await D().execute(sql`truncate approvals, automation_runs`);
    await decisions(RULE, { clean: 20 });
    await eng.updateRule(RULE, { level: 2 });
    expect(await m.levelSuggestions(NOW)).toHaveLength(0);
    await eng.updateRule(RULE, { level: 3, enabled: false });
    expect(await m.levelSuggestions(NOW)).toHaveLength(0);
  });

  it("«Принять» меняет уровень, «Отклонить» — нет; процесс не предлагает то же в этом месяце после отказа", async () => {
    await decisions(RULE, { clean: 20 });
    await m.requestLevelSuggestions(NOW);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"));
    const sess = { userId: ownerId, name: "Глеб", role: "owner" as const, businesses: ["polar", "homestory"] as ("polar" | "homestory")[], flags: {}, features: {}, job: "owner" };
    const dec = await ap.decide(sess as never, a.id, "reject");
    expect(dec.outcome).toBe("rejected");
    await eng.drainEngine({ now: NOW });
    expect((await eng.ruleConfig(RULE)).level).toBe(3);
    expect((await m.requestLevelSuggestions(NOW)).suggested).toEqual([]); // в этом месяце не возвращается
    // следующий месяц — новое предложение, принимаем
    const next = new Date("2030-02-05T08:00:00+02:00");
    await D().execute(sql`update approvals set decided_at = ${new Date(next.getTime() - 3 * 86_400_000).toISOString()}::timestamptz where kind <> 'rule.level_change'`);
    expect((await m.requestLevelSuggestions(next)).suggested).toEqual([RULE]);
    const [b] = await D().select().from(S().approvals).where(eq(S().approvals.status, "pending"));
    const r = await ap.decide(sess as never, b.id, "approve");
    expect(r.outcome).toBe("approved");
    await eng.drainEngine({ now: next });
    expect((await eng.ruleConfig(RULE)).level).toBe(4);
  });
});

describe("процессы в движке: ночной расчёт и предложения — по одному запуску в сутки", () => {
  it("сборщик: до 02:00 ничего; после — один запуск metrics.nightly, повторные минуты и второй вызов ничего не делают", async () => {
    const early = new Date("2030-01-16T01:00:00+02:00"), later = new Date("2030-01-16T03:00:00+02:00");
    await eng.runRuleSweeps(early);
    expect(await D().select().from(S().metricDaily)).toHaveLength(0);
    await eng.runRuleSweeps(later);
    const rows = await D().select().from(S().metricDaily);
    expect(rows.length).toBeGreaterThan(1000);
    const runs = await D().select().from(S().automationRuns).where(eq(S().automationRuns.ruleKey, "metrics.nightly"));
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("succeeded");
    await eng.runRuleSweeps(new Date(later.getTime() + 60_000));
    expect(await D().select().from(S().automationRuns).where(eq(S().automationRuns.ruleKey, "metrics.nightly"))).toHaveLength(1);
    expect(await D().select().from(S().metricDaily)).toHaveLength(rows.length);
    // на следующий день — новый запуск
    await eng.runRuleSweeps(new Date("2030-01-17T03:00:00+02:00"));
    expect(await D().select().from(S().automationRuns).where(eq(S().automationRuns.ruleKey, "metrics.nightly"))).toHaveLength(2);
  });

  it("процесс level_suggestions виден движку: уровень 3 по умолчанию, потолок 3; запуск кладёт предложение в «Решения»", async () => {
    const def = eng.getRule("autopilot.level_suggestions")!;
    expect([def.defaultLevel, def.maxLevel]).toEqual([3, 3]);
    await decisions(RULE, { clean: 15 });
    await eng.runRuleSweeps(new Date("2030-01-16T07:00:00+02:00"));
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"))).toHaveLength(1);
    const [run] = await D().select().from(S().automationRuns).where(eq(S().automationRuns.ruleKey, "autopilot.level_suggestions"));
    expect(run.status).toBe("succeeded");
  });
});
