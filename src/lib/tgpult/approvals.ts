/**
 * Approval buttons (2B in Telegram): `appr:<id>:ok|no|open`, «Утвердить зелёные» `apprg:ask|go|undo:<batch>`.
 * Callback data carries only ids; on every press the service is asked for the current state and `can('approval.decide')`
 * decides. Client texts and money are «Открыть» only, even if somebody forges `ok` for them (SPEC §3.20).
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { sessionFromUser, type Session } from "../auth";
import type { User } from "../db/schema";
import { can } from "../auth/can";
import { delegateAllows, getApprovalPolicy } from "../approvals/policy";
import { answer, clearKeyboard, deleteMessage, esc, linkLine, row, say, urlButton } from "./io";
import { onlyOpen } from "./intent";
import { chatRoute, eur, type ChatRoute } from "./money";
import { clearPinPrompt, getPinPrompt, moneyLimitCents, PIN_RE, pinStateOf, setPinPrompt, verifyUserPin } from "./pin";
import { notifyPinLocked, notifyPinReset, pinLockDuration } from "./pin-notify";
import { approvalsPort, type ApprovalView } from "./ports";
import { renderApproval } from "./render";
import { rememberCard, tgTitle } from "./cards";
import { localeOf, tr } from "./strings";
import { telegramTransport } from "../notify/telegram";
import type { TgCallback, TgMessage } from "./types";
import { formatInTimeZone } from "date-fns-tz";
import { TZ } from "../time";

/** The same answer as the web (`canDecide` of 2B): own right, or the vacation delegate within the limit. */
export const canDecide = async (s: Session, a: ApprovalView) =>
  can(s, "approval.decide", { authorId: a.authorId, amountCents: a.amountCents, business: a.business })
  || delegateAllows(await getApprovalPolicy(), s, { kind: a.kind, amountCents: a.amountCents, business: a.business, requestedBy: a.authorId });
/** Лимит денег в чате и есть ли у человека PIN (D11): от этого зависят кнопки карточки. */
export const moneyCtx = async (u: Pick<User, "tgPinHash">) => ({ limitCents: await moneyLimitCents(), pinSet: !!u.tgPinHash });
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
    const m = renderApproval(a, { openOnly: !(await canDecide(s, a)), locale: localeOf(u), money: await moneyCtx(u) });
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

const panelButton = (L: ReturnType<typeof localeOf>, path: string) => row(urlButton(tr(L, "btn.open.panel"), path));

/** Почему здесь нельзя решить: короткий честный текст (для ответа на нажатие и сообщения в чате). */
function panelWhy(L: ReturnType<typeof localeOf>, r: Extract<ChatRoute, { mode: "panel" }>, a: ApprovalView, limitCents: number): string {
  if (r.reason === "over_limit") return tr(L, "money.over", { amount: eur(a.amountCents ?? 0), limit: eur(limitCents) });
  if (r.reason === "no_amount") return tr(L, "money.noamount");
  if (r.reason === "ads_spend") return tr(L, "money.adsPanel");
  return tr(L, "money.panel");
}

/**
 * Страховка на сервере (S13): «Да» на деньгах проходит только в пределах лимита и со свежим PIN (раз в 7 дней), даже если кто-то
 * подделал нажатие. Остальные решения не затрагивает.
 */
export async function assertMayApprove(userId: string, a: ApprovalView, now = new Date()): Promise<void> {
  const route = chatRoute(a, await moneyLimitCents());
  if (route.mode === "plain") return;
  if (route.mode === "panel") throw new Error("panel");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u || pinStateOf(u, now).state !== "fresh") throw new Error("pin");
}

