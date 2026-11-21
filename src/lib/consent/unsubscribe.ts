/**
 * S14: клиент попросил не писать. Флаг на контакте (`contacts.unsubscribed_at`) останавливает АВТОСООБЩЕНИЯ (правила, напоминания,
 * ночной автоответ, рассылки: `checkSend` и `sendMessage`); ручные сообщения сотрудника не блокируются, в диалоге виден значок
 * и предупреждение. Владельцу и менеджерам бизнеса — строка в ленте «Клиент попросил не писать». Все маркетинговые согласия снимаются.
 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { mutate, userActor, withTx, type Actor, type Tx } from "../mutate";
import { deliverMany, notify } from "../notify";
import { logActivity } from "../crm/activity";
import { localeOf } from "../tgpult/strings";
import { unsubBlockReason, unsubTexts } from "../tgpult/unsub-text";
import { classifyUnsubscribe, detectUnsubscribe, type UnsubVerdict } from "./unsubscribe-intent";
import { revokeAllMarketing } from "./service";
import { askUnsubAi, unsubAiForbidden, UNSUB_AI_MIN_CONFIDENCE } from "./unsubscribe-ai";
import { UNSUB_KIND } from "./kinds";
import { t } from "@/i18n";


export { detectUnsubscribe, classifyUnsubscribe } from "./unsubscribe-intent";

export async function isUnsubscribed(contactId: string): Promise<boolean> {
  const [c] = await db().select({ at: schema.contacts.unsubscribedAt }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  return !!c?.at;
}

/** Кто видит строку в ленте: владельцы и менеджеры этого бизнеса. */
async function feedRecipients(business: Business) {
  const U = schema.users;
  return db().select({ id: U.id, locale: U.locale }).from(U)
    .where(and(eq(U.active, true), or(eq(U.role, "owner"), and(eq(U.role, "manager"), sql`${business} = any(${U.businesses})`))));
}

export type UnsubOutcome = "unsubscribed" | "maybe" | "queued" | "asked" | "none";

