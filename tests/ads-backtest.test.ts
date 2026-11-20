/**
 * Backtest паузы рекламы (03-spec §7.4, §7.5 P1): без подглядывания в будущее и точные метрики на синтетике с известным ответом.
 * Чистая часть (`src/lib/ads/backtest/engine.ts`): базы не нужно.
 */
import { describe, it, expect } from "vitest";
import { combine, metricsOf, outcomeOf, pausesOn, runPauseBacktest, visibleInput, type Evaluate, type HistCampaign, type History, type PauseCase } from "@/lib/ads/backtest/engine";
import { dayShift } from "@/lib/marketing/period";
import { evaluateAll } from "@/lib/marketing/cards/engine";

const D0 = "2026-01-01";
const day = (i: number) => dayShift(D0, i);

/** Кампания Meta: ежедневный расход `spend(i)`, 20 кликов, заявки CRM по `crm(i)`. */
function camp(id: string, last: number, spend: (i: number) => number, crm: (i: number) => number = () => 0): HistCampaign {
  const days = [], crmLeads = [];
  for (let i = 0; i <= last; i++) {
    const s = spend(i);
    if (s > 0) days.push({ date: day(i), spendCents: s, impressions: 2000, clicks: 20, leads: 0 });
    if (crm(i) > 0) crmLeads.push({ date: day(i), n: crm(i) });
  }
  return { platform: "meta", id, name: `Кампания ${id}`, days, crmLeads, confirmedFrom: D0, deterministicFrom: null };
}

const TARGET = 3000; // 30 € цель цены заявки: G2 ждёт 3 цели (90 €) и 150 кликов за 14 дней

/**
 * Известный ответ (данные по день 40, цель 30 €, правило срабатывает на день 8, потом раз в 14 дней):
 *   R  тратит 20 €/день без заявок целиком          → день 8: верно (7×20 = 140 € сэкономлено), день 22: верно, день 36: неделя не прошла = «ждём»
 *   W  то же, но заявка в CRM на 12-й день          → день 8: «хуже» (заявка пошла), дальше заявки каждые 5 дней гасят правило
 *   S  тратит 10 дней и выключена сама              → день 8: «выключили», дальше расхода нет
 *   U  тратит 8 дней, потом по 1 €/день             → день 8: «неясно» (расход недели 7 € < полцены заявки)
 */
function scenario(): History {
  return {
    business: "homestory", targets: [{ from: D0, cents: TARGET }], firstDataDay: day(0), lastDataDay: day(40),
    ads: [],
    campaigns: [
      camp("R", 40, () => 2000),
      camp("W", 40, () => 2000, (i) => (i >= 12 && (i - 12) % 5 === 0 ? 1 : 0)),
      camp("S", 9, () => 2000),
      camp("U", 40, (i) => (i <= 7 ? 2000 : 100)),
    ],
  };
}

describe("backtest паузы: метрики на синтетике с известным ответом", () => {
  const rep = runPauseBacktest(scenario());
  const by = (id: string) => rep.cases.filter((c) => c.objectId === id).map((c) => [c.date, c.outcome] as const);

  it("правило срабатывает на тот день, когда накопилось 3 цели расхода и 150 кликов (данные ДО дня)", () => {
    expect(by("R")).toEqual([[day(8), "right"], [day(22), "right"], [day(36), "pending"]]);
    expect(by("W")).toEqual([[day(8), "worse"]]);
    expect(by("S")).toEqual([[day(8), "stopped"]]);
    expect(by("U")).toEqual([[day(8), "unclear"]]);
  });

  it("n, precision, worse_rate, would_have_saved_cents, lost_leads", () => {
    expect(rep).toMatchObject({ n: 5, right: 2, stopped: 1, worse: 1, unclear: 1, pending: 1 });
    expect(rep.precision).toBe(0.6); // (2 верно + 1 выключили) из 5; неясное в числитель не идёт
    expect(rep.worseRate).toBe(0.25); // 1 «хуже» из 4 с ясным итогом
    expect(rep.wouldHaveSavedCents).toBe(2 * 7 * 2000); // расход недели у двух «верно»; у «выключили» и «неясно» экономии нет
    expect(rep.lostLeads).toBe(1);
    expect(rep.byRule.G2).toEqual({ n: 5, correct: 3, worse: 1 });
    expect(rep.historyDays).toBe(41);
    expect(rep.targetKnown).toBe(true);
  });

  it("правило спит, пока данных мало или цели нет", () => {
    expect(pausesOn(scenario(), day(5)).map((p) => p.objectId)).toEqual([]); // 5 дней: 100 кликов, меньше 150
    const noTarget = { ...scenario(), targets: [] };
    expect(runPauseBacktest(noTarget)).toMatchObject({ n: 0, precision: null, worseRate: null, targetKnown: false });
  });

  it("цель цены заявки берётся на ту дату, на какую считаем (новая цель не меняет прошлое)", () => {
    const h = scenario();
    h.targets = [{ from: D0, cents: 100_000 }, { from: day(20), cents: TARGET }];
    // до 20-го дня цель 1000 €: 90 € расхода — не повод; с 20-го — повод
    expect(visibleInput(h, day(10)).targets.cplCents).toBe(100_000);
    expect(visibleInput(h, day(25)).targets.cplCents).toBe(TARGET);
    expect(pausesOn(h, day(10))).toEqual([]);
    expect(pausesOn(h, day(25)).length).toBeGreaterThan(0);
  });

  it("сводка по бизнесам считает точность из сумм, а не среднее процентов", () => {
    const a = runPauseBacktest(scenario());
    const c = combine([a, a]);
    expect(c).toMatchObject({ n: 10, right: 4, stopped: 2, worse: 2, unclear: 2 });
    expect(c.precision).toBe(0.6);
    expect(c.wouldHaveSavedCents).toBe(2 * a.wouldHaveSavedCents);
  });

  it("metricsOf на пустом списке — честные null, не ноль процентов", () => {
    expect(metricsOf([])).toMatchObject({ n: 0, precision: null, worseRate: null, wouldHaveSavedCents: 0 });
  });
});