/** Сам «Да» / «Нет»: общий хвост для нажатия кнопки и для решения после ввода PIN (там нажатия нет, закрываем кнопки карточки по её номеру). */
async function finishDecision(chatId: string, user: User, session: Session, a: ApprovalView, action: "ok" | "okc" | "no", ctx: { q?: TgCallback; cardMessageId?: number | null }) {
  const port = approvalsPort();
  const L = localeOf(user);
  const title = tgTitle(a, L);
  const yes = action === "ok" || action === "okc";
  try {
    if (!port) throw new Error("no port");
    if (yes) {
      try { await assertMayApprove(user.id, a); } catch { throw new Error(tr(L, "money.guard")); }
    }
    const msg = await port.decide(session, a.id, yes ? "approve" : "reject", { via: "telegram" });
    if (ctx.q) { await dropCardButtons(ctx.q, chatId, a.id); await answer(ctx.q.id, msg.slice(0, 180)); }
    else {
      await clearKeyboard(chatId, ctx.cardMessageId ?? undefined);
      if (!/^(Одобрено|Отклонено)$/.test(msg)) await say(chatId, esc(msg));
    }
    // A wish after the decision («Да» + комментарий, «Нет» + причина): the answer to this message is added to the decision.
    const mid = await say(chatId, `${yes ? "✅" : "❌"} ${esc(tr(L, yes ? "card.after.yes" : "card.after.no"))} · ${esc(title)}\n<i>${esc(tr(L, "card.after.ask"))}</i>`);
    await rememberCard(chatId, mid, { approvalId: a.id, mode: "after" });
  } catch (e) {
    const text = (e as Error).message.slice(0, 180);
    if (ctx.q) await answer(ctx.q.id, text); else await say(chatId, `⚠️ ${esc(text)}`);
  }
}

