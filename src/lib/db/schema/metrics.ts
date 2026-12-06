/** Metrics: Instagram insights, ad insights, weekly reports (wave 3: metric_daily, goals). */
import {
  pgTable, uuid, text, integer, jsonb, numeric, date, index, primaryKey, uniqueIndex,
} from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const mediaInsights = pgTable("media_insights", {
  /** Remote id of the media: Instagram media id, or the Facebook post id (`<page>_<post>`) when `channel = 'facebook'`. */
  igMediaId: text("ig_media_id").primaryKey(),
  /** 0031: the brand and the `social_connections` row the numbers came from (null: the legacy `ig_account` / env key of unknown owner). */
  business: businessEnum("business"),
  connectionId: uuid("connection_id"),
  /** instagram | facebook */
  channel: text("channel").notNull().default("instagram"),
  postId: uuid("post_id"),
  mediaType: text("media_type"),
  permalink: text("permalink"),
  /** SA MG5: the caption and the thumbnail of the media (to recognise which Reels an exported montage became) */
  caption: text("caption"),
  thumbnailUrl: text("thumbnail_url"),
  postedAt: ts("posted_at"),
  views: integer("views").notNull().default(0),
  reach: integer("reach").notNull().default(0),
  likes: integer("likes").notNull().default(0),
  comments: integer("comments").notNull().default(0),
  saves: integer("saves").notNull().default(0),
  shares: integer("shares").notNull().default(0),
  interactions: integer("interactions").notNull().default(0),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
}, (t) => [index("media_insights_post_idx").on(t.postId), index("media_insights_biz_idx").on(t.business, t.postedAt)]);

/** 0031: one row per brand and day (`business` null = the legacy key of unknown owner; the unique index treats nulls as equal). */
export const accountDaily = pgTable("account_daily", {
  day: date("day").notNull(),
  business: businessEnum("business"),
  connectionId: uuid("connection_id"),
  followers: integer("followers"),
  reach: integer("reach"),
  views: integer("views"),
  profileLinksTaps: integer("profile_links_taps"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [uniqueIndex("account_daily_biz_day_idx").on(t.business, t.day)]);

export const adInsightsDaily = pgTable("ad_insights_daily", {
  id: text("id").primaryKey(), // `${day}:${campaignId}`
  day: date("day").notNull(),
  campaignId: text("campaign_id").notNull(),
  campaignName: text("campaign_name").notNull().default(""),
  business: businessEnum("business").notNull().default("polar"),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  reach: integer("reach").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  leads: integer("leads").notNull().default(0),
  messages: integer("messages").notNull().default(0),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [index("ad_insights_day_idx").on(t.day)]);

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull(),
  summary: text("summary").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/**
 * Волна 3C (SPEC §4.8): суточные значения метрик каталога `src/lib/metrics/registry.ts`.
 * `business` — `polar` | `homestory` | `all` (метрика без бизнеса: Instagram, первый ответ). Деньги — евро, доли — 0..1.
 * Строка перезаписывается идемпотентно (`on conflict do update`): ночной расчёт и бэкфилл 90 дней можно запускать сколько угодно раз.
 */
export const metricDaily = pgTable("metric_daily", {
  business: text("business").notNull(),
  metricKey: text("metric_key").notNull(),
  day: date("day").notNull(),
  value: numeric("value", { precision: 16, scale: 4 }).notNull(),
  /** Вес значения: знаменатель доли, число наблюдений. */
  n: integer("n").notNull().default(0),
  computedAt: ts("computed_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.business, t.metricKey, t.day] }), index("metric_daily_key_day_idx").on(t.metricKey, t.day)]);

/** Цель на период: неделя (с понедельника) или месяц. Для «моментальных» метрик (долг, загрузка) период не важен — цель одна. */
export const goals = pgTable("goals", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: text("business").notNull(),
  metricKey: text("metric_key").notNull(),
  period: text("period").$type<"month" | "week">().notNull(),
  periodStart: date("period_start").notNull(),
  target: numeric("target", { precision: 16, scale: 4 }).notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("goals_slot_idx").on(t.business, t.metricKey, t.period, t.periodStart)]);

/**
 * Привязка поста, рассылки или сделки к идее/эксперименту лаборатории, варианту и UTM (чужие таблицы колонок не получают:
 * одна запись на объект). `lab_item_id` совпадает с `lab_items.id` (3B); без внешнего ключа, чтобы пакеты мигрировали независимо.
 */
export const labBindings = pgTable("lab_bindings", {
  entityType: text("entity_type").$type<"post" | "campaign" | "deal">().notNull(),
  entityId: text("entity_id").notNull(),
  labItemId: uuid("lab_item_id"),
  variant: text("variant").notNull().default("all"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.entityType, t.entityId] }), index("lab_bindings_item_idx").on(t.labItemId, t.variant)]);

export type MetricDailyRow = typeof metricDaily.$inferSelect;
export type Goal = typeof goals.$inferSelect;
export type LabBinding = typeof labBindings.$inferSelect;