/** Остановить автосообщения: флаг на контакте, все маркетинговые согласия сняты, запись в журнале. false — уже было остановлено. */
async function stopAutoMessages(tx: Tx, contactId: string, via: string, evidence: Record<string, unknown>, actor: Actor): Promise<boolean> {
  const [cur] = await tx.select({ at: schema.contacts.unsubscribedAt }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
  if (!cur || cur.at) return false;
  await tx.update(schema.contacts).set({ unsubscribedAt: new Date(), unsubscribedVia: via }).where(eq(schema.contacts.id, contactId));
  await revokeAllMarketing(tx, contactId, { source: actor.kind === "user" ? "staff" : "chat", evidence, actor });
  await mutate(tx, { entityType: "contact", entityId: contactId, actor, changes: { unsubscribed: [null, via] } });
  return true;
}

/** Строка в ленте владельцу и менеджерам: «Клиент попросил не писать» (yes) или «Возможно…» (maybe, только Polar и др. без ИИ). */
async function feed(tx: Tx, business: Business, contactId: string, name: string, yes: boolean, messageId: string): Promise<string[]> {
  const out: string[] = [];
  for (const r of await feedRecipients(business)) {
    const txt = unsubTexts(localeOf({ locale: r.locale }), yes, name);
    out.push(...await notify(tx, {
      to: r.id, kind: "client_unsubscribed", entity: { type: "contact", id: contactId }, actorId: "system",
      title: txt.title, body: txt.body,
      actions: [{ key: "open", label: txt.open }], dedupeKey: `${yes ? "unsub" : "unsub_maybe"}:${messageId}`,
    }));
  }
  return out;
}

/**
 * Решение владельцу или менеджеру HomeStory: «Похоже, клиент просит не писать — остановить автосообщения?» [Да] [Нет].
 * Один раз на сообщение (`dedupeKey`) и одно живое решение на клиента (повтор обновляет то же решение). Текст клиента в карточку не кладём.
 */
async function askHuman(tx: Tx, p: { business: Business; contactId: string; messageId: string; channel: string; name: string; aiRunId: string | null; rule?: string }) {
  const { requestApproval } = await import("../approvals");
  return requestApproval(tx, {
    kind: UNSUB_KIND, entity: { type: "contact", id: p.contactId }, business: p.business, requestedBy: null, risk: "low", reversible: true,
    title: t("decisions.unsub.askTitle"), summary: t("decisions.unsub.askSummary", { name: p.name }),
    payload: { contactId: p.contactId, messageId: p.messageId, channel: p.channel, rule: p.rule ?? null }, entityVersion: null,
    aiRunId: p.aiRunId, dedupeKey: `unsub_ask:${p.messageId}`,
  });
}

/**
 * Разобрать входящее сообщение (после того как оно сохранено). `messageId` — для ключа «один раз на сообщение».
 *   • Правила первые и решающие: ясное «да» — остановка без модели; ясное «нет» — ничего (`classifyUnsubscribe`).
 *   • Серое (правила не уверены) у HomeStory: задание в очередь (`handleUnsubGray`), модель через общий контур ИИ. Отписка, только если уверенность ≥ 0,8; уверенное «нет» — ничего;
 *     иначе (не уверена, ИИ выключен, бюджет, сбой) — решение человеку «Остановить автосообщения?».
 *   • Polar (и клиент Polar в диалоге HomeStory): модель не вызывается никогда, при любом флаге; серое «возможно» — строка в ленте, как раньше.
 */
export async function applyUnsubscribeIntent(p: { contactId: string; business: Business; channel: string; text: string; messageId: string }): Promise<UnsubOutcome> {
  const c = classifyUnsubscribe(p.text);
  if (c.kind === "no") return "none";
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, p.contactId));
  if (!contact) return "none";
  if (contact.unsubscribedAt) return "none"; // уже остановлено: второй раз не шумим
  const name = contact.name?.trim() || "—";

  if (c.kind === "yes") {
    let stopped = false;
    const ids = await withTx(async (tx) => {
      stopped = await stopAutoMessages(tx, p.contactId, `rule:${c.lang ?? "ru"}`, { channel: p.channel, messageId: p.messageId, rule: c.rule }, { kind: "integration" });
      return stopped ? feed(tx, p.business, p.contactId, name, true, p.messageId) : [];
    });
    if (stopped) await logActivity(p.contactId, "consent", t("decisions.unsub.activityRule"), { business: p.business, actor: "system" }).catch(() => undefined);
    await deliverMany(ids);
    return stopped ? "unsubscribed" : "none";
  }

  // Серое. Без модели: Polar, клиент Polar, любой бизнес кроме HomeStory. Флаг `ai.polar_triage_text` здесь не действует.
  if (await unsubAiForbidden(p.business, p.contactId)) {
    const v: UnsubVerdict = detectUnsubscribe(p.text);
    if (v.verdict !== "maybe") return "none";
    const ids = await withTx((tx) => feed(tx, p.business, p.contactId, name, false, p.messageId));
    await deliverMany(ids);
    return "maybe";
  }

  // Модель не держит приём сообщения (вебхуки ждут быстрый ответ): серое уходит в очередь воркера, один раз на сообщение.
  const job: UnsubGrayJob = { contactId: p.contactId, business: p.business, channel: p.channel, messageId: p.messageId };
  await enqueueGray(job);
  return "queued";
}

export type UnsubGrayJob = { contactId: string; business: Business; channel: string; messageId: string };

/** В очередь; очереди нет (разработка, база без pg-boss) — в фоне без await, приём не ждёт. */
async function enqueueGray(job: UnsubGrayJob): Promise<void> {
  try {
    const { enqueue, Q } = await import("../queue");
    await enqueue(Q.unsubGray, job, { singletonKey: `unsub:${job.messageId}` });
  } catch (e) {
    console.warn("[unsubscribe] queue unavailable, running in background:", (e as Error).message);
    void handleUnsubGray(job).catch((err) => console.error("[unsubscribe] gray", err));
  }
}

/**
 * Обработчик задания `unsub-gray` (воркер): модель → отписка (≥ 0,8) / уверенное «нет» — ничего / иначе решение человеку.
 * Идемпотентен: решение по этому сообщению уже есть — ни модели, ни второго решения; запуск модели с тем же ключом не повторяется.
 */
