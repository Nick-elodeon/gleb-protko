/**
 * Approval buttons (2B in Telegram): `appr:<id>:ok|no|open`, «Утвердить зелёные» `apprg:ask|go|undo:<batch>`.
 * Callback data carries only ids; on every press the service is asked for the current state and `can('approval.decide')`
 * decides. Client texts and money are «Открыть» only, even if somebody forges `ok` for them (SPEC §3.20).
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import { sessionFromUser, type Session } from "../auth";
import type { User } from "../db/schema";
import { can } from "../auth/can";
import { delegateAllows, getApprovalPolicy } from "../approvals/policy";
import { answer, clearKeyboard, esc, linkLine, row, say, urlButton } from "./io";
import { onlyOpen } from "./intent";
import { approvalsPort, type ApprovalView } from "./ports";
import { renderApproval } from "./render";
import type { TgCallback } from "./types";

/** The same answer as the web (`canDecide` of 2B): own right, or the vacation delegate within the limit. */
const canDecide = async (s: Session, a: ApprovalView) =>
  can(s, "approval.decide", { authorId: a.authorId, amountCents: a.amountCents, business: a.business })
  || delegateAllows(await getApprovalPolicy(), s, { kind: a.kind, amountCents: a.amountCents, business: a.business, requestedBy: a.authorId });
const pathOf = (a: Pick<ApprovalView, "id" | "href">) => a.href || `/decisions?open=${a.id}`;

/** Send one approval to the people who decide it (called by 2B / the engine after `requestApproval` commits). */
export async function deliverApproval(approvalId: string, userIds: string[]): Promise<number> {
  const port = approvalsPort();
  const a = port ? await port.get(approvalId) : null;
  if (!a || a.status !== "pending") return 0;
  let sent = 0;
  for (const uid of new Set(userIds)) {
    const [u] = await db().select().from(schema.users).where(eq(schema.users.id, uid));
    if (!u?.telegramChatId || !u.active) continue;
    const s = await sessionFromUser(u);
    // Somebody who cannot decide it (their own request, over their limit) gets «Открыть» only.
    const m = renderApproval(a, { openOnly: !(await canDecide(s, a)) });
    if (await say(u.telegramChatId, m.html, m.keyboard)) sent++;
  }
  return sent;
}

