/**
 * Keywords and semantics (migration `m2_google`, MARKETING-PLAN §5.4 / D, package M2-4). The starter core comes from
 * `docs/council/mkt/07-riga-market.md` as DATA (`src/lib/kw/seed.ts` → `kw_keywords`), not as schema. Volumes are Keyword Planner numbers
 * fetched once a month: niche LV/RU queries are often «0–10» or a range, so they are stored as a range and never read as an absolute.
 */
import { pgTable, uuid, text, integer, bigint, jsonb, date, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type KwLang = "lv" | "ru" | "en";
export type KwIntent = "hot" | "warm" | "info" | "brand" | "competitor_brand" | "negative";
export type KwStatus = "idea" | "active" | "paused" | "negative" | "rejected";
export type KwSource = "seed_07" | "planner" | "search_term" | "suggest" | "manual";

/** Pages the ads lead to (language check, availability). Created here because the plan's 0017 did not ship it. */
export const landingPages = pgTable("landing_pages", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  lang: text("lang").$type<KwLang>().notNull(),
  url: text("url").notNull(),
  kind: text("kind").$type<"site" | "landing" | "panel">().notNull().default("landing"),
  status: text("status").notNull().default("unknown"),
  lastCheckAt: ts("last_check_at"),
  lastStatus: integer("last_status"),
  lastMs: integer("last_ms"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("landing_pages_url_idx").on(t.business, t.lang, t.url), index("landing_pages_biz_idx").on(t.business)]);
export type LandingPage = typeof landingPages.$inferSelect;

export const kwKeywords = pgTable("kw_keywords", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  lang: text("lang").$type<KwLang>().notNull(),
  text: text("text").notNull(),
  /** Lower case, single spaces, no punctuation: the key of uniqueness. */
  normalized: text("normalized").notNull(),
  cluster: text("cluster").notNull().default(""),
  intent: text("intent").$type<KwIntent>().notNull().default("warm"),
  status: text("status").$type<KwStatus>().notNull().default("idea"),
  source: text("source").$type<KwSource>().notNull().default("manual"),
  /** `ads_objects.external_id` of the keyword in the account, once it is there. */
  googleObjectId: text("google_object_id"),
  landingPageId: uuid("landing_page_id"),
  watchSerp: boolean("watch_serp").notNull().default(false),
  note: text("note").notNull().default(""),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("kw_keywords_key_idx").on(t.business, t.lang, t.normalized),
  index("kw_keywords_biz_idx").on(t.business, t.cluster),
]);
export type KwKeyword = typeof kwKeywords.$inferSelect;

export const kwMetricsMonthly = pgTable("kw_metrics_monthly", {
  id: uuid("id").primaryKey().defaultRandom(),
  keywordId: uuid("keyword_id").notNull(),
  /** First day of the month the numbers were fetched for. */
  month: date("month").notNull(),
  geo: text("geo").notNull().default("2428"),
  lang: text("lang").$type<KwLang>().notNull(),
  avgMonthlySearches: integer("avg_monthly_searches"),
  /** Min / max of the last 12 monthly volumes: the honest «0–10» for niche words. */
  rangeLow: integer("range_low"),
  rangeHigh: integer("range_high"),
  /** [{ month: "2026-01", searches: 30 }, …] for the chart. */
  monthly: jsonb("monthly").$type<{ month: string; searches: number | null }[]>().notNull().default([]),
  competition: text("competition"),
  competitionIndex: integer("competition_index"),
  bidLowMicros: bigint("bid_low_micros", { mode: "number" }),
  bidHighMicros: bigint("bid_high_micros", { mode: "number" }),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("kw_metrics_monthly_key_idx").on(t.keywordId, t.month, t.geo, t.lang)]);
export type KwMetric = typeof kwMetricsMonthly.$inferSelect;

export type KwListStatus = "proposed" | "in_account" | "rejected";
export const kwNegativeLists = pgTable("kw_negative_lists", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  name: text("name").notNull(),
  lang: text("lang").$type<KwLang | "all">().notNull().default("all"),
  kind: text("kind").$type<"start" | "medical" | "custom">().notNull().default("custom"),
  googleSharedSetId: text("google_shared_set_id"),
  status: text("status").$type<KwListStatus>().notNull().default("proposed"),
  source: text("source").$type<"seed_07" | "manual">().notNull().default("manual"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("kw_negative_lists_key_idx").on(t.business, t.name)]);

export const kwNegativeItems = pgTable("kw_negative_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  listId: uuid("list_id").notNull(),
  text: text("text").notNull(),
  matchType: text("match_type").notNull().default("phrase"),
  status: text("status").$type<KwListStatus>().notNull().default("proposed"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("kw_negative_items_key_idx").on(t.listId, t.text, t.matchType)]);

/** From the SERP snapshots of the competitors lane (E); empty until M5. */
export const kwPositionsDaily = pgTable("kw_positions_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  keywordId: uuid("keyword_id").notNull(),
  date: date("date").notNull(),
  ourAdPosition: integer("our_ad_position"),
  ourAdShare: integer("our_ad_share_pct"),
  ourOrganicPosition: integer("our_organic_position"),
  localPack: boolean("local_pack").notNull().default(false),
  advertisersCount: integer("advertisers_count"),
}, (t) => [uniqueIndex("kw_positions_daily_key_idx").on(t.keywordId, t.date)]);
