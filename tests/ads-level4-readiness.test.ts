/**
 * Автопауза рекламы, уровень 4 (03-spec §7.4, §7.5 P1): критерии из тени + backtest и честная строка вместо карточки.
 *   без права ads_management карточки нет, есть строка «нужно право управления рекламой в Meta» и «Передать исполнителю»;
 *   с правом, включёнными действиями, потолками, исполнителем и выполненными критериями — ровно одна карточка;
 *   с невыполненными критериями — карточки нет, есть «чего не хватает». Ничего не включается само.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let flags: typeof import("@/lib/auth/flags");
let ready: typeof import("@/lib/ads/backtest/readiness");
let view: typeof import("@/lib/ads/backtest/view");
let load: typeof import("@/lib/ads/backtest/load");
let auto: typeof import("@/lib/ai/loop/autonomy");
let ownerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2026-11-21T09:00:00Z");
const DAY = 86_400_000;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  flags = await import("@/lib/auth/flags");
  ready = await import("@/lib/ads/backtest/readiness");
  view = await import("@/lib/ads/backtest/view");
  load = await import("@/lib/ads/backtest/load");
  auto = await import("@/lib/ai/loop/autonomy");
});
afterAll(async () => { await dbm.closeDb(); });

beforeEach(async () => {
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, approvals, automation_rules, settings, integration_credentials, marketing_targets, ads_stats_daily, ad_accounts restart identity cascade`);
  flags.clearFeatureFlagCache();
  auto.FN_SPECS["ads.pause"].selfDo = true; // исполнитель, читающий уровень 4, считаем подключённым (по умолчанию в коде его ещё нет)
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  ownerId = u.id;
});

const report = (over: Record<string, unknown> = {}) => ({
  version: 1, business: "homestory", from: "2025-12-01", to: "2026-11-20", historyDays: 355, horizonDays: 7, targetKnown: true,
  n: 40, right: 34, stopped: 0, worse: 2, unclear: 4, pending: 1, precision: 0.85, worseRate: 0.056, wouldHaveSavedCents: 123_400, lostLeads: 2,
  byRule: { G2: { n: 40, correct: 34, worse: 2 }, M6: { n: 0, correct: 0, worse: 0 }, verdict: { n: 0, correct: 0, worse: 0 } }, cases: [], ...over,
});
async function seedBacktest(business: "polar" | "homestory", r = report({ business })) {
  await D().execute(sql`insert into settings (key, business, value, updated_at) values (${load.BACKTEST_KEY}, ${business}, ${JSON.stringify({ at: NOW.toISOString(), report: r })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value`);
}
/** Тень: предложения паузы по неизвестным объектам (в истории рекламы их нет — «ждём»), самое старое `daysAgo` дней назад. */
async function seedShadow(business: "polar" | "homestory", daysAgo: number, n = 3) {
  for (let i = 0; i < n; i++) {
    await D().insert(S().aiProposals).values({
      business, agentKey: "rule:G2", fn: "ads.pause", subjectType: "meta_object", subjectId: `c${i}`, source: "rule", status: "shadow", effect: "external_reversible", tier: 1,
      payload: { platform: "meta" }, why: "x", dedupeKey: `sh:${business}:${i}`, createdAt: new Date(NOW.getTime() - (daysAgo - i) * DAY),
    } as never);
  }
}
async function setScopes(scopes: string[] | null) {
  if (!scopes) return;
  await D().insert(S().integrationCredentials).values({ provider: "meta_ads", authMode: "system_user_token", scopes, status: "active", health: "ok" } as never);
}
async function setCaps() {
  for (const b of ["polar", "homestory"] as const) await D().insert(S().marketingTargets).values({ business: b, metric: "budget", monthlyBudgetCents: 100_000, dailyCapCents: 5_000, validFrom: "2026-01-01" } as never);
}
async function allOn() {
  await setCaps();
  await flags.setFeatureFlag("ads.actions", true);
  await flags.setFeatureFlag("ai.autonomy", true);
  await auto.setAutonomyLimits({ preset: "bold" });
  flags.clearFeatureFlagCache();
}
const cards = async () => D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"));

