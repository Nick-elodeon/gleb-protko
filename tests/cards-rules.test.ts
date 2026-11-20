/**
 * M1-5: every rule of the catalogue fires on its boundary and stays silent just below it (MARKETING-PLAN H.2).
 * Target tCPA (cost of a lead) = 10 € = 1000 cents. Pure functions: no database.
 */
import { describe, it, expect } from "vitest";
import { RULE_BY_KEY, ruleDefaults } from "@/lib/marketing/rules/catalog";
import { evaluateAll } from "@/lib/marketing/cards/engine";
import { campaign, rows, crm, input, ad, d } from "./helpers/cards";

const ns = (s: string) => s.replace(/ /g, " ");
const run = (key: string, i: ReturnType<typeof input>, p: Record<string, number> = {}) => RULE_BY_KEY.get(key)!.evaluate(i, { ...ruleDefaults(key), ...p });
const cards = (key: string, i: ReturnType<typeof input>) => run(key, i).cards;

describe("G1 «мало данных»: статус, а не карточка", () => {
  it("меньше 3×цели или меньше 100 кликов: «Наблюдаем» с числами; на границе статуса нет", () => {
    const w = run("G1", input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: 200, clicks: 7 }) })] })).watches; // 28 €, 98 clicks
    expect(w).toHaveLength(1);
    expect(ns(w[0].text)).toBe("Наблюдаем: данных мало (потрачено 28 €, 0 заявок по CRM, 98 кликов; вывод после 30 € и 100 кликов).");
    expect(run("G1", input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: 215, clicks: 8 }) })] })).watches).toHaveLength(0); // 30,10 €, 112 clicks
    expect(run("G1", input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: 300, clicks: 7 }) })] })).watches).toHaveLength(1); // 42 €, 98 clicks: clicks short
  });
  it("нет цели: правило молчит", () => {
    const i = input({ targets: { cplCents: null, monthlyBudgetCents: null, budgetAssumed: true, dailyCapCents: null }, campaigns: [campaign({ days: rows(14, 1, { spendCents: 100, clicks: 3 }) })] });
    expect(run("G1", i).watches).toHaveLength(0);
  });
});

describe("G2 stop-loss", () => {
  const base = (spendPerDay: number, clicksPerDay: number, extra: Partial<Parameters<typeof campaign>[0]> = {}, o: Partial<Parameters<typeof input>[0]> = {}) =>
    input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: spendPerDay, clicks: clicksPerDay }), ...extra })], ...o });
  it("срабатывает: ≥ 3×цели за 14 дней, ≥ 150 кликов, 0 заявок", () => {
    const c = cards("G2", base(215, 11)); // 30,10 €, 154 clicks
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ ruleKey: "G2", urgency: "normal", confidence: "high", objectId: "c1" });
    expect(c[0].title).toBe("Выключить кампанию «PRC | Meta | Leads | LV»");
    expect(c[0].moneyEffect!.highCents).toBeGreaterThan(c[0].moneyEffect!.lowCents);
    expect(c[0].proposal.kind).toBe("pause");
  });
  it("не срабатывает ниже порога", () => {
    expect(cards("G2", base(214, 11))).toHaveLength(0); // 29,96 €
    expect(cards("G2", base(215, 10))).toHaveLength(0); // 140 clicks
    expect(cards("G2", base(215, 11, { crmLeads: [{ date: d(5), n: 1 }] }))).toHaveLength(0); // a lead exists
  });
  it("платформа видит заявки, CRM нет: не «выключить», а «проверьте форму»", () => {
    const e = run("G2", base(215, 11, { days: rows(14, 1, { spendCents: 215, clicks: 11, leads: 1 }) })); // 14 platform leads
    expect(e.cards).toHaveLength(0);
    expect(e.watches[0].text).toMatch(/платформа насчитала 14 заявок, в CRM их нет/);
  });
  it("трекинг не подтверждён и бизнес не зелёный: «Наблюдаем: трекинг не подтверждён»; зелёный бизнес или детерминированная кампания — карточка", () => {
    const e = run("G2", base(215, 11, { tracking: "unconfirmed" }, { health: { level: "red" } }));
    expect(e.cards).toHaveLength(0);
    expect(e.watches[0].text).toMatch(/трекинг не подтверждён/);
    expect(cards("G2", base(215, 11, { tracking: "unconfirmed" }, { health: { level: "green" } }))).toHaveLength(1);
    expect(cards("G2", base(215, 11, { tracking: "deterministic" }, { health: { level: "red" } }))).toHaveLength(1);
    expect(cards("G2", base(215, 11, { tracking: "unconfirmed" }, { health: { level: "unknown" } }))).toHaveLength(0);
  });
});