export async function handleApprovalCallback(q: TgCallback, chatId: string, user: User, session: Session, id: string, action: string) {
  const port = approvalsPort();
  const L = localeOf(user);
  if (!port) return void await answer(q.id, "Решения пока не подключены");
  const a = await port.get(id, session);
  if (!a) return void await answer(q.id, "Элемент не найден: возможно, его удалили");
  const title = tgTitle(a, L);
  const path = pathOf(a);
  if (action === "open") {
    await answer(q.id);
    return void await say(chatId, `Откройте в панели: ${esc(title)}${linkLine(pathOf(a))}`, [row(urlButton(tr(L, "btn.open"), pathOf(a)))]);
  }
  // «Подробнее» under a brief line: the full card with «Комментарий» (a reply to it is a comment).
  if (action === "more") {
    await answer(q.id);
    const m = renderApproval(a, { openOnly: a.status !== "pending" || !(await canDecide(session, a)), locale: L, money: await moneyCtx(user) });
    const mid = await say(chatId, m.html, m.keyboard);
    return void await rememberCard(chatId, mid, { approvalId: id, mode: "card" });
  }
  // M3-3 / H.5: a cabinet pause from Telegram needs a SECOND screen in the same chat (no accidental pause): ok → «Да, пауза» (okc)
  if (action === "no2") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, "Не ставим"); }
  // «Отмена» на экране «Подтвердить сумму?»
  if (action === "mno") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, tr(L, "pin.cancelled")); }
  const cabinet = /^ads\./.test(a.kind);
  if (action !== "ok" && action !== "no" && action !== "cm" && action !== "okm" && !(action === "okc" && cabinet)) return void await answer(q.id);
  if (a.status !== "pending") {
    await dropCardButtons(q, chatId, id);
    return void await answer(q.id, "Это уже решено");
  }
  const limit = await moneyLimitCents();
  const route = chatRoute(a, limit, { manual: a.card?.type === "manual" });
  if (route.mode === "panel") {
    const why = panelWhy(L, route, a, limit);
    await answer(q.id, why.slice(0, 180));
    return void await say(chatId, `${esc(why)}\n${esc(title)}${linkLine(path)}`, [route.reason === "over_limit" || route.reason === "no_amount" ? panelButton(L, path) : row(urlButton(tr(L, "btn.open"), path))]);
  }
  if (!(await canDecide(session, a))) return void await answer(q.id, "Нет прав решать это");
  // «Комментарий»: the answer to THIS message (text or voice) closes the card as «Нет» with the words (reply handler: cards.ts).
  if (action === "cm") {
    await answer(q.id);
    const mid = await say(chatId, esc(tr(L, "card.comment.ask")));
    return void await rememberCard(chatId, mid, { approvalId: id, mode: "comment" });
  }
  // Деньги в пределах лимита: «Да» только с PIN (раз в 7 дней) и после явного подтверждения суммы.
  if (route.mode === "money" && action !== "no") {
    const [fresh] = await db().select().from(schema.users).where(eq(schema.users.id, user.id));
    const st = pinStateOf(fresh ?? user);
    const amount = eur(route.amountCents);
    if (st.state === "none") {
      await answer(q.id, tr(L, "pin.none").slice(0, 180));
      return void await say(chatId, `${esc(tr(L, "pin.none"))}\n${esc(title)}${linkLine(path)}`, [panelButton(L, path)]);
    }
    if (st.state === "locked") {
      await answer(q.id);
      const why = tr(L, "pin.locked", { time: formatInTimeZone(st.until, TZ, st.until.getTime() - Date.now() > 12 * 3600_000 ? "dd.MM HH:mm" : "HH:mm") });
      return void await say(chatId, `${esc(why)}\n${esc(title)}${linkLine(path)}`, [panelButton(L, path)]);
    }
    if (st.state === "needed") {
      await setPinPrompt(chatId, { approvalId: id, action: "ok", cardMessageId: q.message?.message_id ?? null });
      await answer(q.id);
      return void await say(chatId, esc(tr(L, "pin.ask", { what: `${title} · ${amount}` })));
    }
    if (action === "ok") {
      await answer(q.id);
      return void await say(chatId, esc(tr(L, "money.confirm", { title, amount })), [row({ text: tr(L, "btn.confirm"), callback_data: `appr:${id}:okm` }, { text: tr(L, "btn.cancel"), callback_data: `appr:${id}:mno` })]);
    }
    // okm: PIN свежий и сумма подтверждена
    await clearKeyboard(chatId, q.message?.message_id);
    return void await finishDecision(chatId, user, session, a, "ok", { q, cardMessageId: null });
  }
  if (action === "okm") return void await answer(q.id);
  if (cabinet && action === "ok") {
    await answer(q.id);
    return void await say(chatId, `Поставить на паузу: ${esc(title)}?\nПеред отправкой объект перечитаем; если он изменился — ничего не сделаем.`,
      [row({ text: "Да, пауза", callback_data: `appr:${id}:okc` }, { text: "Отмена", callback_data: `appr:${id}:no2` })]);
  }
  await finishDecision(chatId, user, session, a, action === "no" ? "no" : action === "okc" ? "okc" : "ok", { q });
}

/**
 * Сообщение с PIN (S13): если бот ждёт PIN после «Да» на деньгах, цифры из личного чата проверяются, сообщение УДАЛЯЕТСЯ,
 * при верном PIN решение выполняется. Возвращает true, если сообщение было попыткой PIN (дальше его не разбираем).
 */
