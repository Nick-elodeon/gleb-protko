/**
 * Competitors (migration `m5_competitors`, MARKETING-PLAN §5.6 / E, packages M5-1…M5-7). Public data only: a paid SERP provider snapshots OUR
 * search results for our own keywords, Auction Insights comes as a CSV the manager uploads, Meta Ad Library is read by the official API or by hand.
 * Nothing here ever reaches an ad cabinet (the «no retaliation» rule, `11` §7.3).
 *
 * Retention (`11` §7.3 п.3): ad metadata 12 months, thumbnails 90 days, raw provider answers 90 days (object storage `serp/…`); people never
 * (a competitor of kind `person` keeps only a link).
 * `kw_positions_daily` already exists since M2 (migration 0019) and is filled from here.
 */
import { pgTable, uuid, text, integer, bigint, real, jsonb, date, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type CompetitorKind = "business" | "person";
export const competitors = pgTable("competitors", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  name: text("name").notNull(),
  /** `person`: an individual (a blogger, a sole trader): only a link is kept, no ad texts and no pictures. */
  kind: text("kind").$type<CompetitorKind>().notNull().default("business"),
  notes: text("notes").notNull().default(""),
  /** Manual prices (from the market file 07), never shown as «fact» of the competitor's budget. */
  priceNotes: text("price_notes").notNull().default(""),
  status: text("status").$type<"active" | "archived">().notNull().default("active"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("competitors_name_idx").on(t.business, t.name), index("competitors_biz_idx").on(t.business, t.status)]);
export type Competitor = typeof competitors.$inferSelect;

export const competitorDomains = pgTable("competitor_domains", {
  id: uuid("id").primaryKey().defaultRandom(),
  competitorId: uuid("competitor_id").notNull(),
  business: businessEnum("business").notNull(),
  domain: text("domain").notNull(),
}, (t) => [uniqueIndex("competitor_domains_key_idx").on(t.business, t.domain), index("competitor_domains_comp_idx").on(t.competitorId)]);

export type CompetitorPagePlatform = "meta" | "instagram" | "google_transparency";
export const competitorPages = pgTable("competitor_pages", {
  id: uuid("id").primaryKey().defaultRandom(),
  competitorId: uuid("competitor_id").notNull(),
  business: businessEnum("business").notNull(),
  platform: text("platform").$type<CompetitorPagePlatform>().notNull(),
  externalId: text("external_id").notNull().default(""),
  handle: text("handle").notNull().default(""),
}, (t) => [uniqueIndex("competitor_pages_key_idx").on(t.competitorId, t.platform, t.externalId, t.handle)]);

export type SerpBlock = "ad_top" | "ad_bottom" | "local_pack" | "organic";
/** One snapshot = one keyword, one moment. `slot` + `day` make a retry idempotent (one snapshot per keyword, day and slot). */
export const serpSnapshots = pgTable("serp_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  keywordId: uuid("keyword_id").notNull(),
  takenAt: ts("taken_at").notNull().defaultNow(),
  /** Riga day and slot: `morning` 10:00, `noon` 15:00, `evening` 20:00 (the last two only for hot keywords). */
  day: date("day").notNull(),
  slot: text("slot").notNull().default("morning"),
  location: text("location").notNull(),
  lang: text("lang").notNull(),
  device: text("device").notNull().default("mobile"),
  provider: text("provider").notNull(),
  /** Cost of the call in millionths of a USD: the monthly limit counts this column. */
  costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
  /** Raw answer in private object storage (`serp/…`, 90 days). */
  rawKey: text("raw_key"),
  status: text("status").$type<"ok" | "empty" | "failed">().notNull().default("ok"),
  error: text("error"),
  adsCount: integer("ads_count").notNull().default(0),
  isManual: boolean("is_manual").notNull().default(false),
}, (t) => [
  uniqueIndex("serp_snapshots_key_idx").on(t.keywordId, t.day, t.slot),
  index("serp_snapshots_biz_day_idx").on(t.business, t.day),
]);
export type SerpSnapshot = typeof serpSnapshots.$inferSelect;

export const serpItems = pgTable("serp_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  snapshotId: uuid("snapshot_id").notNull(),
  business: businessEnum("business").notNull(),
  block: text("block").$type<SerpBlock>().notNull(),
  position: integer("position").notNull(),
  domain: text("domain").notNull().default(""),
  title: text("title").notNull().default(""),
  description: text("description").notNull().default(""),
  displayUrl: text("display_url").notNull().default(""),
  competitorId: uuid("competitor_id"),
  isUs: boolean("is_us").notNull().default(false),
  /** Duplicated from the snapshot so that the 12-month sweep and the share queries do not need a join. */
  day: date("day").notNull(),
}, (t) => [index("serp_items_snapshot_idx").on(t.snapshotId), index("serp_items_biz_day_idx").on(t.business, t.day, t.block), index("serp_items_domain_idx").on(t.business, t.domain)]);
export type SerpItem = typeof serpItems.$inferSelect;

