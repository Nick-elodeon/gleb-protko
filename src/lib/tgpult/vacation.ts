/** «Отпуск с 20 по 27, Анна до 100 €» → a draft of the pause / delegate; nothing changes until «Подтвердить». */
import { can } from "../auth/can";
import type { Session } from "../auth";
import { teamUsers } from "@/app/api/tasks/_lib";
import { answer, clearKeyboard, say } from "./io";
import { isVacationText, parseVacation } from "./intent";
import { vacationPort } from "./ports";
import { renderVacation } from "./render";
import { clearPending, getPending, setPending, takePending } from "./state";
import type { TgCallback } from "./types";

const EXAMPLE = "Напишите так: «Отпуск с 20 по 27, Анна до 100 €» (даты, кто решает за вас и до какой суммы).";
const OWNER_ONLY = "Пауза исходящих и помощник по решениям доступны владельцу.";

export { isVacationText };

/** True when the text was handled (a draft shown or a refusal given). */
export async function handleVacationText(chatId: string, session: Session, text: string, now = new Date()): Promise<boolean> {
  const pending = await getPending(chatId, now.getTime());
  const editing = pending?.kind === "vacation" && pending.editing;
  if (!isVacationText(text) && !editing) return false;
  if (!can(session, "automation.pause")) { await say(chatId, OWNER_ONLY); return true; }
  const draft = parseVacation(text, { users: await teamUsers(), now });
  if (!draft) { await say(chatId, `Не нашёл даты. ${EXAMPLE}`); return true; }
  await setPending(chatId, { kind: "vacation", draft, editing: false, at: now.getTime() });
  const m = renderVacation(draft);
  await say(chatId, m.html, m.keyboard);
  return true;
}

/** `vac:ok|edit|no` */
export async function handleVacationCallback(q: TgCallback, chatId: string, session: Session, action: string) {
  const messageId = q.message?.message_id;
  if (action === "no") { await clearPending(chatId); await clearKeyboard(chatId, messageId); return void await answer(q.id, "Отменил"); }
  if (!can(session, "automation.pause")) return void await answer(q.id, OWNER_ONLY);
  const p = await getPending(chatId);
  if (p?.kind !== "vacation") return void await answer(q.id, "Черновик устарел: напишите заново");
  if (action === "edit") {
    await setPending(chatId, { ...p, editing: true, at: Date.now() });
    await answer(q.id);
    return void await say(chatId, `Пришлите отпуск заново одной строкой. ${EXAMPLE}`);
  }
  if (action !== "ok") return void await answer(q.id);
  const port = vacationPort();
  if (!port) {
    await answer(q.id, "Пауза и делегат пока не подключены");
    return void await say(chatId, "Пауза исходящих и помощник по решениям ещё не подключены в панели: ничего не изменено. Черновик остаётся, нажмите «Подтвердить» позже.");
  }
  const taken = await takePending(chatId);
  if (taken?.kind !== "vacation") return void await answer(q.id, "Уже применено");
  try {
    const msg = await port.apply(session, taken.draft);
    await clearKeyboard(chatId, messageId);
    await answer(q.id, "Готово");
    await say(chatId, `✅ ${msg}`);
  } catch (e) {
    await setPending(chatId, { ...taken, at: Date.now() });
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}
