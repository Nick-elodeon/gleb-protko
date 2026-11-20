/**
 * ИИ-контур (03-spec §7) — публичный контракт для других пакетов. Импортировать только отсюда.
 *
 *   proposeAction(input): Promise<ProposeResult>                     единая запись предложения ИИ/правила
 *   onApprovalDecided(tx, approval, decision): Promise<void>          хук решения (П3, approvals/service.ts)
 *   lessonsFor(agentKey, business, fn?): Promise<OwnerRule[]>         ≤12 правил Глеба для контекста агента
 *   constraintsFor(business, fn) / violations(list, subject)         жёсткие правила (проверка кодом до показа)
 *   checkAutonomy(category, ctx) / tierFor(fn, business)             лимиты автономии и уровень функции (одно место)
 *   addDecisionComment(ref, text, opts)                              комментарий к уже принятому решению (бот: ответ на «Одобрено»)
 *   pendingRuleFor(approvalId)                                       строка «Запомнить как правило?» для карточки
 *   aiWillLearn(fn)                                                  можно ли писать «ИИ учтёт» (lessonsFor подключён)
 *   shadowLine(day) / lastShadowDay()                                строка тени для брифа и журнала
 *   markExecuted / markFailed / cancelProposal                       исполнитель: выполнено, сбой, отмена в окне
 */
export { proposeAction, onApprovalDecided, addDecisionComment, linkApproval, markExecuted, markFailed, cancelProposal, syncProposals, pendingRuleFor } from "./proposals";
export type { ProposeInput, ProposeResult, ApprovalDecision } from "./proposals";
export { lessonsFor, constraintsFor, archiveLesson, activateLesson, listLessons, createLesson, lessonsWired, agentForFn, LESSON_AGENTS, MAX_LESSONS } from "./lessons";
export type { OwnerRule, LessonView, NewLesson } from "./lessons";
export { violations, requiresReview, parseConstraint, inQuietHours } from "./constraints";
export type { ConstraintSubject, ConstraintHit, ActiveConstraint } from "./constraints";
export { checkAutonomy, tierFor, computeTier, getAutonomyLimits, setAutonomyLimits, mergeLimits, PRESETS, PRESET_TEXT, LIMITS_DEFAULTS, FN_SPECS, fnSpec } from "./autonomy";
export type { Preset, AutonomyLimits, AutonomyCategory, AutonomyCheck } from "./autonomy";
export { shadowCompare, shadowLine, lastShadowDay, shadowItems, FN_TITLE } from "./shadow";
export type { ShadowDay, ShadowItem } from "./shadow";
export { replay, replayRows, REPLAYERS } from "./backtest";
export type { BacktestReport } from "./backtest";
export { readiness, autoDemote, setFnLevel } from "./levels";
export { registerPoolProposer } from "./pool-propose";
export { aiLoopOn, aiAutonomyOn } from "./flags";

import { agentForFn, lessonsWired } from "./lessons";
/** Честность (§7.2 п.5): «ИИ учтёт» только там, где правила реально попадают в контекст агента этой функции. */
export function aiWillLearn(fn: string): boolean {
  const a = agentForFn(fn);
  return !!a && lessonsWired(a);
}