describe("backtest паузы: M6 и вердикт «не работает»", () => {
  const row = (i: number, spend: number, leads: number) => ({ date: day(i), spendCents: spend, impressions: 2000, clicks: 20, leads });
  const days = (leads: (i: number) => number) => Array.from({ length: 31 }, (_, i) => row(i, 2000, leads(i)));

  it("M6: слабое объявление без заявок при рабочем соседе — пауза; рабочий сосед не трогается", () => {
    const h: History = {
      business: "homestory", targets: [{ from: D0, cents: TARGET }], firstDataDay: day(0), lastDataDay: day(30), campaigns: [],
      ads: [
        { adId: "A", adName: "Работает", adsetId: "s1", campaignId: "c1", days: days(() => 1) },
        { adId: "B", adName: "Слабое", adsetId: "s1", campaignId: "c1", days: days(() => 0) },
      ],
    };
    const r = runPauseBacktest(h);
    expect(r.cases.map((c) => [c.date, c.rule, c.level, c.objectId, c.outcome])).toEqual([[day(7), "M6", "ad", "B", "right"], [day(21), "M6", "ad", "B", "right"]]);
    expect(r).toMatchObject({ n: 2, precision: 1, worseRate: 0, wouldHaveSavedCents: 2 * 7 * 2000 });
  });

  it("M6: если слабое объявление потом получило заявку — «хуже»", () => {
    const h: History = {
      business: "homestory", targets: [{ from: D0, cents: TARGET }], firstDataDay: day(0), lastDataDay: day(14), campaigns: [],
      ads: [
        { adId: "A", adName: "Работает", adsetId: "s1", campaignId: "c1", days: days(() => 1).slice(0, 15) },
        { adId: "B", adName: "Слабое", adsetId: "s1", campaignId: "c1", days: days((i) => (i === 10 ? 1 : 0)).slice(0, 15) },
      ],
    };
    const r = runPauseBacktest(h);
    expect(r.cases.map((c) => [c.date, c.outcome])).toEqual([[day(7), "worse"]]);
    expect(r).toMatchObject({ worse: 1, lostLeads: 1, precision: 0, worseRate: 1 });
  });

  it("вердикт: кампания Google «не работает» (3 цели без заявок по данным платформы) — случай правила «verdict»", () => {
    const h: History = {
      business: "homestory", targets: [{ from: D0, cents: TARGET }], firstDataDay: day(0), lastDataDay: day(20), ads: [],
      campaigns: [{ platform: "google", id: "g1", name: "Search", days: days(() => 0).slice(0, 21), crmLeads: [], confirmedFrom: null, deterministicFrom: null }],
    };
    const r = runPauseBacktest(h);
    expect(r.cases[0]).toMatchObject({ rule: "verdict", platform: "google", level: "campaign", objectId: "g1", outcome: "right" });
  });

  it("без цели вердикт сравнивает с серединой цены заявки своих объявлений (как на экране): нет трёх объявлений с заявками — молчит", () => {
    const h: History = {
      business: "homestory", targets: [], firstDataDay: day(0), lastDataDay: day(30), campaigns: [],
      ads: [{ adId: "B", adName: "Слабое", adsetId: "s1", campaignId: "c1", days: days(() => 0) }],
    };
    expect(runPauseBacktest(h).cases).toEqual([]);
  });
});