describe("G3 хуже цели", () => {
  const mk = (spendCents: number, leads: number, tracking: "confirmed" | "unconfirmed" = "confirmed", level: "green" | "red" = "green") =>
    input({ health: { level }, campaigns: [campaign({ tracking, days: [{ date: d(3), spendCents, impressions: 5000, clicks: 200, leads: 0 }], crmLeads: [{ date: d(3), n: leads }] })] });
  it("цена заявки > 2×цели при ≥ 3 заявках и расходе ≥ 5×цели", () => {
    expect(cards("G3", mk(6003, 3))).toHaveLength(1); // 20,01 €
    expect(cards("G3", mk(6000, 3))).toHaveLength(0); // exactly 2× is not worse
    expect(cards("G3", mk(9000, 2))).toHaveLength(0); // 2 leads: no verdict
    expect(cards("G3", mk(4900, 3))).toHaveLength(0); // spend < 5×
  });
  it("карточка предлагает −20 %, G3 тоже за гвардом трекинга", () => {
    expect(cards("G3", mk(6003, 3))[0].title).toMatch(/Снизить бюджет «.+» на 20 %/);
    expect(cards("G3", mk(6003, 3, "unconfirmed", "red"))).toHaveLength(0);
  });
});

describe("G4 победитель", () => {
  const mk = (l1: number, l0: number, perDay: number) => input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: perDay, clicks: 30 }), crmLeads: [{ date: d(3), n: l1 }, { date: d(10), n: l0 }] })] });
  it("цена ≤ 0,8 цели две недели подряд при ≥ 5 заявках за неделю", () => {
    expect(cards("G4", mk(5, 5, 50))).toHaveLength(1);
    expect(cards("G4", mk(4, 5, 50))).toHaveLength(0); // 4 leads in the last week
    expect(cards("G4", mk(5, 0, 50))).toHaveLength(0); // the week before has no lead
  });
  it("граница цены: 0,8×цели = 8 €, 5 заявок → до 40 € за неделю", () => {
    expect(cards("G4", mk(5, 5, 571))).toHaveLength(1); // 39,97 €
    expect(cards("G4", mk(5, 5, 572))).toHaveLength(0); // 40,04 €
  });
});

