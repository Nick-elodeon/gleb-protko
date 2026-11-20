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
import { rememberCard, tgTitle } from "./cards";
import { localeOf, tr } from "./strings";
import { telegramTransport } from "../notify/telegram";
import type { TgCallback } from "./types";

/** The same answer as the web (`canDecide` of 2B): own right, or the vacation delegate within the limit. */
export const canDecide = async (s: Session, a: ApprovalView) =>
  can(s, "approval.decide", { authorId: a.authorId, amountCents: a.amountCents, business: a.business })
  || delegateAllows(await getApprovalPolicy(), s, { kind: a.kind, amountCents: a.amountCents, business: a.business, requestedBy: a.authorId });
const pathOf = (a: Pick<ApprovalView, "id" | "href">) => a.href || `/decisions?open=${a.id}`;

/** Send one approval to the people who decide it (called by 2B / the engine after `requestApproval` commits). */
export async function deliverApproval(approvalId: string, userIds: string[]): Promise<number> {
  const port = approvalsPort();
  if (!port) return 0;
  let sent = 0;
  for (const uid of new Set(userIds)) {
    const [u] = await db().select().from(schema.users).where(eq(schema.users.id, uid));
    if (!u?.telegramChatId || !u.active) continue;
    const s = await sessionFromUser(u);
    const a = await port.get(approvalId, s);
    if (!a || a.status !== "pending") continue;
    // Somebody who cannot decide it (their own request, over their limit) gets «Открыть» only.
    const m = renderApproval(a, { openOnly: !(await canDecide(s, a)), locale: localeOf(u) });
    const mid = await say(u.telegramChatId, m.html, m.keyboard);
    if (mid != null) { sent++; await rememberCard(u.telegramChatId, mid, { approvalId, mode: "card" }); }
  }
  return sent;
}

/**
 * The buttons of one card leave the message: under a single card all of them, under the brief only the rows of this card
 * (the other cards stay open). Without the current keyboard in the update (or a transport that cannot edit) — all, as before.
 */
async function dropCardButtons(q: TgCallback, chatId: string, approvalId: string) {
  const mid = q.message?.message_id;
  const kb = q.message?.reply_markup?.inline_keyboard;
  const t = telegramTransport();
  const mine = (b: { callback_data?: string }) => (b.callback_data ?? "").startsWith(`appr:${approvalId}:`);
  const others = kb?.some((r) => r.some((b) => (b.callback_data ?? "").startsWith("appr:") && !mine(b)));
  if (mid != null && kb && others && t?.editKeyboard) {
    const next = kb.map((r) => r.filter((b) => !mine(b))).filter((r) => r.length);
    return void await t.editKeyboard(chatId, mid, next).catch(() => undefined);
  }
  await clearKeyboard(chatId, mid);
}

export async function handleApprovalCallback(q: TgCallback, chatId: string, user: User, session: Session, id: string, action: string) {
  const port = approvalsPort();
  const L = localeOf(user);
  if (!port) return void await answer(q.id, "Решения пока не подключены");
  const a = await port.get(id, session);
  if (!a) return void await answer(q.id, "Элемент не найден: возможно, его удалили");
  const title = tgTitle(a, L);
  if (action === "open") {
    await answer(q.id);
    return void await say(chatId, `Откройте в панели: ${esc(title)}${linkLine(pathOf(a))}`, [row(urlButton(tr(L, "btn.open"), pathOf(a)))]);
  }
  // «Подробнее» under a brief line: the full card with «Комментарий» (a reply to it is a comment).
  if (action === "more") {
    await answer(q.id);
    const m = renderApproval(a, { openOnly: a.status !== "pending" || !(await canDecide(session, a)), locale: L });
    const mid = await say(chatId, m.html, m.keyboard);
    return void await rememberCard(chatId, mid, { approvalId: id, mode: "card" });
  }
  // M3-3 / H.5: a cabinet pause from Telegram needs a SECOND screen in the same chat (no accidental pause): ok → «Да, пауза» (okc)
  if (action === "no2") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Не ставим"); }
  const cabinet = /^ads\./.test(a.kind);
  if (action !== "ok" && action !== "no" && action !== "cm" && !(action === "okc" && cabinet)) return void await answer(q.id);
  if (a.status !== "pending") {
    await dropCardButtons(q, chatId, id);
    return void await answer(q.id, "Это уже решено");
  }
  if (onlyOpen(a)) {
    await answer(q.id, "Текст клиенту и деньги — только в панели");
    return void await say(chatId, `Решите в панели: ${esc(title)}${linkLine(pathOf(a))}`, [row(urlButton(tr(L, "btn.open"), pathOf(a)))]);
  }
  if (!(await canDecide(session, a))) return void await answer(q.id, "Нет прав решать это");
  // «Комментарий»: the answer to THIS message (text or voice) closes the card as «Нет» with the words (reply handler: cards.ts).
  if (action === "cm") {
    await answer(q.id);
    const mid = await say(chatId, esc(tr(L, "card.comment.ask")));
    return void await rememberCard(chatId, mid, { approvalId: id, mode: "comment" });
  }
  if (cabinet && action === "ok") {
    await answer(q.id);
    return void await say(chatId, `Поставить на паузу: ${esc(title)}?\nПеред отправкой объект перечитаем; если он изменился — ничего не сделаем.`,
      [row({ text: "Да, пауза", callback_data: `appr:${id}:okc` }, { text: "Отмена", callback_data: `appr:${id}:no2` })]);
  }
  try {
    const yes = action === "ok" || action === "okc";
    const msg = await port.decide(session, id, yes ? "approve" : "reject", { via: "telegram" });
    await dropCardButtons(q, chatId, id);
    await answer(q.id, msg.slice(0, 180));
    // A wish after the decision («Да» + комментарий, «Нет» + причина): the answer to this message is added to the decision.
    const mid = await say(chatId, `${yes ? "✅" : "❌"} ${esc(tr(L, yes ? "card.after.yes" : "card.after.no"))} · ${esc(title)}\n<i>${esc(tr(L, "card.after.ask"))}</i>`);
    await rememberCard(chatId, mid, { approvalId: id, mode: "after" });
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
    const lines = list.slice(0, 8).map((a) => `• ${esc(tgTitle(a))}`);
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
    await say(chatId, `${action === "rej" ? "❌ Отклонено" : action === "pub" ? "🚀 Одобрено: публикуем сейчас" : "🕒 Одобрено: выйдет в ближайший слот"} · ${esc(tgTitle(a))}`);
  } catch (e) {
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}