describe("критерии повышения до 4 для ads.pause", () => {
  it("тень 20 дней + backtest 40 случаев, верно 85 %, хуже 5,6 % → критерии выполнены", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 20);
    const c = await ready.pauseCriteria("homestory", NOW);
    expect(c.ok).toBe(true);
    expect(c).toMatchObject({ days: 20, n: 40, precision: 0.85, incidents: 0, moreDays: 0, moreCases: 0 });
    expect(c.checks.every((k) => k.ok)).toBe(true);
  });

  it("мало дней наблюдения: ещё N дней, критерии не выполнены", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 5);
    const c = await ready.pauseCriteria("homestory", NOW);
    expect(c.ok).toBe(false);
    expect(c.checks.find((k) => k.key === "days")).toMatchObject({ ok: false, have: 5, need: 14 });
    expect(c.moreDays).toBe(9);
  });

  it("мало случаев, низкая точность или частое «хуже» — не выполнены (каждое по отдельности)", async () => {
    await seedShadow("homestory", 20);
    await seedBacktest("homestory", report({ n: 12, right: 10, worse: 1, unclear: 1, precision: 0.833, worseRate: 0.09 }));
    expect((await ready.pauseCriteria("homestory", NOW)).checks.find((k) => k.key === "n")).toMatchObject({ ok: false, have: 12 });
    await seedBacktest("homestory", report({ n: 40, right: 24, worse: 4, unclear: 12, precision: 0.6, worseRate: 0.143 }));
    const c = await ready.pauseCriteria("homestory", NOW);
    expect(c.checks.filter((k) => !k.ok).map((k) => k.key)).toEqual(["precision", "worse"]);
  });

  it("сбой за 30 дней (отменённое действие) закрывает критерии", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 20);
    await D().insert(S().aiProposals).values({ business: "homestory", agentKey: "x", fn: "ads.pause", status: "failed", dedupeKey: "inc", createdAt: new Date(NOW.getTime() - 3 * DAY) } as never);
    const c = await ready.pauseCriteria("homestory", NOW);
    expect(c.incidents).toBe(1);
    expect(c.ok).toBe(false);
  });
});

describe("исполнитель и карточка", () => {
  it("без права ads_management карточки нет: честная строка и «Передать исполнителю»", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 20);
    await setScopes(["ads_read"]); await allOn();
    expect((await ready.adsPauseExecutor("homestory")).missing).toEqual(["right"]);
    expect(await ready.adsPauseLevelCheck("homestory", NOW)).toBeNull();
    expect(await cards()).toHaveLength(0);
    const v = await view.adsPauseView(["homestory"], NOW);
    const b = v.businesses[0];
    expect(b.exec?.text).toBe("Чтобы ИИ мог сам ставить на паузу, нужно право управления рекламой в Meta");
    expect(b.exec?.handoff).toMatchObject({ business: "homestory", hkey: "ads-pause-right:homestory" });
    expect(b.exec?.handoff?.instruction).toContain("ads_management"); // исполнителю нужно имя права; владельцу в строке его нет
    expect(b.exec?.text).not.toMatch(/ads_management/);
  });

  it("с правом, действиями, потолками и выполненными критериями — ровно одна карточка; повтор её не плодит; ничего не включено само", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 20);
    await setScopes(["ads_read", "ads_management"]); await allOn();
    expect(await ready.adsPauseExecutor("homestory")).toEqual({ ok: true, missing: [] });
    const id = await ready.adsPauseLevelCheck("homestory", NOW);
    expect(id).toBeTruthy();
    const [c] = await cards();
    expect(c).toMatchObject({ status: "pending", business: "homestory", title: "Пусть ИИ сам ставит на паузу убыточное?", payload: expect.objectContaining({ fn: "ads.pause", toLevel: 4 }) });
    expect(c.why).toMatch(/случаев 40/);
    expect(await ready.adsPauseLevelCheck("homestory", NOW)).toBeNull();
    expect(await ready.adsPauseLevelSweep(NOW)).toEqual([]);
    expect(await cards()).toHaveLength(1);
    // карточка ждёт «Да»: уровень не тронут
    expect(await D().select().from(S().automationRules).where(eq(S().automationRules.key, "ai.ads.pause"))).toHaveLength(0);
    expect((await view.adsPauseView(["homestory"], NOW)).businesses[0].exec?.text).toMatch(/ждёт вас в «Решениях»/);
  });

  it("критерии не выполнены — карточки нет даже при всех правах; есть «чего не хватает»", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 4);
    await setScopes(["ads_read", "ads_management"]); await allOn();
    expect(await ready.adsPauseLevelCheck("homestory", NOW)).toBeNull();
    expect(await cards()).toHaveLength(0);
    const b = (await view.adsPauseView(["homestory"], NOW)).businesses[0];
    expect(b.progress).toBe("Чтобы ИИ предложил ставить на паузу сам, нужно: ещё 10 дн. наблюдения.");
    expect(b.exec).toBeNull(); // про права говорим, когда критерии выполнены
  });

  it("недостающее по одному: действия выключены, потолков нет, исполнителя в коде нет — карточки нет", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 20);
    await setScopes(["ads_read", "ads_management"]);
    expect((await ready.adsPauseExecutor("homestory")).missing).toEqual(["actions", "caps"]);
    expect(await ready.adsPauseLevelCheck("homestory", NOW)).toBeNull();
    await allOn();
    auto.FN_SPECS["ads.pause"].selfDo = false; // как в боевом коде сейчас: исполнитель автопаузы ещё не написан
    expect((await ready.adsPauseExecutor("homestory")).missing).toEqual(["consumer"]);
    expect(await ready.adsPauseLevelCheck("homestory", NOW)).toBeNull();
    expect((await view.adsPauseView(["homestory"], NOW)).businesses[0].exec?.text).toMatch(/самой автопаузы в панели пока нет/);
    expect(await cards()).toHaveLength(0);
  });

  it("«Да» на карточке ставит уровень 4 только если условия всё ещё выполнены", async () => {
    await seedBacktest("homestory"); await seedShadow("homestory", 20);
    await setScopes(["ads_read", "ads_management"]); await allOn();
    await ready.adsPauseLevelCheck("homestory", NOW);
    const lc = await import("@/lib/decisions/level-change");
    await D().execute(sql`delete from integration_credentials`); // право отозвали, пока карточка ждала
    await lc.applyLevelChange({ fn: "ads.pause", business: "homestory" }, ownerId);
    expect(await D().select().from(S().automationRules).where(eq(S().automationRules.key, "ai.ads.pause"))).toHaveLength(0);
    await setScopes(["ads_read", "ads_management"]);
    await lc.applyLevelChange({ fn: "ads.pause", business: "homestory" }, ownerId);
    expect((await D().select().from(S().automationRules).where(eq(S().automationRules.key, "ai.ads.pause")))[0]?.level).toBe(4);
  });
});

