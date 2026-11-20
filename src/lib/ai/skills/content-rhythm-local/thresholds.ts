/**
 * Ритм контента локального сервиса (01-ai-autonomy §2.2, P3). Доли рубрик — в настройках бренда (`settings.content.pillars`,
 * по умолчанию `DEFAULT_RUBRICS` в content/d/pure.ts), здесь — только ритм недели.
 */
export const thresholds = {
  postsPerWeekMin: 3,
  postsPerWeekMax: 4,
  storiesPerWeekMin: 5,
  storiesPerWeekMax: 7,
  /** Не больше одного поста-предложения на столько постов. */
  offerEvery: 4,
  /** Рубрика с риском high (предложение) — не чаще раза в неделю. */
  highRiskPerWeek: 1,
  /** Не повторять тему, если она была за столько дней. */
  repeatTopicDays: 60,
  /** Слотов в неделю максимум (01-ai-autonomy P3 §4). */
  maxSlotsPerWeek: 7,
} as const;