export async function handleUnsubGray(job: UnsubGrayJob): Promise<UnsubOutcome> {
  const [msg] = await db().select({ text: schema.messages.text }).from(schema.messages).where(eq(schema.messages.id, job.messageId));
  const text = msg?.text?.trim();
  if (!text || classifyUnsubscribe(text).kind !== "gray") return "none";
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, job.contactId));
  if (!contact || contact.unsubscribedAt) return "none";
  // Polar ещё раз (клиент мог стать клиентом Polar, пока задание ждало): модель не зовём, решение не создаём — только правила.
  if (await unsubAiForbidden(job.business, job.contactId)) return "none";
  const [asked] = await db().select({ id: schema.approvals.id }).from(schema.approvals).where(eq(schema.approvals.dedupeKey, `unsub_ask:${job.messageId}`));
  if (asked) return "asked";
  const name = contact.name?.trim() || "—";
  const c = classifyUnsubscribe(text);
  const ai = await askUnsubAi({ business: job.business, contactId: job.contactId, messageId: job.messageId, text });
  if (ai && ai.unsubscribe && ai.confidence >= UNSUB_AI_MIN_CONFIDENCE) {
    let stopped = false;
    const ids = await withTx(async (tx) => {
      stopped = await stopAutoMessages(tx, job.contactId, `ai:${c.lang ?? "ru"}`, { channel: job.channel, messageId: job.messageId, aiRunId: ai.runId, confidence: ai.confidence }, { kind: "integration" });
      return stopped ? feed(tx, job.business, job.contactId, name, true, job.messageId) : [];
    });
    if (stopped) await logActivity(job.contactId, "consent", t("decisions.unsub.activityAi"), { business: job.business, actor: "system" }).catch(() => undefined);
    await deliverMany(ids);
    return stopped ? "unsubscribed" : "none";
  }
  if (ai && !ai.unsubscribe && ai.confidence >= UNSUB_AI_MIN_CONFIDENCE) return "none";
  const ap = await withTx((tx) => askHuman(tx, { business: job.business, contactId: job.contactId, messageId: job.messageId, channel: job.channel, name, aiRunId: ai?.runId ?? null, rule: c.rule }));
  await deliverMany(ap.notificationIds);
  return "asked";
}

/** «Да» в решении «Остановить автосообщения?»: та же остановка, что у правил, от имени решившего. Повтор и уже остановленный клиент — ничего. */
export async function stopByDecision(contactId: string, approvalId: string, actorUserId: string | null, business: Business | null = null): Promise<boolean> {
  const actor = userActor(actorUserId);
  const stopped = await withTx((tx) => stopAutoMessages(tx, contactId, "decision", { approvalId }, actor));
  if (stopped) await logActivity(contactId, "consent", t("decisions.unsub.activityDecision"), { business, actor: actorUserId ?? "system" }).catch(() => undefined);
  return stopped;
}

/** Сотрудник снял (или поставил) отметку вручную: клиент передумал или написал по ошибке. */
export async function setUnsubscribed(contactId: string, on: boolean, actorUserId: string): Promise<void> {
  await withTx(async (tx) => {
    const [cur] = await tx.select({ at: schema.contacts.unsubscribedAt }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
    if (!cur) return;
    if (!!cur.at === on) return;
    await tx.update(schema.contacts).set(on ? { unsubscribedAt: new Date(), unsubscribedVia: "staff" } : { unsubscribedAt: null, unsubscribedVia: null }).where(eq(schema.contacts.id, contactId));
    await mutate(tx, { entityType: "contact", entityId: contactId, actor: userActor(actorUserId), changes: { unsubscribed: [cur.at ? "on" : null, on ? "on" : null] } });
  });
}

export { unsubBlockReason };

/** Для списков: какие из контактов попросили не писать. */
export async function unsubscribedAmong(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(and(inArray(schema.contacts.id, ids), sql`${schema.contacts.unsubscribedAt} is not null`));
  return new Set(rows.map((r) => r.id));
}
