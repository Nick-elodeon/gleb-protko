/**
 * Задачи воркера ИИ-контура: ключевые расписания (`{ job }`), каждая задача идемпотентна. Очереди разделены (`AI_LOOP_QUEUES`):
 * автоотправка и синхронизация живут в своей очереди и не ждут монтажа, бэктеста и финансов; финансы идут порциями.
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

/**
 * Раскладка задач по очередям pg-boss. `expireInSeconds` — с запасом к худшему случаю одного запуска; `concurrency` — одновременно
 * в этой очереди (`localConcurrency`). Outbox и sync — отдельно: минутная автоотправка не стоит за сборкой ролика или 40 вызовами ИИ.
 */
export const AI_LOOP_QUEUES = [
  { name: "ai-loop-fast", jobs: ["outbox", "sync"], concurrency: 1, expireInSeconds: 2 * 60 },
  { name: "ai-loop", jobs: ["feedback", "cards", "outcomes", "shadow", "pool", "levels"], concurrency: 1, expireInSeconds: 10 * 60 },
  { name: "ai-loop-montage", jobs: ["montage"], concurrency: 1, expireInSeconds: 20 * 60 },
  // Две разные тяжёлые задачи могут идти одновременно; одна и та же — нет (singletonKey по задаче).
  { name: "ai-loop-heavy", jobs: ["adsbt", "finance"], concurrency: 2, expireInSeconds: 30 * 60 },
] as const satisfies readonly { name: string; jobs: readonly AiLoopJob[]; concurrency: number; expireInSeconds: number }[];
export type AiLoopQueue = (typeof AI_LOOP_QUEUES)[number]["name"];
export const queueOfJob = (job: AiLoopJob): (typeof AI_LOOP_QUEUES)[number] => AI_LOOP_QUEUES.find((q) => (q.jobs as readonly string[]).includes(job))!;

/** Финансы порциями: столько расходов (а значит не больше стольких вызовов ИИ) за один запуск; продолжение — следующей задачей. */
export const FINANCE_PORTION = 10;

export async function runAiLoopJob(job: AiLoopJob, now = new Date(), opts: { round?: number } = {}): Promise<unknown> {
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
    case "finance": {
      const { runFinancePortion } = await import("../finance");
      const r = await runFinancePortion(now, { portion: FINANCE_PORTION, round: opts.round ?? 0 });
      // Не всё разобрано за порцию: следующая порция отдельной задачей (задача не упирается в свой срок жизни).
      if ("partial" in r) {
        const { enqueue, Q } = await import("../../queue");
        await enqueue(Q.aiLoopHeavy, { job: "finance", round: (opts.round ?? 0) + 1 }, { singletonKey: `ai-loop:finance:${(opts.round ?? 0) + 1}` });
      }
      return r;
    }
    case "levels": return (await import("../../decisions/level-change")).levelChangeSweep();
    case "montage": return (await import("../../video-editor/auto")).runMontageJob(now);
    case "pool": await import("../../pool/propose"); return (await import("./pool-propose")).runPoolPropose(now);
  }
}
