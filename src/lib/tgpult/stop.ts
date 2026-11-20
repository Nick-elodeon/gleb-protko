/**
 * «Стоп» в Telegram (S3): команда /stop и кнопка «Стоп» в меню бота. Один тап = пауза (безопасное направление), без кода.
 * Поставить может владелец и менеджер; снять стоп можно только в панели, с кодом 2FA.
 */
import { sessionFromUser } from "../auth";
import type { User } from "../db/schema";
import { answer, row, say, urlButton, type Keyboard } from "./io";
import type { TgCallback } from "./types";

/** Menu of the bot (a message with buttons): decisions waiting, stop, panel. */
export function menuKeyboard(): Keyboard {
  return [
    row({ text: "Ждут решения", callback_data: "dg:dec" }, { text: "Журнал ИИ", callback_data: "jr:list" }, { text: "Стоп", callback_data: "stop:go" }),
    row(urlButton("Открыть панель", "/")),
  ];
}

/** The text of the answer after a stop (pure). */
export function stopDoneText(by: "telegram" | "panel" = "telegram"): string {
  void by;
  return "Всё остановлено ✋\nПауза: ИИ, сообщения клиентам, изменения рекламы. Автопилот переведён в режим «Вручную». Публикации и отправки не уйдут.\nСнять стоп можно только в панели: нужен код из приложения.";
}

export async function handleStopCommand(chatId: string, user: User, via: "telegram" | "panel" = "telegram"): Promise<boolean> {
  const session = await sessionFromUser(user);
  const { stopAll, canStop } = await import("../stop");
  if (!canStop(session)) {
    await say(chatId, "Остановить всё могут владелец и менеджер. Попросите их нажать «Стоп».");
    return false;
  }
  try {
    await stopAll(session, "Стоп из Telegram", via);
    await say(chatId, stopDoneText(via), [row(urlButton("Открыть настройки", "/autopilot?tab=limits"))]);
    return true;
  } catch (e) {
    console.error("[pult:stop]", (e as Error).message);
    await say(chatId, "Не получилось остановить всё. Нажмите «Стоп всё» в панели.", [row(urlButton("Открыть панель", "/"))]);
    return false;
  }
}

/** `stop:go` — the «Стоп» button of the menu. */
export async function handleStopCallback(q: TgCallback, chatId: string, user: User, step: string) {
  if (step !== "go") return void await answer(q.id);
  const ok = await handleStopCommand(chatId, user, "telegram");
  await answer(q.id, ok ? "Всё остановлено" : "Не получилось: откройте панель");
}
