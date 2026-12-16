/** CRM and operations: contacts, conversations, deals, orders, quotes, catalog, bookings, passes, timeline. */
import {
  pgTable, uuid, text, integer, jsonb, boolean, numeric, date, index, uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { langEnum, businessEnum, channelEnum, convStatusEnum, msgDirEnum, dealStatusEnum, orderKindEnum, orderStageEnum } from "./core";
import type { Business } from "./core";

export const bookings = pgTable("bookings", {
  id: text("id").primaryKey(), // Altegio record id
  startsAt: ts("starts_at").notNull(),
  createdAtSource: ts("created_at_source"),
  serviceTitle: text("service_title").notNull().default(""),
  staffName: text("staff_name").notNull().default(""),
  /** SHA-256 of client phone/id — we never store raw personal data. */
  clientHash: text("client_hash"),
  isFirstVisit: boolean("is_first_visit").notNull().default(false),
  status: text("status").notNull().default("booked"), // booked | attended | no_show | cancelled
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  source: text("source"), // utm / channel if Altegio has it
  contactId: uuid("contact_id"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at").notNull().defaultNow(),
  // ---- manual bookings (origin = 'manual', id = `m_<uuid>`); Altegio sync never touches these fields
  endsAt: ts("ends_at"),
  guests: integer("guests").notNull().default(1),
  /** Key from settings.polar.resources. */
  resourceKey: text("resource_key"),
  /** Key from settings.polar.services. */
  serviceKey: text("service_key"),
  passId: uuid("pass_id"),
  /** altegio | manual */
  origin: text("origin").notNull().default("altegio"),
  createdBy: uuid("created_by"),
  // ---- 0029 (Altegio import): visit lines, visit id, the record comment. The comment is C3 for the AI (may hold health), never in `raw`.
  /** Lines of the visit: [{ id, title, cost, amount, discount }]. */
  altegioServices: jsonb("altegio_services").$type<{ id: number | null; title: string; cost: number; amount: number; discount: number }[]>().notNull().default([]),
  altegioVisitId: text("altegio_visit_id"),
  altegioComment: text("altegio_comment"),
}, (t) => [index("bookings_starts_idx").on(t.startsAt), index("bookings_res_idx").on(t.startsAt, t.resourceKey), index("bookings_contact_idx").on(t.contactId)]);

/** `suggestions` — chips «Понимание клиента» proposed by `profile_extractor` (5A), accepted or dismissed by a person; `dismissed` — `field:value` keys never proposed again. */
export type ProfileSuggestion = { id: string; field: "tone" | "best_time" | "decision_maker" | "occasion" | "interest"; value: string; quote: string; runId: string };
export type ContactProfile = {
  tone?: string; best_time?: string; decision_maker?: string; occasion?: string; team_note?: string; no_ai?: boolean;
  interest?: string; suggestions?: ProfileSuggestion[]; dismissed?: string[];
};

/** One person, possibly a client of both businesses. */
export const contacts = pgTable("contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().default(""),
  phone: text("phone"),
  email: text("email"),
  igUsername: text("ig_username"),
  igUserId: text("ig_user_id"),
  telegramId: text("telegram_id"),
  telegramUsername: text("telegram_username"),
  language: langEnum("language").notNull().default("lv"),
  businesses: jsonb("businesses").$type<Business[]>().notNull().default([]),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  source: channelEnum("source"),
  address: text("address"),
  note: text("note").notNull().default(""),
  /** GDPR: marketing consent per channel, with timestamp. */
  consent: jsonb("consent").$type<Partial<Record<"email" | "whatsapp" | "sms" | "telegram", string>>>().notNull().default({}),
  altegioClientId: text("altegio_client_id"),
  visits: integer("visits").notNull().default(0),
  lastVisitAt: ts("last_visit_at"),
  ltv: numeric("ltv", { precision: 12, scale: 2 }).notNull().default("0"),
  lastActivityAt: ts("last_activity_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** Профиль вручную (1D.4, SPEC §3.7): тон, лучшее время, кто решает, повод, заметка для команды; `no_ai` — волна 3. */
  profile: jsonb("profile").$type<ContactProfile>().notNull().default({}),
  birthday: date("birthday"),
  /** S14 (волна 3): клиент попросил не писать — автосообщения прекращаются; ручные сообщения сотрудника не блокируются. */
  unsubscribedAt: ts("unsubscribed_at"),
  /** Как распознали: `rule:ru` | `rule:lv` | `rule:en` | `staff` (снял/поставил сотрудник). */
  unsubscribedVia: text("unsubscribed_via"),
  /** 0028: все телефоны (E.164) и почты карточки; `phone`/`email` выше — основные. */
  phones: jsonb("phones").$type<{ value: string; type?: string }[]>().notNull().default([]),
  emails: jsonb("emails").$type<{ value: string; type?: string }[]>().notNull().default([]),
  /** 0028: свои поля из переноса (подписи и значения; чувствительные — без значения). */
  custom: jsonb("custom").$type<import("./migration").CustomValues>().notNull().default({}),
  /** 0028: ответственный сотрудник. */
  ownerId: uuid("owner_id"),
  /** 0028: подробный источник («Рекомендация дизайнера …»), когда канала мало. */
  sourceDetail: text("source_detail"),
  /** 0028: откуда пришла карточка при переносе (`bitrix`); null — создана в панели. */
  externalSystem: text("external_system"),
}, (t) => [
  index("contacts_phone_idx").on(t.phone), index("contacts_email_idx").on(t.email),
  index("contacts_ig_idx").on(t.igUserId), index("contacts_activity_idx").on(t.lastActivityAt),
]);

export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  channel: channelEnum("channel").notNull(),
  /** Thread id on the provider side (IG scoped id, WA phone, TG chat id, email thread). */
  externalId: text("external_id").notNull(),
  contactId: uuid("contact_id").notNull(),
  status: convStatusEnum("status").notNull().default("open"),
  assigneeId: uuid("assignee_id"),
  unread: integer("unread").notNull().default(0),
  lastMessageAt: ts("last_message_at").notNull().defaultNow(),
  lastPreview: text("last_preview").notNull().default(""),
  /** Customer-service window closes (IG/WA 24h rule). */
  windowEndsAt: ts("window_ends_at"),
  slaDueAt: ts("sla_due_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("conv_ext_idx").on(t.channel, t.externalId, t.business),
  index("conv_last_idx").on(t.lastMessageAt),
  index("conv_contact_idx").on(t.contactId),
]);

/**
 * A file of a message. `url` of a stored file is `/api/attachments/<attachmentId>` (private, after login and can()); old rows keep the
 * provider URL. 0056: `kind`, `bytes`, `durationSec`; `failed` — the file did not arrive (why), `pending` — still downloading.
 */
export type MessageAttachment = {
  url: string; mime: string; name?: string;
  attachmentId?: string; assetId?: string; kind?: "image" | "audio" | "voice" | "video" | "document" | "sticker";
  bytes?: number; durationSec?: number | null; failed?: string; pending?: boolean;
};

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id").notNull(),
  direction: msgDirEnum("direction").notNull(),
  text: text("text").notNull().default(""),
  attachments: jsonb("attachments").$type<MessageAttachment[]>().notNull().default([]),
  externalId: text("external_id"),
  authorId: uuid("author_id"),
  delivery: text("delivery").notNull().default("sent"), // queued | sent | delivered | read | failed
  error: text("error"),
  /** 0056: sent from the WhatsApp Business app on the phone (coexistence echo / history), shown «с телефона». */
  fromPhone: boolean("from_phone").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("msg_conv_idx").on(t.conversationId, t.createdAt), uniqueIndex("msg_ext_idx").on(t.externalId)]);

