/** Утренняя сводка владельцу (01-ai-autonomy P12, 03-spec §7.5): сколько пунктов и сообщений. */
export const thresholds = {
  /** Действий «что решить сегодня». */
  maxActions: 3,
  /** Рисков «что может сорваться». */
  maxRisks: 3,
  /** Сообщений владельцу в день от сводок. */
  maxMessagesPerDay: 2,
  /** Длина заголовка, слов. */
  headlineMaxWords: 14,
} as const;