describe("backtest паузы: без подглядывания в будущее", () => {
  const h = scenario();
  /** То же, что `h`, но всё с даты `from` включительно искажено до неузнаваемости: расход ×100, заявки везде. */
  function poisoned(from: string): History {
    const bad = (c: HistCampaign): HistCampaign => ({
      ...c,
      days: c.days.map((d) => (d.date >= from ? { ...d, spendCents: d.spendCents * 100, clicks: d.clicks * 100, leads: 50 } : d)),
      crmLeads: [...c.crmLeads.filter((x) => x.date < from), ...Array.from({ length: 60 }, (_, i) => ({ date: dayShift(from, i), n: 9 }))],
    });
    return { ...h, campaigns: h.campaigns.map(bad) };
  }

  it("решение на день D не меняется, что бы ни случилось с D и позже", () => {
    for (const i of [8, 9, 15, 22, 30]) {
      const d = day(i);
      expect(pausesOn(poisoned(d), d)).toEqual(pausesOn(h, d));
    }
  });

  it("решение на D равно решению по истории, обрезанной до D-1 (будущего нет вообще)", () => {
    for (const i of [8, 15, 22, 30]) {
      const d = day(i);
      const cut: History = { ...h, lastDataDay: dayShift(d, -1), campaigns: h.campaigns.map((c) => ({ ...c, days: c.days.filter((x) => x.date < d), crmLeads: c.crmLeads.filter((x) => x.date < d) })) };
      expect(pausesOn(cut, d)).toEqual(pausesOn(h, d));
    }
  });

  it("в правила попадают только строки в окне [D-28, D-1]: шпион на входе правил", () => {
    const seen: { today: string; min: string; max: string }[] = [];
    const spy: Evaluate = (input) => {
      const dates = [...input.campaigns.flatMap((c) => [...c.days.map((d) => d.date), ...c.crmLeads.map((d) => d.date)]), ...input.ads.flatMap((a) => a.days.map((d) => d.date))].sort();
      if (dates.length) seen.push({ today: input.today, min: dates[0], max: dates.at(-1)! });
      return evaluateAll(input);
    };
    runPauseBacktest(h, { evaluate: spy });
    expect(seen.length).toBeGreaterThan(20);
    for (const s of seen) {
      expect(s.max < s.today).toBe(true);
      expect(s.min >= dayShift(s.today, -28)).toBe(true);
    }
  });

  it("итог (будущее) читается отдельно и отдаёт «ждём», пока неделя не прошла", () => {
    expect(outcomeOf(h, { level: "campaign", platform: "meta", objectId: "R", refCplCents: TARGET }, day(36)).outcome).toBe("pending");
    expect(outcomeOf(h, { level: "campaign", platform: "meta", objectId: "R", refCplCents: TARGET }, day(34)).outcome).toBe("right");
    // правило видит день D, а итог неделя после D: заявка В день D уже «после», а не «до»
    const withLeadOnD = { ...h, campaigns: h.campaigns.map((c) => (c.id === "R" ? { ...c, crmLeads: [{ date: day(20), n: 1 }] } : c)) };
    expect(outcomeOf(withLeadOnD, { level: "campaign", platform: "meta", objectId: "R", refCplCents: TARGET }, day(20)).outcome).toBe("worse");
    expect(pausesOn(withLeadOnD, day(20)).map((p) => p.objectId)).toContain("R"); // правило до D-1 заявки не видело
  });

  it("мёртвый объект (не тратил вчера и позавчера) в срабатывания не попадает", () => {
    const dead: History = { ...h, campaigns: [camp("Z", 40, (i) => (i <= 5 ? 4000 : 0))] };
    expect(runPauseBacktest(dead).cases.filter((c) => c.date > day(8))).toEqual([]);
  });

  it("случаи сортируются по дате и хранятся не больше 60", () => {
    const many: PauseCase[] = runPauseBacktest(h).cases;
    expect([...many].sort((a, b) => a.date.localeCompare(b.date))).toEqual(many);
    expect(many.length).toBeLessThanOrEqual(60);
  });
});