export const deals = pgTable("deals", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  contactId: uuid("contact_id").notNull(),
  title: text("title").notNull(),
  /** Stage key from PIPELINES[business]. */
  stage: text("stage").notNull(),
  status: dealStatusEnum("status").notNull().default("open"),
  value: numeric("value", { precision: 12, scale: 2 }).notNull().default("0"),
  source: channelEnum("source"),
  campaign: text("campaign"),
  ownerId: uuid("owner_id"),
  lostReason: text("lost_reason"),
  expectedAt: ts("expected_at"),
  stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  closedAt: ts("closed_at"),
  /** 0028: воронка-справочник (pipelines) и ключ этапа в ней; `stage` = `<ключ воронки>:<stage_key>` остаётся для совместимости. */
  pipelineId: uuid("pipeline_id"),
  stageKey: text("stage_key"),
  /** 0028: свои поля (подписи и значения; чувствительные — без значения, см. sensitive_values). */
  custom: jsonb("custom").$type<import("./migration").CustomValues>().notNull().default({}),
  companyId: uuid("company_id"),
  currency: text("currency").notNull().default("EUR"),
  sourceDetail: text("source_detail"),
  /** 0028: перенесена из `bitrix`; `external_id` — `deal:<ID>` или `lead:<ID>` источника. */
  externalSystem: text("external_system"),
  externalId: text("external_id"),
}, (t) => [index("deals_biz_idx").on(t.business, t.status), index("deals_pipeline_idx").on(t.pipelineId, t.stageKey),
  // 0030: после переноса Bitrix (≈10 тыс. сделок) подзапросы «сделки клиента» и доска по `stage like 'pk:%'` шли полным перебором.
  index("deals_contact_idx").on(t.contactId), index("deals_stage_idx").on(t.business, t.stage.op("text_pattern_ops"))]);

