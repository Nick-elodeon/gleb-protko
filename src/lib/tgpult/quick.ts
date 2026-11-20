/**
 * Quick add from the chat (text or a transcribed voice note): the same parser and the same task service as the web
 * (`resolveQuick` → `createTask`). Answer: «Создал T-215 · @Анна · завтра 12:00 · Иванов» [Отменить] [Открыть].
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import type { User } from "../db/schema";
import { can } from "../auth/can";
import { createTask, setTaskStatus } from "../crm/tasks";
import { UserError } from "../crm/errors";
import { userActor, withTx } from "../mutate";
import { deliverMany, undeliveredSince } from "../notify/telegram";
import { resolveQuick } from "@/app/api/quickadd/parse/resolve";
import { answer, clearKeyboard, esc, say } from "./io";
import { explicitTask, isTaskText } from "./intent";
import { renderTaskCreated } from "./render";
import type { TgCallback } from "./types";

export type QuickCtx = { chatId: string; user: User; session: Session; text: string; via: "text" | "voice" };

/** True when the text was a task (created, or refused with a reason); false → the caller treats it as a question. */
export async function handleQuickText(c: QuickCtx, now = new Date()): Promise<boolean> {
  const ex = explicitTask(c.text);
  const r = await resolveQuick(ex.text, c.session, { now });
  if (!isTaskText(ex.text, r.chips, ex.explicit)) return false;
  if (!r.title) { await say(c.chatId, "Что нужно сделать? Напишите задачу одной строкой: «Анне: позвонить Иванову завтра до 12»."); return true; }
  const assigneeId = r.assigneeId ?? c.user.id;
  const business = r.business ?? null;
  if (!can(c.session, "entity.write", { type: "task", business, ownerIds: { assigneeId, createdBy: c.user.id } })) {
    await say(c.chatId, "Нет прав создавать такую задачу. Её можно поставить себе или в вашем бизнесе.");
    return true;
  }
  const since = new Date();
  try {
    const task = await withTx((tx) => createTask(tx, {
      title: r.title, assigneeId, dueAt: r.dueAt ?? null, priority: r.priority, business,
      contactId: r.contactId ?? null, orderId: r.orderId ?? null,
      data: { source: "telegram", via: c.via },
    }, userActor(c.user.id)));
    await deliverMany(await undeliveredSince({ type: "task", id: task.id }, since)).catch(() => undefined);
    const [assignee] = assigneeId ? await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, assigneeId)) : [];
    const ref = r.resolved.find((x) => x.id);
    const m = renderTaskCreated({
      id: task.id, number: task.number, title: task.title, dueAt: task.dueAt, dueHasTime: r.dueHasTime ?? false,
      assigneeName: assignee?.name ?? null, contactName: ref?.type === "contact" ? ref.label : null, refLabel: ref?.type === "order" ? ref.label : null,
    }, now);
    await say(c.chatId, m.html, m.keyboard);
  } catch (e) {
    await say(c.chatId, `⚠️ ${esc(e instanceof UserError || e instanceof Error ? e.message : "Не удалось создать задачу")}`);
  }
  return true;
}

/** `tq:<taskId>:undo` — «Отменить»: the task becomes cancelled (can() on the task, audit by the service). */
export async function handleTaskUndo(q: TgCallback, chatId: string, user: User, session: Session, taskId: string) {
  const [t] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t) return void await answer(q.id, "Задача уже удалена");
  if (!can(session, "entity.write", { type: "task", business: t.business, ownerIds: { assigneeId: t.assigneeId, createdBy: t.createdBy } })) {
    return void await answer(q.id, "Нет доступа к этой задаче. Откройте панель или попросите владельца.");
  }
  if (t.createdBy !== user.id && session.role !== "owner") return void await answer(q.id, "Отменить может только автор");
  if (t.status === "cancelled") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Уже отменена"); }
  if (t.status === "done") return void await answer(q.id, "Задача уже выполнена");
  try {
    await withTx((tx) => setTaskStatus(tx, taskId, "cancelled", userActor(user.id)));
    await clearKeyboard(chatId, q.message?.message_id);
    await answer(q.id, `T-${t.number} отменена`);
  } catch (e) {
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}