describe("строка владельцу", () => {
  it("мало истории — честно, что нужно ещё; цифр нет", async () => {
    await seedBacktest("homestory", report({ n: 4, right: 3, worse: 0, unclear: 1, precision: 0.75, worseRate: 0, historyDays: 20 }));
    const v = await view.adsPauseView(["homestory"], NOW);
    expect(v.enough).toBe(false);
    expect(v.line).toBe("Пока мало истории: нужно ещё 6 случаев, 40 дн. истории.");
    expect(v.line).not.toMatch(/€/);
  });

  it("хватает — «верно в X из Y случаев, сэкономил бы ≈ Z €»", async () => {
    await seedBacktest("homestory");
    const v = await view.adsPauseView(["homestory"], NOW);
    expect(v.enough).toBe(true);
    expect(v.line).toMatch(/^Если бы ИИ сам ставил на паузу убыточное за последние 12 мес\.: верно в 34 из 40 случаев, сэкономил бы ≈ 1\s?234 €$/);
    expect(v.worseLine).toMatch(/В 2 случаях/);
    expect(v.tip.length).toBeLessThanOrEqual(240);
  });

  it("нет данных рекламы совсем (у Polar кабинета нет)", async () => {
    const v = await view.adsPauseView(["polar"], NOW);
    expect(v.line).toBe("Пока нет данных рекламы: проверять не на чем.");
    expect(v.businesses).toEqual([]);
  });

  it("на латышском те же числа и без кириллицы", async () => {
    await seedBacktest("homestory");
    const { withLocale } = await import("@/i18n/server");
    const x = await withLocale("lv", () => view.adsPauseView(["homestory"], NOW));
    expect(x.line).toMatch(/pareizi 34 no 40 gadījumiem, ietaupītu ≈ 1\s?234 €/);
    expect(x.line + x.tip + (x.worseLine ?? "")).not.toMatch(/[А-Яа-яЁё]/);
  });
});