describe("G5/G6 темп месяца: только по бюджету, который задал владелец", () => {
  // budget 900 € → 30 €/day; 3 days plan = 90 €; 60 % = 54 €
  const budget = { monthlyBudgetCents: 90_000, budgetAssumed: false, cplCents: 1_000, dailyCapCents: null };
  const camp = (perDay: number) => campaign({ days: rows(14, 1, { spendCents: perDay, clicks: 10 }) });
  it("G5: меньше 60 % плана за 3 дня", () => {
    expect(cards("G5", input({ targets: budget, campaigns: [camp(1799)] }))).toHaveLength(1);
    expect(cards("G5", input({ targets: budget, campaigns: [camp(1800)] }))).toHaveLength(0);
  });
  it("G5: допущение вместо бюджета владельца и пустая реклама — тишина", () => {
    expect(cards("G5", input({ targets: { ...budget, budgetAssumed: true }, campaigns: [camp(1000)] }))).toHaveLength(0);
    expect(cards("G5", input({ targets: budget, campaigns: [] }))).toHaveLength(0);
  });
  it("G6: больше 110 % плана к дате (17 дней: план 510 €, порог 561 €)", () => {
    const m = (spent: number) => input({ targets: budget, month: { spentMtdCents: spent, dayOfMonth: 18, daysInMonth: 30, daysElapsed: 17 } });
    expect(cards("G6", m(56_101))).toHaveLength(1);
    expect(cards("G6", m(56_100))).toHaveLength(0);
    expect(cards("G6", input({ targets: { ...budget, budgetAssumed: true }, month: { spentMtdCents: 99_999, dayOfMonth: 18, daysInMonth: 30, daysElapsed: 17 } }))).toHaveLength(0);
  });
});

describe("G7 нет показов", () => {
  const camp = (perDay: number, yesterday = 0) => campaign({ days: [...rows(4, 2, { impressions: perDay, spendCents: 300, clicks: 10 }), ...(yesterday ? rows(1, 1, { impressions: yesterday }) : [])] });
  // «Сейчас» фиксировано: input().today = TODAY (2026-11-18), от реальной даты ничего не зависит.
  // G7 считает свежесть по платформе: «вчера 0 показов» верно, только если платформа уже отдала данные за вчера (по этой кампании или по другой той же платформы).
  const live = (platform: "meta" | "google" = "meta") => campaign({ id: "live", name: "Живая", platform, days: rows(4, 1, { impressions: 500, spendCents: 100, clicks: 5 }) });
  it("вчера 0 показов, за 3 дня до этого ≥ 3000: срочная карточка", () => {
    const zeroYesterday = (perDay: number) => campaign({ days: [...rows(4, 2, { impressions: perDay, spendCents: 300, clicks: 10 }), ...rows(1, 1, { impressions: 0 })] });
    const c = cards("G7", input({ campaigns: [zeroYesterday(1000)] }));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ ruleKey: "G7", urgency: "urgent" });
    expect(cards("G7", input({ campaigns: [zeroYesterday(999)] }))).toHaveLength(0);
    expect(cards("G7", input({ campaigns: [camp(1000, 5)] }))).toHaveLength(0);
  });
  it("строки за вчера у кампании нет, но платформа уже отдала вчерашние данные по другой кампании: карточка есть", () => {
    const c = cards("G7", input({ campaigns: [camp(1000), live("meta")] }));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ ruleKey: "G7", objectId: "c1", urgency: "urgent" });
  });
  it("свежесть по каждой платформе отдельно: Meta свежая, Google ещё без вчерашних данных — Google молчит", () => {
    expect(cards("G7", input({ campaigns: [campaign({ id: "g1", platform: "google", days: rows(4, 2, { impressions: 1000, spendCents: 300, clicks: 10 }) }), live("meta")] }))).toHaveLength(0);
  });
  it("у платформы вообще нет данных за вчера: это не «нет показов»", () => {
    expect(cards("G7", input({ campaigns: [camp(1000)] }))).toHaveLength(0);
  });
  it("данные устарели (синк не дошёл до вчера): это не «нет показов»", () => {
    expect(cards("G7", input({ campaigns: [camp(1000)], lastDataDay: d(2) }))).toHaveLength(0);
    expect(cards("G7", input({ campaigns: [camp(1000)], lastDataDay: null }))).toHaveLength(0);
  });
});