export async function handleApprovalCallback(q: TgCallback, chatId: string, _user: User, session: Session, id: string, action: string) {
  const port = approvalsPort();
  if (!port) return void await answer(q.id, "Решения пока не подключены");
  const a = await port.get(id);
  if (!a) return void await answer(q.id, "Элемент не найден: возможно, его удалили");
  if (action === "open") {
    await answer(q.id);
    return void await say(chatId, `Откройте в панели: ${esc(a.title)}${linkLine(pathOf(a))}`, [row(urlButton("Открыть", pathOf(a)))]);
  }
  // M3-3 / H.5: a cabinet pause from Telegram needs a SECOND screen in the same chat (no accidental pause): ok → «Да, пауза» (okc)
  if (action === "no2") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Не ставим"); }
  const cabinet = /^ads\./.test(a.kind);
  if (action !== "ok" && action !== "no" && !(action === "okc" && cabinet)) return void await answer(q.id);
  if (a.status !== "pending") {
    await clearKeyboard(chatId, q.message?.message_id);
    return void await answer(q.id, "Это уже решено");
  }
  if (onlyOpen(a)) {
    await answer(q.id, "Текст клиенту и деньги — только в панели");
    return void await say(chatId, `Решите в панели: ${esc(a.title)}${linkLine(pathOf(a))}`, [row(urlButton("Открыть", pathOf(a)))]);
  }
  if (!(await canDecide(session, a))) return void await answer(q.id, "Нет прав решать это");
  if (cabinet && action === "ok") {
    await answer(q.id);
    return void await say(chatId, `Поставить на паузу: ${esc(a.title)}?\nПеред отправкой объект перечитаем; если он изменился — ничего не сделаем.`,
      [row({ text: "Да, пауза", callback_data: `appr:${id}:okc` }, { text: "Отмена", callback_data: `appr:${id}:no2` })]);
  }
  try {
    const msg = await port.decide(session, id, action === "ok" || action === "okc" ? "approve" : "reject", { via: "telegram" });
    await clearKeyboard(chatId, q.message?.message_id);
    await answer(q.id, msg.slice(0, 180));
    await say(chatId, `${action === "ok" || action === "okc" ? "✅ Одобрено" : "❌ Отклонено"} · ${esc(a.title)}`);
  } catch (e) {
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}

/** Green ones the user may decide from here (never client texts or money). */
export async function greenFor(session: Session): Promise<ApprovalView[]> {
  const port = approvalsPort();
  if (!port) return [];
  const out: ApprovalView[] = [];
  for (const a of await port.listGreen(session)) if (a.status === "pending" && !onlyOpen(a) && (await canDecide(session, a))) out.push(a);
  return out;
}

/** `apprg:ask` — the list and a confirmation; `apprg:go` — approve; `apprg:undo:<batchKey>` — «Отменить пакет». */
export async function handleGreenCallback(q: TgCallback, chatId: string, session: Session, step: string, arg?: string) {
  const port = approvalsPort();
  if (!port) return void await answer(q.id, "Решения пока не подключены");
  if (step === "undo" && arg) {
    if (!port.undoBatch) return void await answer(q.id, "Отмена пакета недоступна");
    try {
      const n = await port.undoBatch(session, arg);
      await clearKeyboard(chatId, q.message?.message_id);
      return void await answer(q.id, n ? `Отменено: ${n}` : "Отменять уже нечего");
    } catch (e) { return void await answer(q.id, (e as Error).message.slice(0, 180)); }
  }
  const list = await greenFor(session);
  if (!list.length) { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Зелёных сейчас нет"); }
  if (step === "ask") {
    await answer(q.id);
    const lines = list.slice(0, 8).map((a) => `• ${esc(a.title)}`);
    if (list.length > 8) lines.push(`…и ещё ${list.length - 8}`);
    return void await say(chatId, [`<b>Утвердить зелёные: ${list.length}</b>`, ...lines].join("\n"), [row({ text: `Утвердить ${list.length}`, callback_data: "apprg:go" }, { text: "Отмена", callback_data: "apprg:no" })]);
  }
  if (step === "no") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Не утверждал"); }
  if (step !== "go") return void await answer(q.id);
  try {
    const r = await port.batchApprove(session, list.map((a) => a.id), { via: "telegram" });
    await clearKeyboard(chatId, q.message?.message_id);
    await answer(q.id, `Утверждено: ${r.approved}`);
    await say(chatId, `✅ Утверждено ${r.approved}${r.skipped ? ` · пропущено ${r.skipped}` : ""}${r.batchKey && port.undoBatch ? "\nПакет можно отменить 10 минут." : ""}`,
      r.batchKey && port.undoBatch ? [row({ text: "Отменить пакет", callback_data: `apprg:undo:${r.batchKey}` })] : undefined);
  } catch (e) {
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}

/** `n:<notificationId>:ok|no` — the buttons 2B puts under «Нужно решение» go through the same handler as `appr:<id>:ok|no`. */
export async function handleApprovalNotification(q: TgCallback, chatId: string, user: User, session: Session, notificationId: string, action: "ok" | "no") {
  const n = schema.notifications;
  const [row0] = await db().select().from(n).where(and(eq(n.id, notificationId), eq(n.userId, user.id)));
  if (!row0 || row0.entityType !== "approval" || !row0.entityId) return void await answer(q.id, "Сообщение не найдено");
  await handleApprovalCallback(q, chatId, user, session, row0.entityId, action);
}

/**
 * The old buttons under a post preview (`pub` / `slot` / `rej`) go through the one decision path (`approval.decide`: audit, rights,
 * checks of the service) instead of publishing directly. `pub` = «Опубликовать сейчас» (the decision carries `when: now`), `slot` = nearest slot.
 */
export async function handlePostButton(q: TgCallback, chatId: string, session: Session, action: "pub" | "slot" | "rej", postId: string) {
  const port = approvalsPort();
  if (!port?.forPost) return void await answer(q.id, "Решения пока не подключены: откройте панель");
  const id = await port.forPost(postId);
  const a = id ? await port.get(id) : null;
  if (!a) {
    await clearKeyboard(chatId, q.message?.message_id);
    return void await answer(q.id, "Этот пост уже решён или не ждёт публикации");
  }
  if (a.status !== "pending") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Это уже решено"); }
  if (!(await canDecide(session, a))) return void await answer(q.id, "Это решение за другим человеком. Откройте панель.");
  try {
    const msg = await port.decide(session, a.id, action === "rej" ? "reject" : "approve", { via: "telegram", editedPayload: action === "pub" ? { when: "now" } : undefined });
    await clearKeyboard(chatId, q.message?.message_id);
    await answer(q.id, msg.slice(0, 180));
    await say(chatId, `${action === "rej" ? "❌ Отклонено" : action === "pub" ? "🚀 Одобрено: публикуем сейчас" : "🕒 Одобрено: выйдет в ближайший слот"} · ${esc(a.title)}`);
  } catch (e) {
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}
