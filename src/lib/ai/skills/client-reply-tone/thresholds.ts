/** Тон ответов клиентам (01-ai-autonomy P7). Окно отправки и частота — в «Лимитах автономии», здесь только текст. */
export const thresholds = {
  replyMaxSentences: 4,
  /** Вопрос в конце — не больше одного. */
  questionsMax: 1,
} as const;
