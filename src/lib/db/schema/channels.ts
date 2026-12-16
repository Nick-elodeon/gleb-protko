/**
 * Каналы клиентов (0056, переезд из Битрикса): откуда пишут клиенты. Одна строка = один номер / аккаунт / страница / бот / ящик.
 * Предприятие входящего сообщения берётся отсюда (`lib/channels/accounts.ts`), настройки сервера (env) остаются запасным путём.
 * Токен — только ссылка: `integration_credentials` (WhatsApp, ключ вводит владелец) или `social_connections` (страница Meta после
 * входа через Meta). Сам секрет здесь не лежит никогда.
 */
import { pgTable, uuid, text, boolean, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const CHANNEL_KINDS = ["whatsapp", "instagram", "messenger", "telegram", "email", "form", "lead_ads"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export type ChannelAccountStatus = "connected" | "attention" | "off";
export type WaProvider = "meta" | "360dialog";

export type ChannelAccountMeta = {
  /** WhatsApp Business Account id (шаблоны Meta: /{waba}/message_templates). */
  wabaId?: string | null;
  /** Messenger: страница может отвечать с меткой HUMAN_AGENT (7 дней) — только если Meta выдала это право приложению. */
  humanAgent?: boolean;
  /** Кто проверил и что ответил провайдер при последнем «Тест» (без секретов). */
  verifiedName?: string | null;
  qualityRating?: string | null;
  webhookOk?: boolean | null;
};

export const channelAccounts = pgTable("channel_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  channel: text("channel").$type<ChannelKind>().notNull(),
  business: businessEnum("business").notNull(),
  /** WA phone_number_id, IG id, Page id, @бот, адрес ящика, ключ формы / страницы рекламы. */
  externalId: text("external_id").notNull(),
  /** Что видит человек: номер, @ник, имя страницы, адрес. */
  display: text("display").notNull().default(""),
  /** Сервис по умолчанию для новых заявок из этого канала (ключ воронки), null — решает распределение. */
  defaultService: text("default_service"),
  /** Только WhatsApp: meta (Cloud API напрямую) | 360dialog. */
  provider: text("provider").$type<WaProvider>(),
  credentialId: uuid("credential_id"),
  connectionId: uuid("connection_id"),
  status: text("status").$type<ChannelAccountStatus>().notNull().default("off"),
  /** «Пока в Битриксе»: канал ещё обслуживается Битриксом (переезд). */
  inBitrix: boolean("in_bitrix").notNull().default(false),
  /** env — найдено в настройках сервера; panel — подключено в «Каналах». */
  source: text("source").notNull().default("panel"),
  meta: jsonb("meta").$type<ChannelAccountMeta>().notNull().default({}),
  lastInboundAt: ts("last_inbound_at"),
  lastError: text("last_error"),
  lastCheckedAt: ts("last_checked_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("channel_accounts_ext_idx").on(t.channel, t.externalId),
  index("channel_accounts_biz_idx").on(t.business, t.channel),
]);
export type ChannelAccount = typeof channelAccounts.$inferSelect;

/** Одобренные (и прочие) шаблоны WhatsApp номера: копия из API провайдера, обновляется кнопкой и при открытии выбора. */
export const waTemplates = pgTable("wa_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  accountId: uuid("account_id").notNull().references(() => channelAccounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  language: text("language").notNull(),
  /** APPROVED | PENDING | REJECTED | PAUSED | DISABLED */
  status: text("status").notNull(),
  category: text("category").notNull().default(""),
  components: jsonb("components").$type<WaTemplateComponent[]>().notNull().default([]),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("wa_templates_name_idx").on(t.accountId, t.name, t.language)]);
export type WaTemplateComponent = { type: string; format?: string; text?: string; buttons?: { type: string; text: string }[] };
export type WaTemplate = typeof waTemplates.$inferSelect;
