/**
 * Search demand and Search Console (migration `0032_search_console`, port of Social Assist «по запросам и топам»).
 *
 *   gsc_sites        one Search Console property per business (HomeStory: its site; Polar: only if it has one). Never shared between brands.
 *   gsc_*_daily      daily rows the service account read from Search Console (16 months, trimmed nightly). `row_key` = md5 of the long
 *                    text key (query + page), so the unique index never hits the btree size limit.
 *   kw_demand_cache  public market numbers of a phrase (Keyword Planner / Bing): no client data, no business. 30 days («no data» 7 days).
 *   kw_api_usage     calls per source and UTC day: the daily caps stop a run before the quota of the Cloud project is spent.
 * Every table is new (additive migration).
 */
import { pgTable, uuid, text, integer, real, bigint, jsonb, date, boolean, uniqueIndex, index, primaryKey } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type GscSiteStatus = "active" | "error" | "paused";
export const gscSites = pgTable("gsc_sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** As Search Console names it: `sc-domain:homestory.lv` or `https://homestory.lv/`. */
  property: text("property").notNull(),
  status: text("status").$type<GscSiteStatus>().notNull().default("active"),
  /** Last error code (`NO_ACCESS`, `QUOTA`…): the screen explains it in words. */
  errorCode: text("error_code"),
  lastSyncAt: ts("last_sync_at"),
  lastAttemptAt: ts("last_attempt_at"),
  lastDataDate: date("last_data_date"),
  /** Backfill goes newest → oldest; this is the oldest day already read. */
  backfilledFrom: date("backfilled_from"),
  backfillDone: boolean("backfill_done").notNull().default(false),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("gsc_sites_key_idx").on(t.business, t.property)]);
export type GscSite = typeof gscSites.$inferSelect;

export const gscQueryDaily = pgTable("gsc_query_daily", {
  siteId: uuid("site_id").notNull(),
  business: businessEnum("business").notNull(),
  date: date("date").notNull(),
  rowKey: text("row_key").notNull(),
  query: text("query").notNull(),
  page: text("page").notNull(),
  clicks: integer("clicks").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  ctr: real("ctr").notNull().default(0),
  position: real("position").notNull().default(0),
}, (t) => [
  uniqueIndex("gsc_query_daily_key_idx").on(t.siteId, t.date, t.rowKey),
  index("gsc_query_daily_biz_idx").on(t.business, t.date),
  index("gsc_query_daily_query_idx").on(t.siteId, t.query),
]);

export const gscPageDaily = pgTable("gsc_page_daily", {
  siteId: uuid("site_id").notNull(),
  business: businessEnum("business").notNull(),
  date: date("date").notNull(),
  rowKey: text("row_key").notNull(),
  page: text("page").notNull(),
  clicks: integer("clicks").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  ctr: real("ctr").notNull().default(0),
  position: real("position").notNull().default(0),
}, (t) => [uniqueIndex("gsc_page_daily_key_idx").on(t.siteId, t.date, t.rowKey), index("gsc_page_daily_biz_idx").on(t.business, t.date)]);

export const gscSiteDaily = pgTable("gsc_site_daily", {
  siteId: uuid("site_id").notNull(),
  business: businessEnum("business").notNull(),
  date: date("date").notNull(),
  clicks: integer("clicks").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  ctr: real("ctr").notNull().default(0),
  position: real("position").notNull().default(0),
}, (t) => [uniqueIndex("gsc_site_daily_key_idx").on(t.siteId, t.date)]);

export type DemandSource = "google" | "bing";
export type DemandPoint = { y: number; m: number; s: number };
export const kwDemandCache = pgTable("kw_demand_cache", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Normalised phrase (lower case, single spaces). */
  keyword: text("keyword").notNull(),
  geo: text("geo").notNull().default("LV"),
  /** lv | ru | en; Bing has no language split: `any`. */
  lang: text("lang").notNull(),
  source: text("source").$type<DemandSource>().notNull(),
  /** ok | nodata (Google answered without numbers: stored too, so the phrase is not asked again for 7 days). */
  status: text("status").$type<"ok" | "nodata">().notNull(),
  avgMonthly: integer("avg_monthly"),
  series: jsonb("series").$type<DemandPoint[]>().notNull().default([]),
  competition: text("competition"),
  competitionIndex: integer("competition_index"),
  lowBidMicros: bigint("low_bid_micros", { mode: "number" }),
  highBidMicros: bigint("high_bid_micros", { mode: "number" }),
  /** Bing: impressions of the phrase over 90 days (not searches; never added to Google's numbers). */
  impressions: integer("impressions"),
  fetchedAt: ts("fetched_at").notNull(),
  expiresAt: ts("expires_at").notNull(),
}, (t) => [uniqueIndex("kw_demand_cache_key_idx").on(t.keyword, t.geo, t.lang, t.source), index("kw_demand_cache_exp_idx").on(t.expiresAt)]);
export type KwDemandRow = typeof kwDemandCache.$inferSelect;

export const kwApiUsage = pgTable("kw_api_usage", {
  source: text("source").notNull(),
  day: date("day").notNull(),
  ops: integer("ops").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.source, t.day] })]);
