/**
 * «Входящие» и распределение заявок (0055, переезд из Bitrix 16.12):
 *  - `services` — услуги внутри бизнеса («Заказ», «Химчистка», «Запись», «Абонемент», «Аренда купели», «Не заявка»), данные, а не код;
 *  - `inbox_leads` — заявка, созданная из первой переписки, и предложение ИИ (сервис, изделия, ответственный), пока человек не нажал «Принять»;
 *  - `inbox_routing` — рабочие часы, минуты первого ответа, ночной автоответ и переключатели распределения по бизнесу;
 *  - `unrouted_messages` — сообщения на номер / аккаунт, который не привязан ни к одному бизнесу (очередь «Не распределено»).
 */
import { pgTable, uuid, text, integer, jsonb, boolean, real, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

/** `lead` — услуга с воронкой; `not_lead` — исход «Не заявка» (поставщик, спам), воронки нет. */
export type ServiceKind = "lead" | "not_lead";

export const services = pgTable("services", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  key: text("key").notNull(),
  nameRu: text("name_ru").notNull(),
  nameLv: text("name_lv").notNull().default(""),
  /** Ключ воронки (`PIPELINES` / `pipelines.key`); null у «Не заявка». */
  pipelineKey: text("pipeline_key"),
  kind: text("kind").$type<ServiceKind>().notNull().default("lead"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("services_key_idx").on(t.business, t.key)]);
export type ServiceRow = typeof services.$inferSelect;

/** pending — ждёт «Принять»; accepted — человек принял или поменял; not_lead — закрыта как «Не заявка». */
export type InboxLeadStatus = "pending" | "accepted" | "not_lead";

export const inboxLeads = pgTable("inbox_leads", {
  dealId: uuid("deal_id").primaryKey(),
  business: businessEnum("business").notNull(),
  conversationId: uuid("conversation_id"),
  contactId: uuid("contact_id").notNull(),
  status: text("status").$type<InboxLeadStatus>().notNull().default("pending"),
  /** Предложение (ИИ или правила): ключ услуги, изделия, ответственный и почему он. */
  serviceKey: text("service_key"),
  productKinds: jsonb("product_kinds").$type<string[]>().notNull().default([]),
  suggestedOwnerId: uuid("suggested_owner_id"),
  ownerReason: text("owner_reason").notNull().default(""),
  confidence: real("confidence"),
  /** Почему, по мнению ИИ, это не заявка (поставщик, спам); null — похоже на заявку. */
  notLeadReason: text("not_lead_reason"),
  /** Polar: клиент упоминает здоровье — администратор проверяет противопоказания (сам текст никуда не уходит). */
  healthFlag: boolean("health_flag").notNull().default(false),
  /** ai | rules — кто предложил. */
  suggestedBy: text("suggested_by"),
  suggestedAt: ts("suggested_at"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("inbox_leads_conv_idx").on(t.conversationId), index("inbox_leads_status_idx").on(t.business, t.status)]);
export type InboxLead = typeof inboxLeads.$inferSelect;

/** Часы по дням недели: ключи «1» (пн) … «7» (вс), значение null — выходной. Время — Рига, «ЧЧ:ММ». */
export type WeekHours = Partial<Record<"1" | "2" | "3" | "4" | "5" | "6" | "7", { from: string; to: string } | null>>;

export const inboxRouting = pgTable("inbox_routing", {
  business: businessEnum("business").primaryKey(),
  hours: jsonb("hours").$type<WeekHours>().notNull().default({}),
  /** Напомнить, если клиенту не ответили за столько рабочих минут. */
  reminderMin: integer("reminder_min").notNull().default(15),
  /** Ещё через столько рабочих минут — владельцу. */
  escalationMin: integer("escalation_min").notNull().default(30),
  autoReplyOn: boolean("auto_reply_on").notNull().default(false),
  autoReply: jsonb("auto_reply").$type<{ ru: string; lv: string }>().notNull().default({ ru: "", lv: "" }),
  /** Первая переписка нового человека сразу становится заявкой. */
  autoLead: boolean("auto_lead").notNull().default(true),
  /** Не назначать тех, кто не на смене (отпуск, выходной). */
  skipOffShift: boolean("skip_off_shift").notNull().default(true),
  /** Принимать предложение ИИ без человека (позже; сейчас выключено). */
  autoAccept: boolean("auto_accept").notNull().default(false),
  /** 0060: ИИ-ответ на первое сообщение — «Выключено» / «Черновик на одобрение» (по умолчанию) / «Отправлять сам». */
  aiReplyMode: text("ai_reply_mode").$type<"off" | "approval" | "auto">().notNull().default("approval"),
  /** 0060: владелец включил «Отправлять сам» раньше готовности (подтвердил сам). */
  aiReplyForcedAt: ts("ai_reply_forced_at"),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
export type InboxRouting = typeof inboxRouting.$inferSelect;

export const unroutedMessages = pgTable("unrouted_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** whatsapp | instagram | messenger | … (текст, а не enum: каналы добавляет агент «media»). */
  channel: text("channel").notNull(),
  /** Номер WhatsApp (phone_number_id), id Instagram/страницы — то, что не совпало ни с одним бизнесом. */
  accountId: text("account_id").notNull().default(""),
  threadId: text("thread_id").notNull(),
  contact: jsonb("contact").$type<Record<string, string | undefined>>().notNull().default({}),
  text: text("text").notNull().default(""),
  attachments: jsonb("attachments").$type<{ url: string; mime: string; name?: string }[]>().notNull().default([]),
  externalMessageId: text("external_message_id"),
  receivedAt: ts("received_at").notNull().defaultNow(),
  /** Куда владелец распределил (после этого сообщение лежит в «Входящих» бизнеса). */
  business: businessEnum("business"),
  conversationId: uuid("conversation_id"),
  routedBy: uuid("routed_by"),
  routedAt: ts("routed_at"),
  /** Владелец убрал без распределения (спам). */
  dismissedAt: ts("dismissed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("unrouted_ext_idx").on(t.externalMessageId), index("unrouted_open_idx").on(t.routedAt, t.receivedAt)]);
export type UnroutedMessage = typeof unroutedMessages.$inferSelect;
