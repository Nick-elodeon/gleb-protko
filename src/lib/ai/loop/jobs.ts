/**
 * Задачи воркера ИИ-контура: одна очередь `ai-loop` с ключевыми расписаниями (`{ job }`), каждая задача идемпотентна.
 *
 *   outbox   * * * * *     автоотправка сообщений после окна отмены (S4)
 *   sync     *\/5 * * * *  карточки → статусы предложений (истекло, выполнено, сбой; окно уровня 4 прошло)
 *   feedback *\/2 * * * *  комментарии Глеба → правила (`feedback_to_rule`)
 *   cards    *\/15 * * * * карточки правил рекламы → предложения (source = rule)
 *   outcomes 20 8 * * *    итог через N дней + автопонижение (после проверки рекламы 08:15)
 *   shadow   25 8 * * *    «ИИ предложил бы N, вы сделали похоже в M»
 *   pool     *\/5 * * * *  фото → пост после 10 минут тишины (обработчик П8); видео → ролик (предложение и очередь)
 *   montage  *\/2 * * * *  очередь «видео из бота → ролик»: сборка монтажа ИИ, затем карточка после рендера (`video-editor/auto.ts`)
 *   adsbt    50 8 * * *    backtest автопаузы рекламы за год (кэш для экрана) → карточка уровня 4, если критерии и исполнитель есть
 *   levels   40 8 * * *    10 «Да» подряд → карточка «Решать такое без меня?» (`levelChangeSweep`, подстраховка к `afterYes`)
 *   finance  55 8 * * *    P9: категории расходов, уроки из правок, отчёт прошлого месяца, карточка «Закрыть месяц?» (`runFinanceMonth`)
 */
import { aiLoopOn } from "./flags";

export const AI_LOOP_SCHEDULES = [
  ["outbox", "* * * * *"],
  ["sync", "*/5 * * * *"],
  ["feedback", "*/2 * * * *"],
  ["cards", "*/15 * * * *"],
  ["outcomes", "20 8 * * *"],
  ["shadow", "25 8 * * *"],
  ["pool", "*/5 * * * *"],
  ["montage", "*/2 * * * *"],
  ["levels", "40 8 * * *"],
  ["adsbt", "50 8 * * *"],
  ["finance", "55 8 * * *"],
] as const;
export type AiLoopJob = (typeof AI_LOOP_SCHEDULES)[number][0];

export async function runAiLoopJob(job: AiLoopJob, now = new Date()): Promise<unknown> {
  // Автоотправка и синхронизация статусов работают и при выключенном контуре: это уже обещанные действия.
  if (job === "outbox") return (await import("../../engine/actions")).deliverDueScheduled(now);
  if (job === "sync") return (await import("./proposals")).syncProposals(now);
  if (!(await aiLoopOn())) return { skipped: "ai.loop выключен" };
  switch (job) {
    case "feedback": return (await import("./feedback")).processPendingFeedback();
    case "cards": return (await import("./rule-cards")).mirrorRuleCards(now);
    case "outcomes": return (await import("./outcomes")).runOutcomes(now);
    case "shadow": return (await import("./shadow")).shadowCompare(now);
    case "adsbt": {
      const { refreshPauseBacktests } = await import("../../ads/backtest/load");
      const { adsPauseLevelSweep } = await import("../../ads/backtest/readiness");
      return { backtest: await refreshPauseBacktests(now), cards: await adsPauseLevelSweep(now) };
    }
    case "finance": return (await import("../finance")).runFinanceMonth(now);
    case "levels": return (await import("../../decisions/level-change")).levelChangeSweep();
    case "montage": return (await import("../../video-editor/auto")).runMontageJob(now);
    case "pool": await import("../../pool/propose"); return (await import("./pool-propose")).runPoolPropose(now);
  }
}