describe("G9 аномалия цены клика (только сообщение)", () => {
  // baseline d17..d4: 10 cents per click; recent d3..d1: 21 clicks
  const mk = (recentSpendPerDay: number, baseDays = 14) => input({ campaigns: [campaign({ days: [...rows(3 + baseDays, 4, { spendCents: 100, clicks: 10 }), ...rows(3, 1, { spendCents: recentSpendPerDay, clicks: 7 })] })] });
  it("±50 % к медиане: рост и падение", () => {
    expect(cards("G9", mk(105))).toHaveLength(1); // 15 cents: +50 %
    expect(cards("G9", mk(104))).toHaveLength(0);
    expect(cards("G9", mk(35))).toHaveLength(1); // 5 cents: −50 %
    expect(cards("G9", mk(36))).toHaveLength(0);
    expect(cards("G9", mk(105))[0].proposal.kind).toBe("info");
  });
  it("истории меньше 7 дней — молчим", () => { expect(cards("G9", mk(105, 6))).toHaveLength(0); });
});

describe("G12 невозможная цель", () => {
  const t = (monthly: number, assumed = false) => ({ cplCents: 1_000, monthlyBudgetCents: monthly, budgetAssumed: assumed, dailyCapCents: null });
  it("недельный бюджет < 15×цели (150 €): бюджет владельца 645 €/мес ≈ 150,5 €/нед — нет; 640 € — да", () => {
    expect(cards("G12", input({ targets: t(64_000) }))).toHaveLength(1);
    expect(cards("G12", input({ targets: t(65_000) }))).toHaveLength(0);
  });
  it("без бюджета владельца — по факту расхода 14 дней, с пометкой «предварительно»", () => {
    const e = cards("G12", input({ targets: t(70_000, true), campaigns: [campaign({ days: rows(14, 1, { spendCents: 1_000, clicks: 10 }) })] }));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ confidence: "low" });
    expect(e[0].evidence.sufficiency).toBe("preliminary");
    expect(cards("G12", input({ targets: t(70_000, true), campaigns: [] }))).toHaveLength(0);
  });
});

describe("M1 усталость креатива", () => {
  const days = (recentClicks: number, freq: number, imp = 1000) => [...rows(14, 8, { impressions: 1000, clicks: 50 }), ...rows(7, 1, { impressions: imp, clicks: recentClicks })].map((r) => ({ ...r, frequency: freq }));
  it("Polar: порог частоты 2,5; HomeStory: 3,0", () => {
    expect(cards("M1", input({ business: "polar", ads: [ad({ adId: "a1", days: days(20, 2.6) })] }))).toHaveLength(1);
    expect(cards("M1", input({ business: "polar", ads: [ad({ adId: "a1", days: days(20, 2.5) })] }))).toHaveLength(0);
    expect(cards("M1", input({ business: "homestory", ads: [ad({ adId: "a1", days: days(20, 3.0) })] }))).toHaveLength(0);
    expect(cards("M1", input({ business: "homestory", ads: [ad({ adId: "a1", days: days(20, 3.1) })] }))).toHaveLength(1);
  });
  it("кликабельность: падение на 30 % от пика нужно; ≥ 3000 показов нужно", () => {
    expect(cards("M1", input({ ads: [ad({ adId: "a1", days: days(30, 3) })] }))).toHaveLength(1); // 3,0 % ≤ 3,5 %
    expect(cards("M1", input({ ads: [ad({ adId: "a1", days: days(36, 3) })] }))).toHaveLength(0); // 3,6 %
    expect(cards("M1", input({ ads: [ad({ adId: "a1", days: days(20, 3, 428) })] }))).toHaveLength(0); // 2996 impressions
  });
  it("карточка творческая: без денег в доказательствах", () => {
    const c = cards("M1", input({ ads: [ad({ adId: "a1", days: days(20, 3) })] }))[0];
    expect(c.proposal.topic).toBe("creative");
    expect(c.evidence.facts.every((f) => !f.money)).toBe(true);
  });
});

