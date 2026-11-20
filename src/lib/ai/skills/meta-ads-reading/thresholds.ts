/**
 * Пороги чтения рекламы. Значения правил G/M/K перенесены из `src/lib/marketing/rules/*` (`defaults`) БЕЗ изменений;
 * тест `ai-skills` сверяет их с `ruleDefaults(key)`, чтобы числа не разошлись. Правила считают код, модель только объясняет.
 */
export const RULES = {
  G1: { minSpendMult: 3, minClicks: 100, windowDays: 14 },
  G2: { spendMult: 3, minClicks: 150, windowDays: 14, maxPlatformLeads: 2 },
  G3: { ratio: 2, minLeads: 3, minSpendMult: 5, windowDays: 14, cutPct: 20 },
  G4: { ratio: 0.8, minLeads: 5, raisePct: 20 },
  G5: { share: 0.6, windowDays: 3 },
  G6: { cap: 1.1, minDays: 3 },
  G7: { minPrevImpressions: 3000, prevDays: 3 },
  G8: { days: 3, minClicksPerDay: 20, stableBand: 0.4, baseDays: 11, minBaseLeads: 3 },
  G9: { deviation: 0.5, recentDays: 3, baseDays: 14, minHistoryDays: 7, minClicks: 20 },
  G11: { minWeeks: 4, ratio: 2, minClicks: 30, minConversions: 5 },
  G12: { mult: 15, minSpendDays: 7 },
  G13: { minClicks: 50, minSpendCents: 2000, windowDays: 14 },
  G14: { share: 0.4, minLeads: 10 },
  M1: { frequency: 3, frequencyPolar: 2.5, ctrDrop: 0.3, minImpressions: 3000 },
  M4: { maxAdsets: 3, dailyCents: 3000, windowDays: 7 },
  M5: { minEvents: 10, minDays: 7, windowDays: 7, minSpendMult: 3, minClicks: 100 },
  M6: { spendMult: 2, windowDays: 14 },
  K1: { minSnapshots: 7, cpcGrowth: 0.3, shareDropPp: 10 },
  K2: { withinDays: 3 },
} as const;

/** Правила обращения с кабинетом (01-ai-autonomy P1 §4, 03-spec §7.4). */
export const HANDLING = {
  /** После любой правки объект не трогаем столько часов. */
  noTouchHoursAfterChange: 72,
  /** Шаг изменения бюджета за раз, %. */
  maxBudgetStepPct: 20,
  /** Суммарный рост за 30 дней, %. */
  cumulativeRaisePct30d: 30,
  /** По одному-двум дням (выходные, праздники) выводов не делаем. */
  minDaysForTrend: 3,
} as const;

export const thresholds = { ...RULES, ...HANDLING };
