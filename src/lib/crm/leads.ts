/**
 * Заявка из переписки (16.12, переезд из Bitrix): каждая первая переписка нового человека сразу становится заявкой «Новая» в
 * воронке услуги; ИИ (или правила, если ИИ недоступен) предлагает услугу, изделия и ответственного; человек нажимает «Принять»,
 * меняет в один клик или закрывает «Не заявка» (поставщик, спам).
 *
 * Не создаётся: история (quiet), сообщения известных поставщиков и заблокированных (метки контакта `supplier`, `blocked`,
 * `spam`, `not_lead`, `staff`), человек с открытой сделкой в этом бизнесе, выключенная настройка «Сразу заявка».
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Conversation, InboxLead, ServiceRow } from "../db/schema";
import { withTx, type Actor } from "../mutate";
import { notify, deliverMany } from "../notify";
import { emitEvent } from "../engine/events";
import { textHasSpecialCategory } from "../ai/classes";
import { stageColumns, stageLabelAsync } from "./pipelines";
import { logActivity } from "./activity";
import { NotFound, UserError } from "./errors";
import { routingSettings } from "./routing";
import { defaultService, firstStageOf, listServices, serviceByKey, SERVICES_WITH_KINDS, withKinds, isProductKind, PRODUCT_KINDS, type ProductKind } from "./services";
import { isOnShift, shiftEndsAt } from "../team/shift";

type Channel = Conversation["channel"];
export const BLOCK_TAGS = ["supplier", "blocked", "spam", "not_lead", "staff"] as const;
export const HEALTH_FLAG_TEXT = "упоминает здоровье — проверить противопоказания";

// ------------------------------------------------------------------ auto-lead

/**
 * Первая входящая переписка человека без открытой сделки в бизнесе → сделка «Новая» в воронке услуги по умолчанию и строка
 * `inbox_leads` (ждёт «Принять»). Защита от гонки двух сообщений: блокировка по (контакт, бизнес) внутри транзакции.
 */
