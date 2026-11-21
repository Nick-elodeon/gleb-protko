/**
 * The reason line of a manual AI step («ИИ не подключён — шаг делает человек.») is written when the step is created. It can go stale: the key is added,
 * the pause is lifted, the budget renews. The screen shows the reason by the CURRENT state: a stale «no key / pause / budget» becomes «ИИ уже подключён —
 * нажмите «Пусть сделает ИИ»». Pure: used by the task card (server) and by `<HumanStep>` (client).
 */
import { t } from "@/i18n";

/** Reasons that go away by themselves once the AI is available again. Others (health data, a client's «no AI», a disabled agent) stay true. */
export const STALE_WHEN_AI_READY: readonly string[] = ["no_key", "paused", "budget"];

export const isStaleReason = (reason: string | null | undefined, aiAvailable: boolean): boolean => aiAvailable && !!reason && STALE_WHEN_AI_READY.includes(reason);

/** The reason line to show now. */
export function stepReasonText(reason: string | null | undefined, stored: string, aiAvailable: boolean): string {
  return isStaleReason(reason, aiAvailable) ? t("tasks.aiStep.aiReadyNow") : stored;
}