describe("M4 фрагментация", () => {
  const sets = (n: number) => Array.from({ length: n }, (_, i) => ad({ adId: `a${i}`, adsetId: `s${i}`, days: rows(7, 1, { spendCents: 100, impressions: 100, clicks: 5 }) }));
  const camp = (perDay: number) => campaign({ days: rows(7, 1, { spendCents: perDay, clicks: 30 }) });
  it("> 3 групп при < 30 € в день", () => {
    expect(cards("M4", input({ campaigns: [camp(2999)], ads: sets(4) }))).toHaveLength(1);
    expect(cards("M4", input({ campaigns: [camp(2999)], ads: sets(3) }))).toHaveLength(0);
    expect(cards("M4", input({ campaigns: [camp(3000)], ads: sets(4) }))).toHaveLength(0);
  });
});

describe("M5 не выходит из обучения", () => {
  const mk = (leadsPerDay: number, nDays = 14, spend = 215) => input({ campaigns: [campaign({ days: rows(nDays, 1, { spendCents: spend, clicks: 11, leads: leadsPerDay }) })] });
  it("< 10 событий за неделю при 7+ днях работы и достаточных данных", () => {
    expect(cards("M5", mk(1))).toHaveLength(1); // 7 events
    expect(cards("M5", mk(2))).toHaveLength(0); // 14 events
    expect(cards("M5", mk(1, 5, 700))).toHaveLength(0); // only 5 days
    expect(cards("M5", mk(1, 14, 100))).toHaveLength(0); // too little spend: «мало данных»
  });
});

describe("M6 слабое объявление в группе", () => {
  const A = (spendPerDay: number, leads: number) => ad({ adId: "a", days: rows(14, 1, { spendCents: spendPerDay, clicks: 5, leads }) });
  const B = (leads: number) => ad({ adId: "b", days: rows(14, 1, { spendCents: 50, clicks: 5, leads }) });
  it("≥ 2×цели без заявок, а соседи работают", () => {
    expect(cards("M6", input({ ads: [A(143, 0), B(1)] }))).toHaveLength(1); // 20,02 €
    expect(cards("M6", input({ ads: [A(142, 0), B(1)] }))).toHaveLength(0); // 19,88 €
    expect(cards("M6", input({ ads: [A(143, 0), B(0)] }))).toHaveLength(0); // neighbours do not work either
    expect(cards("M6", input({ ads: [A(143, 0)] }))).toHaveLength(0); // a group of one
    expect(cards("M6", input({ ads: [A(143, 0), B(1)] }))[0]).toMatchObject({ objectId: "a", confidence: "low" });
  });
});

describe("evaluateAll: мало данных сильнее остальных выводов по кампании", () => {
  it("кампания с G1-статусом не получает карточку G9; G7 («нет показов») остаётся", () => {
    const low = campaign({ days: [...rows(17, 4, { spendCents: 100, clicks: 10, impressions: 1000 }), ...rows(3, 1, { spendCents: 105, clicks: 7, impressions: 1000 })] }); // 14-day spend ≈ 14 €
    const e = evaluateAll(input({ campaigns: [low] }));
    expect(e.watches.some((w) => w.ruleKey === "G1")).toBe(true);
    expect(e.cards.filter((c) => c.ruleKey === "G9")).toHaveLength(0);
    expect(cards("G9", input({ campaigns: [low] }))).toHaveLength(1); // the rule alone would speak
  });
  it("выключенное правило не считается", () => {
    const i = input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: 215, clicks: 11 }) })] });
    expect(evaluateAll(i).cards.some((c) => c.ruleKey === "G2")).toBe(true);
    expect(evaluateAll(i, { G2: { enabled: false } }).cards.some((c) => c.ruleKey === "G2")).toBe(false);
  });
  it("порог правки: свой порог G2 из параметров", () => {
    const i = input({ campaigns: [campaign({ days: rows(14, 1, { spendCents: 215, clicks: 11 }) })] });
    expect(evaluateAll(i, { G2: { params: { spendMult: 4 } } }).cards.some((c) => c.ruleKey === "G2")).toBe(false);
  });
});