export async function autoLead(p: { business: Business; contact: Contact; conversationId: string; channel: Channel; at: Date }): Promise<{ dealId: string } | null> {
  const cfg = await routingSettings(p.business);
  if (!cfg.autoLead) return null;
  if (p.contact.tags.some((t) => (BLOCK_TAGS as readonly string[]).includes(t))) return null;
  const svc = await defaultService(p.business);
  const stage = svc?.pipelineKey ? firstStageOf(p.business, svc.pipelineKey) : null;
  if (!svc || !stage) return null;
  const D = schema.deals;
  const deal = await withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`lead:${p.contact.id}:${p.business}`}))`);
    const [open] = await tx.select({ id: D.id }).from(D).where(and(eq(D.contactId, p.contact.id), eq(D.business, p.business), eq(D.status, "open"))).limit(1);
    if (open) return null;
    const [d] = await tx.insert(D).values({
      business: p.business, contactId: p.contact.id, title: `${p.contact.name || "Клиент"}: ${svc.nameRu}`, stage, source: p.channel,
      ...(await stageColumns(p.business, stage, tx)), createdAt: p.at, stageChangedAt: p.at,
    }).returning();
    await tx.insert(schema.dealStageHistory).values({ dealId: d.id, fromStage: null, toStage: d.stage, at: d.createdAt, actor: "system" });
    await tx.insert(schema.inboxLeads).values({ dealId: d.id, business: p.business, conversationId: p.conversationId, contactId: p.contact.id, status: "pending", serviceKey: svc.key });
    return d;
  });
  if (!deal) return null;
  await logActivity(p.contact.id, "deal", `Новая заявка из переписки: «${deal.title}» — ${await stageLabelAsync(deal.stage, deal.business)}`, { business: p.business, ref: `deal:${deal.id}`, actor: "system" });
  return { dealId: deal.id };
}

// ------------------------------------------------------------------ suggestion

export type Suggestion = {
  serviceKey: string | null; productKinds: ProductKind[]; notLeadReason: string | null; confidence: number | null; healthFlag: boolean;
  suggestedOwnerId: string | null; ownerReason: string; by: "ai" | "rules";
};

const KIND_RULES: [ProductKind, RegExp][] = [
  ["roman", /римск|romiet|roman/iu],
  ["curtains", /штор|тюл|портьер|занавес|aizkar|gardīn|portjer|curtain|tulle/iu],
  ["blinds", /жалюз|рулон|плисс|žalūz|rullo|rulo|plis|blind/iu],
  ["cornices", /карниз|karniz|cornice|curtain rod/iu],
  ["montage", /монтаж|установ|повес|montāž|uzstād|install/iu],
];
const NOT_LEAD = /прайс|price ?list|cenrād|счёт-фактур|invoice|rēķin|предлагаем (вам )?(сотрудничество|услуги)|piedāvājam sadarb|рекламн\p{L}* предложени|seo|unsubscribe|newsletter|поставщик|piegādātāj|supplier/iu;

/** Предложение без ИИ: ключевые слова. Нужна, когда ИИ выключен, недоступен или текст нельзя отдавать модели. */
export function ruleSuggest(business: Business, text: string): Pick<Suggestion, "serviceKey" | "productKinds" | "notLeadReason" | "confidence"> {
  const notLead = NOT_LEAD.test(text) ? "похоже на поставщика или рекламу" : null;
  if (business === "homestory") {
    const cleaning = /химчист|чистк|постира|ķīmisk|tīrīš|mazgā|dry.?clean/iu.test(text);
    const kinds = cleaning ? [] : KIND_RULES.filter(([, re]) => re.test(text)).map(([k]) => k);
    return { serviceKey: cleaning ? "cleaning" : "order", productKinds: kinds, notLeadReason: notLead, confidence: null };
  }
  const tub = /(купел|kubl)\p{L}*[\s\S]{0,40}(аренд|прокат|домой|на дач|на выходн|noma|nomā|īrē)|(аренд|прокат|noma|nomā|īrē)\p{L}*[\s\S]{0,40}(купел|kubl)/iu.test(text);
  const pass = /абонемент|abonement|пакет визит|подарочн\p{L}* сертификат|dāvanu kart|sertifikāt/iu.test(text);
  return { serviceKey: tub ? "tub_rent" : pass ? "pass" : "booking", productKinds: [], notLeadReason: notLead, confidence: null };
}

/** Кто возьмёт заявку: тот, кто уже вёл клиента; иначе на смене с меньшим числом открытых заявок. */
export async function pickOwner(business: Business, contactId: string, at: Date = new Date()): Promise<{ id: string | null; reason: string }> {
  const cfg = await routingSettings(business);
  const U = schema.users;
  const users = (await db().select({ id: U.id, role: U.role, job: U.job, businesses: U.businesses, active: U.active }).from(U).where(eq(U.active, true)))
    .filter((u) => u.role === "owner" || u.businesses.includes(business));
  const workers = users.filter((u) => u.role !== "owner" && u.role !== "viewer" && (u.job === "manager" || u.job === "admin" || u.role === "manager"));
  const pool = workers.length ? workers : users.filter((u) => u.role === "owner");
  if (!pool.length) return { id: null, reason: "" };
  const onShift = new Map<string, boolean>();
  for (const u of pool) onShift.set(u.id, await isOnShift(u.id, at, business));
  const eligible = cfg.skipOffShift ? pool.filter((u) => onShift.get(u.id)) : pool;
  const ids = pool.map((u) => u.id);
  const D = schema.deals;
  const open = await db().select({ ownerId: D.ownerId, n: sql<number>`count(*)::int` }).from(D)
    .where(and(eq(D.business, business), eq(D.status, "open"), inArray(D.ownerId, ids))).groupBy(D.ownerId);
  const load = (id: string) => open.find((r) => r.ownerId === id)?.n ?? 0;
  // кто вёл этого клиента: ответственный последней сделки или диалога бизнеса
  const [prevDeal] = await db().select({ ownerId: D.ownerId }).from(D).where(and(eq(D.contactId, contactId), eq(D.business, business), sql`${D.ownerId} is not null`)).orderBy(desc(D.createdAt)).limit(1);
  const [prevConv] = await db().select({ a: schema.conversations.assigneeId }).from(schema.conversations)
    .where(and(eq(schema.conversations.contactId, contactId), eq(schema.conversations.business, business), sql`${schema.conversations.assigneeId} is not null`)).limit(1);
  const prev = [prevDeal?.ownerId, prevConv?.a].find((x) => x && eligible.some((u) => u.id === x)) ?? null;
  const list = eligible.length ? eligible : pool;
  const chosen = prev ?? [...list].sort((a, b) => load(a.id) - load(b.id))[0]?.id ?? null;
  if (!chosen) return { id: null, reason: "" };
  const parts: string[] = [];
  const end = onShift.get(chosen) ? await shiftEndsAt(chosen, at, business) : null;
  parts.push(end ? `на смене до ${end}` : onShift.get(chosen) ? "на смене" : "сейчас никого нет на смене");
  if (prev === chosen) parts.push("уже вёл этого клиента");
  parts.push(`открытых заявок: ${load(chosen)}`);
  return { id: chosen, reason: parts.join(" · ") };
}

/** Тексты клиента в диалоге (последние 10) — для правил и признака здоровья; никуда не отправляются. */
async function clientTexts(conversationId: string): Promise<string> {
  const rows = await db().select({ text: schema.messages.text }).from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.direction, "in"))).orderBy(desc(schema.messages.createdAt)).limit(10);
  return rows.map((r) => r.text).join("\n");
}

export async function leadOfConversation(conversationId: string): Promise<InboxLead | null> {
  const [r] = await db().select().from(schema.inboxLeads).where(eq(schema.inboxLeads.conversationId, conversationId)).orderBy(desc(schema.inboxLeads.createdAt)).limit(1);
  return r ?? null;
}

export type AiLeadFields = { service?: string; product_kinds?: string[]; not_lead_reason?: string; confidence?: number } | null;

/**
 * Записать предложение по заявке диалога (только пока она ждёт «Принять»). `ai` — поля разбора входящего; без них — правила.
 * Polar: признак здоровья ставит код по словам (сам текст в модель не уходит; ИИ никогда не отвечает на медицинские вопросы).
 */
export async function suggestLead(conversationId: string, ai: AiLeadFields = null, at: Date = new Date()): Promise<Suggestion | null> {
  const lead = await leadOfConversation(conversationId);
  if (!lead || lead.status !== "pending") return null;
  const text = await clientTexts(conversationId);
  const rules = ruleSuggest(lead.business, text);
  const services = await listServices([lead.business]);
  const aiService = ai?.service && services.some((s) => s.key === ai.service) ? ai.service : null;
  const by: Suggestion["by"] = ai ? "ai" : "rules";
  const serviceKey = aiService ?? rules.serviceKey;
  const kinds = SERVICES_WITH_KINDS.has(`${lead.business}:${serviceKey}`)
    ? [...new Set((ai?.product_kinds?.length ? ai.product_kinds : rules.productKinds).filter(isProductKind))] : [];
  const notLeadReason = ai ? (ai.not_lead_reason?.trim() || null) : rules.notLeadReason;
  const healthFlag = lead.business === "polar" && textHasSpecialCategory(text);
  const owner = await pickOwner(lead.business, lead.contactId, at);
  const s: Suggestion = {
    serviceKey, productKinds: kinds, notLeadReason, confidence: ai && typeof ai.confidence === "number" ? Math.max(0, Math.min(1, ai.confidence)) : null,
    healthFlag, suggestedOwnerId: owner.id, ownerReason: owner.reason, by,
  };
  await db().update(schema.inboxLeads).set({
    serviceKey: s.serviceKey, productKinds: s.productKinds, notLeadReason: s.notLeadReason, confidence: s.confidence, healthFlag: s.healthFlag,
    suggestedOwnerId: s.suggestedOwnerId, ownerReason: s.ownerReason, suggestedBy: by, suggestedAt: new Date(),
  }).where(and(eq(schema.inboxLeads.dealId, lead.dealId), eq(schema.inboxLeads.status, "pending")));
  return s;
}

// ------------------------------------------------------------------ decisions

export type LeadDecision =
  | { action: "accept" }
  | { action: "change"; serviceKey?: string; productKinds?: string[]; ownerId?: string | null }
  | { action: "not_lead"; reason?: string };

export type Who = { userId: string; name: string };

async function leadRow(dealId: string): Promise<InboxLead> {
  const [r] = await db().select().from(schema.inboxLeads).where(eq(schema.inboxLeads.dealId, dealId));
  if (!r) throw new NotFound("Заявка не найдена");
  return r;
}

/** Заявка по id сделки или по id диалога (последняя заявка диалога). */
export async function resolveLead(ref: { dealId?: string; conversationId?: string }): Promise<InboxLead> {
  if (ref.dealId) return leadRow(ref.dealId);
  const r = ref.conversationId ? await leadOfConversation(ref.conversationId) : null;
  if (!r) throw new NotFound("У этого диалога нет заявки");
  return r;
}

async function assertAssignable(business: Business, userId: string) {
  const [u] = await db().select({ active: schema.users.active, role: schema.users.role, businesses: schema.users.businesses }).from(schema.users).where(eq(schema.users.id, userId));
  if (!u || !u.active) throw new UserError("Этот сотрудник не найден или деактивирован: выберите другого.", 422);
  if (u.role !== "owner" && !u.businesses.includes(business)) throw new UserError("Этот сотрудник не работает в этом бизнесе: выберите другого.", 422);
}

/** «Принять» / «Изменить» / «Не заявка». Один вызов — одно действие человека; повтор на уже решённой заявке ничего не ломает. */
export async function decideLead(dealId: string, d: LeadDecision, who: Who): Promise<{ lead: InboxLead; deal: typeof schema.deals.$inferSelect }> {
  const lead = await leadRow(dealId);
  const [deal] = await db().select().from(schema.deals).where(eq(schema.deals.id, dealId));
  if (!deal) throw new NotFound("Сделка не найдена");
  const { moveDeal, updateDeal } = await import("./service");
  const now = new Date();
  if (d.action === "not_lead") {
    if (lead.status === "not_lead") return { lead, deal };
    const reason = d.reason?.trim() || lead.notLeadReason || "поставщик или спам";
    const moved = deal.status === "open" ? await moveDeal(dealId, { status: "lost", lostReason: `Не заявка: ${reason}` }, who.name) : deal;
    const [l] = await db().update(schema.inboxLeads).set({ status: "not_lead", notLeadReason: reason, decidedBy: who.userId, decidedAt: now }).where(eq(schema.inboxLeads.dealId, dealId)).returning();
    // Следующие письма этого человека заявку не создают (снять метку можно в карточке клиента).
    await db().update(schema.contacts).set({ tags: sql`case when ${schema.contacts.tags} ? 'not_lead' then ${schema.contacts.tags} else ${schema.contacts.tags} || '["not_lead"]'::jsonb end` }).where(eq(schema.contacts.id, lead.contactId));
    if (lead.conversationId) {
      await db().update(schema.conversations).set({ status: "closed", slaDueAt: null, unread: 0 }).where(eq(schema.conversations.id, lead.conversationId));
      const { completeByRefKey } = await import("./tasks");
      await completeByRefKey(`rule:new_lead:${lead.conversationId}`).catch(() => undefined);
    }
    await logActivity(lead.contactId, "deal", `«Не заявка»: ${reason}`, { business: lead.business, ref: `deal:${dealId}`, actor: who.name });
    return { lead: l, deal: moved };
  }
  const serviceKey = d.action === "change" && d.serviceKey ? d.serviceKey : lead.serviceKey;
  const svc: ServiceRow | null = serviceKey ? await serviceByKey(lead.business, serviceKey) : null;
  if (!svc || svc.kind !== "lead" || !svc.pipelineKey) throw new UserError("Выберите услугу заявки.", 422);
  const ownerId = d.action === "change" && d.ownerId !== undefined ? d.ownerId : lead.suggestedOwnerId;
  if (ownerId) await assertAssignable(lead.business, ownerId);
  const kinds = SERVICES_WITH_KINDS.has(`${lead.business}:${svc.key}`)
    ? [...new Set((d.action === "change" && d.productKinds ? d.productKinds : lead.productKinds).filter(isProductKind))] : [];
  let cur = deal;
  if (deal.status === "open" && deal.stage.split(":")[0] !== svc.pipelineKey) {
    const first = firstStageOf(lead.business, svc.pipelineKey);
    if (first) cur = await moveDeal(dealId, { stage: first }, who.name);
  }
  const title = deal.title.replace(/: [^:]*$/, `: ${svc.nameRu}`);
  await db().update(schema.deals).set({ title, custom: kinds.length || SERVICES_WITH_KINDS.has(`${lead.business}:${svc.key}`) ? withKinds(cur.custom, kinds) : cur.custom }).where(eq(schema.deals.id, dealId));
  if (ownerId !== undefined && ownerId !== cur.ownerId) cur = await updateDeal(dealId, { ownerId }, who.name);
  const [l] = await db().update(schema.inboxLeads).set({
    status: "accepted", serviceKey: svc.key, productKinds: kinds, suggestedOwnerId: ownerId ?? null, decidedBy: who.userId, decidedAt: now,
  }).where(eq(schema.inboxLeads.dealId, dealId)).returning();
  if (lead.conversationId && ownerId) await assignConversation(lead.conversationId, ownerId, who, { quietSelf: true });
  await logActivity(lead.contactId, "deal", `Заявка ${d.action === "accept" ? "принята" : "принята с изменениями"}: ${svc.nameRu}`, { business: lead.business, ref: `deal:${dealId}`, actor: who.name });
  const [fresh] = await db().select().from(schema.deals).where(eq(schema.deals.id, dealId));
  return { lead: l, deal: fresh };
}

// ------------------------------------------------------------------ assignment + notifications

const bizName = (b: Business) => (b === "polar" ? "Polar" : "HomeStory");

/**
 * «Передать другому»: диалог (и открытая заявка этого диалога) переходит к человеку; ему — уведомление `conversation_assigned`
 * (Polar — без имени и текста клиента). Себе уведомление не пишется.
 */
export async function assignConversation(conversationId: string, userId: string, who: Who, opts: { quietSelf?: boolean } = {}): Promise<void> {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) throw new NotFound("Диалог не найден");
  await assertAssignable(conv.business, userId);
  const changed = conv.assigneeId !== userId;
  const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  const lead = await leadOfConversation(conversationId);
  const ids = await withTx(async (tx) => {
    await tx.update(schema.conversations).set({ assigneeId: userId }).where(eq(schema.conversations.id, conversationId));
    if (lead) await tx.update(schema.deals).set({ ownerId: userId }).where(and(eq(schema.deals.id, lead.dealId), eq(schema.deals.status, "open")));
    if (!changed) return [];
    await emitEvent(tx, "conversation.assigned", { data: { assigneeId: userId, previousId: conv.assigneeId ?? null }, entity: { type: "conversation", id: conversationId }, business: conv.business, actor: { kind: "user", id: who.userId } as Actor });
    return notify(tx, {
      to: userId, kind: "conversation_assigned", entity: { type: "conversation", id: conversationId }, actorId: who.userId,
      title: conv.business === "polar" ? `Вам передали диалог · ${bizName(conv.business)}` : `Вам передали диалог: ${contact?.name || "клиент"}`,
      body: conv.business === "polar" ? "" : `Передал(а): ${who.name}`,
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `conv_assigned:${conversationId}:${userId}:${Date.now()}`,
    });
  });
  if (!opts.quietSelf || userId !== who.userId) await deliverMany(ids);
  if (changed) {
    const [u] = await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, userId));
    await logActivity(conv.contactId, "message", `Диалог передан: ${u?.name || "сотрудник"}`, { business: conv.business, ref: `conv:${conversationId}`, actor: who.name });
  }
}

/**
 * Новое сообщение клиента → строка уведомления `new_message` ответственному (нет ответственного — владельцам) и событие
 * `inbox.new_message`. Polar: только «Новое сообщение · Polar», без текста. Доставляет вызывающий (`ingestInbound` → `deliverMany`):
 * `new_message` / `lead` уходят только пушем на телефон (`PUSH_ONLY_KINDS` в notify/telegram — Telegram их не получает).
 */
export async function notifyNewMessage(p: { conversation: Pick<Conversation, "id" | "business" | "assigneeId">; contactName: string; preview: string; messageId: string; lead?: boolean }): Promise<string[]> {
  const { ownerIds } = await import("../engine/consumers");
  const { onShiftUsers } = await import("../team/shift");
  const polar = p.conversation.business === "polar";
  if (p.lead) {
    // Новая заявка: тем, кто сейчас на смене в бизнесе (никого — владельцам); kind `lead`, без текста клиента Polar.
    const on = await onShiftUsers(p.conversation.business);
    const to = on.length ? on : await ownerIds();
    return withTx(async (tx) => {
      await emitEvent(tx, "inbox.new_message", {
        data: { conversationId: p.conversation.id, messageId: p.messageId, assigneeId: p.conversation.assigneeId ?? null },
        entity: { type: "conversation", id: p.conversation.id }, business: p.conversation.business, dedupeKey: `inbox.new_message:${p.messageId}`,
      });
      return notify(tx, {
      to, kind: "lead", entity: { type: "conversation", id: p.conversation.id }, actorId: "system",
      title: polar ? "Новая заявка · Polar" : `Новая заявка · HomeStory: ${p.contactName || "клиент"}`,
      body: polar ? "" : p.preview.slice(0, 120), dedupeKey: `lead:${p.messageId}`,
      });
    });
  }
  const to = p.conversation.assigneeId ? [p.conversation.assigneeId] : await ownerIds();
  return withTx(async (tx) => {
    await emitEvent(tx, "inbox.new_message", {
      data: { conversationId: p.conversation.id, messageId: p.messageId, assigneeId: p.conversation.assigneeId ?? null },
      entity: { type: "conversation", id: p.conversation.id }, business: p.conversation.business, dedupeKey: `inbox.new_message:${p.messageId}`,
    });
    if (!to.length) return [];
    return notify(tx, {
      to, kind: "new_message", entity: { type: "conversation", id: p.conversation.id }, actorId: "system",
      title: polar ? "Новое сообщение · Polar" : `Новое сообщение · HomeStory: ${p.contactName || "клиент"}`,
      body: polar ? "" : p.preview.slice(0, 120), dedupeKey: `new_message:${p.messageId}`,
    });
  });
}

export { PRODUCT_KINDS };
