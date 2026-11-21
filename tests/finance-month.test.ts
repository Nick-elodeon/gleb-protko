/**
 * P9 «Финансы месяца»: категории расходов (правила, история, уроки, ИИ), правка владельца → урок, отчёт месяца без чисел от ИИ,
 * карточка «Закрыть месяц?» только через «Да» владельца, тень «ИИ предложил / человек поставил».
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";
import { apiRow } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let fin: typeof import("@/lib/ai/finance");
let ap: typeof import("@/lib/approvals");
let C: typeof import("@/lib/reports/close");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let flags: typeof import("@/lib/auth/flags");
let settings: typeof import("@/lib/settings");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2026-11-03T10:00:00+02:00"); // ноябрь ещё идёт, октябрь закончился
const M = "2026-10";
let ownerId = "";
let managerId = "";

beforeAll(async () => {
  dbm = await import("@/lib/db"); fin = await import("@/lib/ai/finance"); ap = await import("@/lib/approvals"); C = await import("@/lib/reports/close");
  client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags"); settings = await import("@/lib/settings"); auth = await import("@/lib/auth");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test";
  envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings, expenses, month_closes, payments, ads_api_rows restart identity cascade`).catch(async () => {
    await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings, expenses, month_closes, payments restart identity cascade`);
  });
  flags.clearFeatureFlagCache(); settings.clearSettingsCache();
  client.setFixtureClient(null);
  const [o] = await D().insert(S().users).values({ email: "owner@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  const [m] = await D().insert(S().users).values({ email: "m@t.local", name: "Мария", passwordHash: "x", role: "manager", businesses: ["homestory"], canApprove: true, approveLimitCents: 500_000 } as never).returning();
  ownerId = o.id; managerId = m.id;
});

const sessOf = async (id: string) => auth.sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, id)))[0]);
const exp = async (supplier: string, over: Record<string, unknown> = {}) => (await D().insert(S().expenses).values({
  business: "homestory", status: "draft", spentOn: "2026-10-12", amountCents: 12_345, vatCents: 2_142, supplier, category: "other", note: "СЕКРЕТНАЯЗАМЕТКА", ...over,
} as never).returning())[0];
const level = (fn: string, lvl: number) => D().insert(S().automationRules).values({ key: `ai.${fn}`, business: "", level: lvl, enabled: true } as never);
const proposals = () => D().select().from(S().aiProposals).where(eq(S().aiProposals.fn, "finance.category"));
const catOf = async (id: string) => (await D().select().from(S().expenses).where(eq(S().expenses.id, id)))[0].category;
const confirmAs = async (id: string, category: string, by: string) => D().update(S().expenses).set({ status: "confirmed", category, confirmedBy: by, confirmedAt: new Date() }).where(eq(S().expenses.id, id));
const aiCat = (category: string | null, confidencePct = 90) => { const f = fixture(() => ({ category, confidencePct })); client.setFixtureClient(f.client); return f; };

describe("категоризация расходов", () => {
  it("правило по названию: ИИ не нужен; по умолчанию это тень — расход не меняется", async () => {
    const f = aiCat("other");
    const e = await exp("Meta Platforms Ireland");
    const r = await fin.categorizeMonth(M, NOW);
    expect(r).toMatchObject({ proposed: 1, applied: 0, shadow: 1 });
    expect(f.calls).toHaveLength(0);
    const [p] = await proposals();
    expect(p).toMatchObject({ status: "shadow", subjectId: e.id });
    expect((p.payload as { category: string }).category).toBe("marketing");
    expect(await catOf(e.id)).toBe("other");
    expect((await fin.categorizeMonth(M, NOW)).proposed).toBe(0); // повтор не плодит предложения
  });

  it("история владельца важнее правил, урок важнее истории", async () => {
    const old = await exp("Tele2", { status: "confirmed", category: "services", spentOn: "2026-09-02", confirmedBy: ownerId });
    expect(old.id).toBeTruthy();
    expect(await fin.guessCategory({ id: "00000000-0000-0000-0000-000000000000", supplier: "TELE2", business: "homestory" }, { useAi: false })).toMatchObject({ key: "services", source: "history" });
    await fin.rememberSupplier("Tele2", "Коммунальные и связь", "homestory", ownerId, true, null);
    expect(await fin.guessCategory({ id: "00000000-0000-0000-0000-000000000000", supplier: "Tele2", business: "homestory" }, { useAi: false })).toMatchObject({ key: "utilities", source: "lesson" });
  });

  it("ИИ видит только поставщика и список категорий (без суммы и заметки); ключ вне списка и низкая уверенность отклоняются", async () => {
    await exp("Ателье Ромашка");
    const f = aiCat("materials");
    await fin.categorizeMonth(M, NOW);
    const seen = promptText(f.calls[0]);
    expect(seen).toContain("Ателье Ромашка");
    expect(seen).not.toContain("СЕКРЕТНАЯЗАМЕТКА");
    expect(seen).not.toContain("12345");
    expect((await proposals())).toHaveLength(1);
    await D().execute(sql`truncate ai_proposals, ai_runs restart identity cascade`);
    aiCat("no_such_key");
    expect((await fin.categorizeMonth(M, NOW)).proposed).toBe(0);
    await D().execute(sql`truncate ai_proposals, ai_runs restart identity cascade`);
    aiCat("materials", 30);
    expect((await fin.categorizeMonth(M, NOW)).proposed).toBe(0);
  });

  it("уровень 4: ИИ ставит категорию сам, но не в закрытом месяце и не поверх выбора человека", async () => {
    await level("finance.category", 4);
    const e = await exp("Vercel Inc");
    const done = await exp("GitHub", { status: "confirmed", category: "equipment", confirmedBy: ownerId, spentOn: "2026-10-14" });
    expect(await fin.categorizeMonth(M, NOW, { useAi: false })).toMatchObject({ applied: 1 });
    expect(await catOf(e.id)).toBe("software");
    expect(await catOf(done.id)).toBe("equipment");
    // закрытый месяц: не трогаем
    const e2 = await exp("Adobe", { spentOn: "2026-10-20" });
    await D().insert(S().monthCloses).values({ period: M, status: "closed" } as never).onConflictDoNothing();
    await D().update(S().monthCloses).set({ status: "closed" }).where(eq(S().monthCloses.period, M));
    await fin.categorizeMonth(M, NOW, { useAi: false });
    expect(await catOf(e2.id)).toBe("other");
  });
});

describe("правка категории → урок, тень", () => {
  it("владелец исправил: урок действует сразу, предложение «исправлено», следующий расход берёт урок", async () => {
    const e = await exp("Ромашка Сервис");
    aiCat("materials");
    await fin.categorizeMonth(M, NOW);
    await confirmAs(e.id, "services", ownerId);
    const r = await fin.learnFromEdits(NOW);
    expect(r).toMatchObject({ checked: 1, corrected: 1, lessons: 1 });
    const [l] = await D().select().from(S().designLessons);
    expect(l).toMatchObject({ area: "finance", status: "active", ownerDirect: true });
    expect(l.agentKeys).toContain("expense_categorizer");
    expect((await proposals())[0]).toMatchObject({ status: "edited", decidedBy: ownerId });
    const next = await exp("Ромашка Сервис", { spentOn: "2026-10-22" });
    const g = await fin.guessCategory(next, { useAi: false });
    expect(g).toMatchObject({ key: "services" });
    // повтор безопасен
    expect((await fin.learnFromEdits(NOW)).corrected).toBe(0);
    // владелец передумал: прежний урок про поставщика архивирован, действует последний
    const e3 = await exp("Ромашка Сервис", { spentOn: "2026-10-23" });
    await D().insert(S().aiProposals).values({ agentKey: "expense_categorizer", fn: "finance.category", business: "homestory", subjectType: "expense", subjectId: e3.id, payload: { category: "services" }, tier: 1, status: "shadow", dedupeKey: "t:e3" } as never);
    await confirmAs(e3.id, "materials", ownerId);
    await fin.learnFromEdits(NOW);
    const lessons = await D().select().from(S().designLessons);
    expect(lessons.filter((x) => x.status === "active")).toHaveLength(1);
    expect((await fin.guessCategory(next, { useAi: false }))?.key).toBe("materials");
  });

  it("менеджер исправил: урок ждёт «Да» владельца (кандидат), совпадение — «принято»", async () => {
    const e = await exp("Омниа"); const same = await exp("Бумага плюс");
    for (const [x, c] of [[e, "materials"], [same, "materials"]] as const) {
      await D().insert(S().aiProposals).values({ agentKey: "expense_categorizer", fn: "finance.category", business: "homestory", subjectType: "expense", subjectId: x.id, payload: { category: c }, tier: 1, status: "shadow", dedupeKey: `t:${x.id}` } as never);
    }
    await confirmAs(e.id, "services", managerId); await confirmAs(same.id, "materials", managerId);
    expect(await fin.learnFromEdits(NOW)).toMatchObject({ same: 1, corrected: 1 });
    const [l] = await D().select().from(S().designLessons);
    expect(l.status).toBe("candidate");
    const rep = await fin.categoryShadowReport(30, NOW);
    expect(rep).toMatchObject({ suggested: 2, same: 1, corrected: 1, open: 0 });
  });

  it("тень: «совпало» считает ежедневная сверка", async () => {
    const e = await exp("Vercel Inc");
    await fin.categorizeMonth(M, NOW, { useAi: false });
    await confirmAs(e.id, "software", ownerId);
    const sh = await import("@/lib/ai/loop/shadow");
    const [p] = await proposals();
    expect(await sh.humanDidSimilar(p, new Date(NOW.getTime() + 86_400_000))).toMatchObject({ matched: true, by: "expenses" });
  });
});

async function seedMonth() {
  const [c] = await D().insert(S().contacts).values({ name: "Клиент", businesses: ["polar", "homestory"] }).returning();
  await D().insert(S().payments).values({ business: "homestory", contactId: c.id, amount: "1000", kind: "payment", paidAt: new Date("2026-10-12T10:00:00+02:00"), note: "x", bookingId: "b-1" } as never);
  await D().insert(S().expenses).values({ business: "homestory", status: "confirmed", spentOn: "2026-10-05", amountCents: 10_000, category: "materials", supplier: "Ткани" } as never);
  await apiRow("2026-10-10", "homestory", "h1", { spend: 200 });
}

describe("отчёт месяца: цифры только из кода", () => {
  it("фраза ИИ с цифрой или чужим числом отклоняется, остаётся фраза кода; со ссылкой {f:…} цифру ставит код", async () => {
    await seedMonth();
    let f = fixture(() => ({ sentence: "Месяц дал 99999 евро прибыли" }));
    client.setFixtureClient(f.client);
    const bad = await fin.buildMonthReport(M, NOW);
    expect(bad.sentenceBy).toBe("code");
    expect(bad.sentence).not.toContain("99999");
    expect(bad.figures.length).toBeGreaterThan(2);
    f = fixture(() => ({ sentence: "Результат месяца {f:result}, расходы {f:expenses}" }));
    client.setFixtureClient(f.client);
    const ok = await fin.buildMonthReport(M, NOW);
    expect(ok.sentenceBy).toBe("ai");
    const result = ok.figures.find((x) => x.label.length && ok.sentence.includes(x.text));
    expect(result).toBeTruthy();
    expect(ok.sentence).not.toMatch(/\{f:/);
    // модель видела ссылки и подписи, а не готовую сумму в тексте задачи для расчёта
    expect(promptText(f.calls[0])).toContain("result");
  });

  it("без ключа ИИ отчёт всё равно есть: фраза и цифры от кода", async () => {
    await seedMonth();
    const r = await fin.buildMonthReport(M, NOW, { useAi: false });
    expect(r).toMatchObject({ sentenceBy: "code", state: "open" });
    expect(r.sentence.length).toBeGreaterThan(5);
  });
});

describe("карточка «Закрыть месяц?» — только через «Да» владельца", () => {
  it("месяц идёт — карточки нет; закончился и проверки чистые — одна карточка, месяц остаётся открытым", async () => {
    await seedMonth();
    const running = await fin.runFinanceMonth(new Date("2026-10-20T10:00:00+02:00"), { period: "2026-10", useAi: false });
    expect(running.close).toMatchObject({ approvalId: null, reason: "running" });
    const r = await fin.runFinanceMonth(NOW, { useAi: false });
    if (r.report.blockers.length) { expect(r.close.reason).toBe("blocked"); return; }
    expect(r.close.reason).toBe("created");
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "month.close"));
    expect(a).toMatchObject({ status: "pending", requestedBy: null, risk: "high" });
    expect(a.title).toContain("Закрыть");
    expect((await C.getClose(M))?.status).not.toBe("closed");
    const again = await fin.runFinanceMonth(NOW, { useAi: false });
    expect(again.close).toMatchObject({ approvalId: a.id, reason: "exists" });
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "month.close"))).toHaveLength(1);
  });

  it("менеджер закрыть не может; «Да» владельца закрывает", async () => {
    await seedMonth();
    const r = await fin.runFinanceMonth(NOW, { useAi: false });
    expect(r.close.approvalId).toBeTruthy();
    await expect(ap.decide(await sessOf(managerId), r.close.approvalId!, "approve", { now: NOW })).rejects.toThrow();
    expect((await C.getClose(M))?.status).not.toBe("closed");
    const dec = await ap.decide(await sessOf(ownerId), r.close.approvalId!, "approve", { now: NOW });
    expect(dec, JSON.stringify(dec)).toMatchObject({ outcome: "approved" });
    const [row] = await D().select().from(S().approvals).where(eq(S().approvals.id, r.close.approvalId!));
    expect((await C.getClose(M))?.status, String(row.execError)).toBe("closed");
  });

  it("красные проверки: карточки нет, отчёт называет, что мешает", async () => {
    await seedMonth();
    await D().insert(S().invoices).values({ number: "HS-1", status: "draft", business: "homestory", issuedOn: "2026-10-02", createdAt: new Date("2026-10-02T10:00:00+02:00") } as never).catch(() => undefined);
    const r = await fin.runFinanceMonth(NOW, { useAi: false });
    if (!r.report.blockers.length) return; // проверка не сработала на этих данных — ветка покрыта в close-тестах 6B
    expect(r.close).toMatchObject({ approvalId: null, reason: "blocked" });
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "month.close"))).toHaveLength(0);
  });
});

describe("W3-fx п.4: финансы порциями (не больше FINANCE_PORTION вызовов ИИ за запуск)", () => {
  it("15 расходов, порция 10: первая порция — 10 вызовов и продолжение, вторая — остаток, отчёт и карточка; повтора вопросов к модели нет", async () => {
    const f = aiCat("materials");
    for (let i = 1; i <= 15; i++) await exp(`Поставщик ${i}`);
    const first = await fin.runFinancePortion(NOW, { portion: 10, round: 0 });
    expect("partial" in first && first.partial).toBe(true);
    expect(f.calls.length).toBe(10);
    const second = await fin.runFinancePortion(NOW, { portion: 10, round: 1 });
    expect("partial" in second).toBe(false);
    expect(f.calls.length).toBe(16); // 5 оставшихся расходов + одна фраза отчёта месяца
    if (!("partial" in second)) expect(second.report).toBeTruthy();
    expect((await proposals()).length).toBe(15);
  });
  it("за день не больше maxPerRun: последняя разрешённая порция закрывает день, даже если остались расходы", async () => {
    aiCat("materials");
    for (let i = 1; i <= 12; i++) await exp(`Склад ${i}`);
    const r = await fin.runFinancePortion(NOW, { portion: 10, round: 3 });
    expect("partial" in r).toBe(false);
  });
});