/** Позиция замера. `pleat` (складка) и `note` (примечание) — из таблицы замера карточки заказа (1D), в jsonb без миграции. */
export type OrderItem = { room: string; windows: number; widthCm?: number; heightCm?: number; fabric?: string; kind: string; price?: number; pleat?: string; note?: string };

/** HomeStory operational order: dry cleaning or custom sewing. */
export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  number: integer("number").notNull(),
  kind: orderKindEnum("kind").notNull(),
  stage: orderStageEnum("stage").notNull().default("new"),
  contactId: uuid("contact_id").notNull(),
  dealId: uuid("deal_id"),
  address: text("address").notNull().default(""),
  items: jsonb("items").$type<OrderItem[]>().notNull().default([]),
  total: numeric("total", { precision: 12, scale: 2 }).notNull().default("0"),
  prepaid: numeric("prepaid", { precision: 12, scale: 2 }).notNull().default("0"),
  paid: numeric("paid", { precision: 12, scale: 2 }).notNull().default("0"),
  measureAt: ts("measure_at"),
  pickupAt: ts("pickup_at"),
  dueAt: ts("due_at"),
  deliveryAt: ts("delivery_at"),
  assigneeId: uuid("assignee_id"),
  note: text("note").notNull().default(""),
  stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** Set when the order moves to `done`. */
  completedAt: ts("completed_at"),
  /** none | ordered | arrived | cut (free text key, validated in the API). */
  fabricStatus: text("fabric_status"),
}, (t) => [uniqueIndex("orders_number_idx").on(t.number), index("orders_stage_idx").on(t.stage)]);