export async function handlePinText(chatId: string, user: User, m: TgMessage): Promise<boolean> {
  const prompt = await getPinPrompt(chatId);
  if (!prompt) return false;
  const L = localeOf(user);
  if (m.voice || m.audio) { await say(chatId, esc(tr(L, "pin.voice"))); return true; }
  const text = (m.text ?? "").trim();
  if (!PIN_RE.test(text)) return false;
  // Сначала убираем PIN из чата, потом проверяем: даже если проверка упадёт, цифры в переписке не остаются.
  const deleted = await deleteMessage(chatId, m.message_id);
  if (!deleted) await say(chatId, esc(tr(L, "pin.undeleted")));
  const r = await verifyUserPin(user.id, text);
  if (!r.ok) {
    if (r.code === "wrong") await say(chatId, esc(tr(L, "pin.wrong", { n: r.left })));
    else if (r.code === "locked") {
      await clearPinPrompt(chatId);
      if (r.justLocked) { await notifyPinLocked(user, r.until, r.minutes); await say(chatId, esc(tr(L, "pin.locked.now", { dur: pinLockDuration(L, r.minutes) }))); }
      else await say(chatId, esc(tr(L, "pin.locked", { time: formatInTimeZone(r.until, TZ, r.minutes >= 24 * 60 ? "dd.MM HH:mm" : "HH:mm") })));
    } else if (r.code === "reset") {
      await clearPinPrompt(chatId);
      await notifyPinReset(user);
      await say(chatId, esc(tr(L, "pin.reset")));
    } else { await clearPinPrompt(chatId); await say(chatId, esc(tr(L, "pin.none"))); }
    return true;
  }
  // Одно ожидание — одно решение (две параллельные попытки не выполнят его дважды).
  const taken = await takePrompt(chatId);
  if (!taken) return true;
  await say(chatId, esc(tr(L, "pin.ok")));
  const port = approvalsPort();
  const session = await sessionFromUser(user);
  const a = port ? await port.get(taken.approvalId, session) : null;
  const limit = await moneyLimitCents();
  if (!a || a.status !== "pending" || chatRoute(a, limit).mode !== "money" || !(await canDecide(session, a))) {
    await say(chatId, esc(tr(L, "pin.stale")), a ? [panelButton(L, pathOf(a))] : undefined);
    return true;
  }
  // Ввод PIN после нажатия «Да» и есть подтверждение суммы: второго экрана не нужно.
  await finishDecision(chatId, user, session, a, "ok", { cardMessageId: taken.cardMessageId });
  return true;
}

async function takePrompt(chatId: string) {
  const p = await getPinPrompt(chatId);
  if (!p) return null;
  const r = await db().execute(sql`delete from settings where key = ${`tg.pin:${chatId}`} and coalesce(business, '') = '' returning 1`);
  return (r as unknown as unknown[]).length ? p : null;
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
  // Ответ — на языке человека (`users.locale` в сессии), а не всегда по-русски.
  const L = localeOf(session);
  const port = approvalsPort();
  if (!port?.forPost) return void await answer(q.id, tr(L, "post.noPort"));
  const id = await port.forPost(postId);
  const a = id ? await port.get(id) : null;
  if (!a) {
    await clearKeyboard(chatId, q.message?.message_id);
    return void await answer(q.id, tr(L, "post.gone"));
  }
  if (a.status !== "pending") { await clearKeyboard(chatId, q.message?.message_id); return void await answer(q.id, tr(L, "post.decided")); }
  if (!(await canDecide(session, a))) return void await answer(q.id, tr(L, "post.notYours"));
  // Старые кнопки поста не обходят правила денег: пост с суммой или другим видом решается только по общим правилам карточки.
  if (chatRoute(a, await moneyLimitCents()).mode !== "plain") {
    await answer(q.id, tr(L, "card.openonly"));
    return void await say(chatId, `${esc(tr(L, "card.openonly"))}\n${esc(tgTitle(a))}${linkLine(pathOf(a))}`, [row(urlButton(tr(L, "btn.open"), pathOf(a)))]);
  }
  try {
    const msg = await port.decide(session, a.id, action === "rej" ? "reject" : "approve", { via: "telegram", editedPayload: action === "pub" ? { when: "now" } : undefined });
    await clearKeyboard(chatId, q.message?.message_id);
    await answer(q.id, msg.slice(0, 180));
    await say(chatId, `${tr(L, action === "rej" ? "post.rejected" : action === "pub" ? "post.publishNow" : "post.publishSlot")} · ${esc(tgTitle(a))}`);
  } catch (e) {
    await answer(q.id, (e as Error).message.slice(0, 180));
  }
}
