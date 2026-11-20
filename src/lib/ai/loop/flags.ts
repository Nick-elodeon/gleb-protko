/**
 * Флаги ИИ-контура (W2-RULES «Флаги»). Ключи заводит П9 в `auth/flags.ts`; пока их там нет, читаем напрямую:
 *   ai.loop     — запись предложений, тень, правила из комментариев. Включён, пока явно не выключен (`false`).
 *   ai.autonomy — уровень 4 с внешним эффектом. Выключен, пока явно не включён (`true`).
 */
import { loadFeatureFlags } from "../../auth/flags";

export async function aiLoopOn(): Promise<boolean> {
  return (await loadFeatureFlags())["ai.loop"] !== false;
}

export async function aiAutonomyOn(): Promise<boolean> {
  return (await loadFeatureFlags())["ai.autonomy"] === true;
}