/** Catalog used for autocomplete in quote lines. Prices are copied into quotes as a snapshot. */
export const priceItems = pgTable("price_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull().default("homestory"),
  group: text("group").notNull().default(""),
  name: text("name").notNull(),
  unit: text("unit").notNull().default("шт"),
  price: numeric("price", { precision: 12, scale: 2 }).notNull().default("0"),
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  // ---- 0029 (Altegio import, Polar): a service or a product of Altegio; the import updates by these ids
  altegioServiceId: text("altegio_service_id"),
  altegioGoodId: text("altegio_good_id"),
  durationMin: integer("duration_min"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  uniqueIndex("price_items_altegio_service_idx").on(t.altegioServiceId).where(sql`${t.altegioServiceId} is not null`),
  uniqueIndex("price_items_altegio_good_idx").on(t.altegioGoodId).where(sql`${t.altegioGoodId} is not null`),
]);

/** Polar session packages. Remaining sessions are computed from bookings, never stored. */
export const passes = pgTable("passes", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull(),
  title: text("title").notNull(),
  sessionsTotal: integer("sessions_total"),
  validUntil: date("valid_until"),
  price: numeric("price", { precision: 12, scale: 2 }).notNull().default("0"),
  /** active | used | expired | cancelled */
  status: text("status").notNull().default("active"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  // ---- 0029 (Altegio import): a sold membership of Altegio. For these passes the remaining sessions come from Altegio (`sessionsLeft`).
  altegioAbonementId: text("altegio_abonement_id"),
  altegioTypeId: text("altegio_type_id"),
  /** Links a payment (`sold_item_id` of a finance transaction) to the pass. */
  goodsTransactionId: text("goods_transaction_id"),
  number: text("number"),
  sessionsLeft: integer("sessions_left"),
  frozen: boolean("frozen").notNull().default(false),
  /** Usage events from Altegio: [{ date, slug, title }]. */
  history: jsonb("history").$type<{ date: string; slug: string; title: string }[]>().notNull().default([]),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at"),
}, (t) => [index("passes_contact_idx").on(t.contactId), uniqueIndex("passes_altegio_idx").on(t.altegioAbonementId).where(sql`${t.altegioAbonementId} is not null`)]);

/** Everything that happened to a contact, for the timeline. */
export const activities = pgTable("activities", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull(),
  business: businessEnum("business"),
  kind: text("kind").notNull(), // message | deal_stage | order_stage | visit | note | campaign | task
  text: text("text").notNull().default(""),
  ref: text("ref"),
  actor: text("actor").notNull().default("system"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("act_contact_idx").on(t.contactId, t.createdAt)]);

export const replyTemplates = pgTable("reply_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  title: text("title").notNull(),
  text: text("text").notNull(),
  shortcut: text("shortcut"),
  language: langEnum("language").notNull().default("ru"),
});

export type QuoteLine = { title: string; qty: number; unit: string; price: number };

/** Commercial offer (HomeStory). Sent quotes are frozen; edits create a new version. */
export const quotes = pgTable("quotes", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id"),
  dealId: uuid("deal_id"),
  number: text("number").notNull(),
  version: integer("version").notNull().default(1),
  lines: jsonb("lines").$type<QuoteLine[]>().notNull().default([]),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull().default("0"),
  discountLabel: text("discount_label").notNull().default(""),
  prepayPercent: numeric("prepay_percent", { precision: 5, scale: 2 }).notNull().default("50"),
  terms: text("terms").notNull().default(""),
  language: langEnum("language").notNull().default("ru"),
  validUntil: date("valid_until"),
  /** draft | sent | accepted | declined (expiry is derived from validUntil) */
  status: text("status").notNull().default("draft"),
  /** Public link token, >= 128 bits. */
  token: text("token").notNull(),
  revokedAt: ts("revoked_at"),
  sentAt: ts("sent_at"),
  acceptedAt: ts("accepted_at"),
  /** VAT mode frozen when the quote is sent: {mode, rate, showLine}. Null = draft, read live settings. */
  vat: jsonb("vat").$type<{ mode: "included" | "excluded" | "off"; rate: number; showLine: boolean }>(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("quotes_token_idx").on(t.token), uniqueIndex("quotes_number_idx").on(t.number), index("quotes_order_idx").on(t.orderId)]);