export type AuctionLevel = "account" | "campaign" | "ad_group" | "keyword";
export const auctionInsightsImports = pgTable("auction_insights_imports", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  accountId: text("account_id").notNull().default(""),
  level: text("level").$type<AuctionLevel>().notNull().default("campaign"),
  objectName: text("object_name").notNull().default(""),
  periodFrom: date("period_from").notNull(),
  periodTo: date("period_to").notNull(),
  /** File language the parser recognised. */
  locale: text("locale").notNull().default("en"),
  fileKey: text("file_key"),
  fileSha256: text("file_sha256").notNull(),
  rows: integer("rows").notNull().default(0),
  warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
  uploadedBy: uuid("uploaded_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("auction_imports_key_idx").on(t.business, t.fileSha256), index("auction_imports_biz_idx").on(t.business, t.periodTo)]);

/** Shares are 0..1; `below_threshold` = Google printed «< 10 %» (no number is invented for it). */
export const auctionInsightsRows = pgTable("auction_insights_rows", {
  id: uuid("id").primaryKey().defaultRandom(),
  importId: uuid("import_id").notNull(),
  business: businessEnum("business").notNull(),
  domain: text("domain").notNull(),
  isUs: boolean("is_us").notNull().default(false),
  competitorId: uuid("competitor_id"),
  impressionShare: real("impression_share"),
  overlapRate: real("overlap_rate"),
  positionAboveRate: real("position_above_rate"),
  topOfPageRate: real("top_of_page_rate"),
  absTopOfPageRate: real("abs_top_of_page_rate"),
  outrankingShare: real("outranking_share"),
  belowThreshold: boolean("below_threshold").notNull().default(false),
}, (t) => [index("auction_rows_import_idx").on(t.importId), index("auction_rows_biz_idx").on(t.business, t.domain)]);

export const adLibraryItems = pgTable("ad_library_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  platform: text("platform").$type<"meta" | "google_transparency">().notNull().default("meta"),
  competitorId: uuid("competitor_id"),
  externalId: text("external_id").notNull(),
  source: text("source").$type<"api" | "manual">().notNull().default("api"),
  firstSeen: date("first_seen").notNull(),
  lastSeen: date("last_seen").notNull(),
  /** Ad start / stop as Meta reports them. */
  deliveryStart: date("delivery_start"),
  deliveryStop: date("delivery_stop"),
  /** Third-party text: shown as text, never as markup, and wrapped as `<untrusted>` before any model reads it. */
  textUntrusted: text("text_untrusted").notNull().default(""),
  title: text("title").notNull().default(""),
  /** Link to the ad in the official library (for a `person` competitor this is ALL we keep). */
  snapshotUrl: text("snapshot_url").notNull().default(""),
  pageName: text("page_name").notNull().default(""),
  /** A thumbnail only after the owner confirmed «no people»; deleted after 90 days. */
  mediaKey: text("media_key"),
  mediaExpiresAt: ts("media_expires_at"),
  languages: jsonb("languages").$type<string[]>().notNull().default([]),
  reachedCountries: jsonb("reached_countries").$type<string[]>().notNull().default([]),
  euReach: integer("eu_reach"),
  note: text("note").notNull().default(""),
  /** 0032 (радар из Social Assist): площадки, день создания, подписи ссылки — факты библиотеки, без людей. */
  details: jsonb("details").$type<{ platforms?: string[]; createdOn?: string | null; captions?: string[]; descriptions?: string[] }>().notNull().default({}),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ad_library_items_key_idx").on(t.business, t.platform, t.externalId), index("ad_library_items_comp_idx").on(t.competitorId, t.lastSeen)]);
export type AdLibraryItem = typeof adLibraryItems.$inferSelect;

export type CompetitorEventKind = "new_advertiser" | "advertiser_up" | "our_gone" | "competitor_gone" | "auction_share_change" | "new_ads";
export const competitorEvents = pgTable("competitor_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  kind: text("kind").$type<CompetitorEventKind>().notNull(),
  /** The rule of the plan's catalogue the event belongs to: K1 (pressure) or K2 (gone from the results); null for a plain finding. */
  ruleKey: text("rule_key"),
  competitorId: uuid("competitor_id"),
  keywordCluster: text("keyword_cluster").notNull().default(""),
  /** Facts only (domain, shares, days): the text is built from them, never typed by a model. */
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  text: text("text").notNull().default(""),
  day: date("day").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  seenAt: ts("seen_at"),
  dismissedAt: ts("dismissed_at"),
  notifiedAt: ts("notified_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("competitor_events_dedupe_idx").on(t.business, t.dedupeKey), index("competitor_events_biz_idx").on(t.business, t.day)]);
export type CompetitorEvent = typeof competitorEvents.$inferSelect;

/** Weekly digest (`competitor_digest`): points that each point at an event id. `mode` manual = the plain list without a model. */
export type DigestItem = { eventId: string; summary: string; implication?: string };
export const competitorDigests = pgTable("competitor_digests", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  weekStart: date("week_start").notNull(),
  mode: text("mode").$type<"ai" | "manual">().notNull().default("manual"),
  items: jsonb("items").$type<DigestItem[]>().notNull().default([]),
  text: text("text").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("competitor_digests_key_idx").on(t.business, t.weekStart)]);

/** Scanner settings per business (E.2 п.5). The monthly limit of the provider is global and lives in the credential's `meta`. */
export const competitorSettings = pgTable("competitor_settings", {
  business: businessEnum("business").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  location: text("location").notNull().default("Riga,Latvia"),
  device: text("device").$type<"mobile" | "desktop">().notNull().default("mobile"),
  langs: jsonb("langs").$type<string[]>().notNull().default(["lv", "ru"]),
  /** Extra snapshots at 15:00 and 20:00 for hot keywords. */
  hotExtra: boolean("hot_extra").notNull().default(true),
  /** Our own domains (the landing pages are added automatically). */
  ourDomains: jsonb("our_domains").$type<string[]>().notNull().default([]),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Register of the data providers: the terms were read, when, by whom (`11` §7.3 п.2). Append-only; the latest row of a provider counts. */
export const serpProviderRegistry = pgTable("serp_provider_registry", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  tosUrl: text("tos_url").notNull().default(""),
  checkedAt: date("checked_at").notNull(),
  checkedBy: uuid("checked_by"),
  /** What was concluded (roles, personal data, scraping clause). Not legal advice: the lawyer's answer goes here when it comes (Q-L). */
  note: text("note").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("serp_provider_registry_idx").on(t.provider, t.checkedAt)]);
