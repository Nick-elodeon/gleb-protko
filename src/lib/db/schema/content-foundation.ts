/**
 * Wave 5 «Контент» foundation (package A, SOCIAL-ASSIST-PORT.md §4.2, migration 0010_content_foundation).
 * Owner of this file: package A. Other packages (B, C, D, E, F, V) add columns/tables only through
 * docs/council/requests-w5.md — append at the end of the table, never rename or drop.
 *
 * Only additive: new tables here, new columns on `posts`, `content_ideas`, `brand`, `ai_runs`, `ai_config` in their files.
 * Money: cents (like the rest of GP). Tokens (C4) only as `encrypt()` text, never in logs, ai_runs or domain_events.
 */
import {
  pgTable, uuid, text, integer, jsonb, boolean, index, uniqueIndex, real, numeric, date, bigint,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, langEnum } from "./core";

// ------------------------------------------------------------------ versions, signals, lessons (B, C)

/** One version of a post's content. Every edit = a new row; `posts.current_version` points at the live one. */
export const postVersions = pgTable("post_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  postId: uuid("post_id").notNull(),
  version: integer("version").notNull(),
  caption: text("caption").notNull().default(""),
  language: langEnum("language").notNull().default("lv"),
  /** content-core `CarouselComposition`. */
  composition: jsonb("composition").$type<Record<string, unknown>>(),
  /** content-core `SlideLayout[]` (layers v2). */
  layers: jsonb("layers").$type<unknown[]>(),
  /** Rendered asset ids of this version, in order. */
  outputAssetIds: jsonb("output_asset_ids").$type<string[]>().notNull().default([]),
  /** ai | edit | manual | revert */
  source: text("source").$type<PostVersionSource>().notNull(),
  /** What the person asked for («сделай заголовок короче»). */
  instruction: text("instruction"),
  aiRunId: uuid("ai_run_id"),
  costCents: numeric("cost_cents", { precision: 10, scale: 4, mode: "number" }),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("post_versions_post_version_idx").on(t.postId, t.version)]);
export type PostVersionSource = "ai" | "edit" | "manual" | "revert";
export type PostVersion = typeof postVersions.$inferSelect;

/** Rating / approve / revise / editor tweak on a slide — raw material for design lessons. */
export const postSlideSignals = pgTable("post_slide_signals", {
  id: uuid("id").primaryKey().defaultRandom(),
  postId: uuid("post_id").notNull(),
  version: integer("version"),
  /** 1-based; null = the whole post. */
  slide: integer("slide"),
  business: businessEnum("business").notNull(),
  /** rating | approve | revise | editor_tweak */
  kind: text("kind").notNull(),
  /** +1 / −1 / 0 */
  score: integer("score").notNull().default(0),
  reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
  comment: text("comment"),
  /** Editor tweak: { field, from, to } (e.g. titleScale). */
  data: jsonb("data").$type<Record<string, unknown>>(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("post_slide_signals_post_idx").on(t.postId), index("post_slide_signals_biz_idx").on(t.business, t.createdAt)]);

/**
 * Машинно-проверяемое правило Глеба (03-spec §7.2 п.4): код блокирует предложение, которое его нарушает, до показа.
 * `quiet_hours`: часы Риги [from, to) и/или дни недели (0 = воскресенье … 6 = суббота).
 */
export type LessonConstraint =
  | { type: "never_touch"; objectId: string; label?: string }
  | { type: "budget_cap"; maxPerDayCents: number }
  | { type: "banned_words"; words: string[] }
  | { type: "quiet_hours"; from?: number; to?: number; weekdays?: number[] }
  | { type: "require_review"; fn: string };
export const LESSON_AREAS = ["design", "caption", "ads", "reply", "video", "plan", "leads", "finance", "brief", "estimates", "inbox_replies"] as const;
export type LessonArea = (typeof LESSON_AREAS)[number];

/**
 * Память правил (одна на всё, 03-spec §7.1): уроки дизайна и рекламы, правила из комментариев Глеба (`feedback_to_rule`).
 * candidate → active (после «Да» `content.lesson` или сразу, если `owner_direct`) → archived (✕ в «Чему научился ИИ»).
 */
export const designLessons = pgTable("design_lessons", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** null = shared between Polar and HomeStory (only with `brand.share_design` on both). */
  business: businessEnum("business"),
  /** brand | shared */
  scope: text("scope").notNull().default("brand"),
  /** design | caption | ads | reply | video | plan | leads | finance | brief | estimates */
  area: text("area").notNull().default("design"),
  rule: text("rule").notNull(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  signalCount: integer("signal_count").notNull().default(0),
  /** candidate | active | archived */
  status: text("status").notNull().default("candidate"),
  packVersion: integer("pack_version").notNull().default(1),
  approvalId: uuid("approval_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  // ---- 0025 ai_loop: правила для агентов
  /** Каким агентам правило (пусто = по `area`). */
  agentKeys: text("agent_keys").array().notNull().default(sql`'{}'::text[]`),
  /** Каким функциям (ads.pause, content.slot…; пусто = всем функциям агента). */
  fns: text("fns").array().notNull().default(sql`'{}'::text[]`),
  skillKey: text("skill_key"),
  /** do | dont */
  polarity: text("polarity").$type<"do" | "dont">().notNull().default("do"),
  constraint: jsonb("constraint").$type<LessonConstraint>(),
  /** one_off | preference | fact | rule (классификация `feedback_to_rule`); null — урок из сигналов. */
  kind: text("kind").$type<"preference" | "fact" | "rule">(),
  sourceProposalId: uuid("source_proposal_id"),
  /** Сколько раз правило ушло в контекст агента. */
  hits: integer("hits").notNull().default(0),
  lastAppliedAt: ts("last_applied_at"),
  /** Какое правило заменило (старое → archived). */
  supersedes: uuid("supersedes"),
  /** Слова самого Глеба (preference / fact): включено сразу, видно с ✕. */
  ownerDirect: boolean("owner_direct").notNull().default(false),
  expiresAt: ts("expires_at"),
  createdBy: uuid("created_by"),
  archivedAt: ts("archived_at"),
  archivedBy: uuid("archived_by"),
}, (t) => [
  index("design_lessons_biz_status_idx").on(t.business, t.status),
  index("design_lessons_agents_idx").using("gin", t.agentKeys),
]);
export type DesignLesson = typeof designLessons.$inferSelect;

// ------------------------------------------------------------------ brand kit, knowledge, catalog (B, C, D)

export const brandFonts = pgTable("brand_fonts", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** Private asset with the font file (never sent to a model, never public). */
  assetId: uuid("asset_id").notNull(),
  family: text("family").notNull(),
  weight: integer("weight").notNull().default(400),
  style: text("style").notNull().default("normal"),
  /** Scripts the font covers: latin, latin-ext (LV), cyrillic. */
  scripts: jsonb("scripts").$type<string[]>().notNull().default([]),
  missingGlyphs: text("missing_glyphs"),
  licenseConfirmed: boolean("license_confirmed").notNull().default(false),
  uploadedBy: uuid("uploaded_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("brand_fonts_biz_idx").on(t.business)]);

/** Plan generation run (survives leaving the page). */
export const planRuns = pgTable("plan_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  businesses: businessEnum("businesses").array().notNull().default(sql`'{}'::business[]`),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  /** queued | running | done | failed | manual */
  status: text("status").notNull().default("queued"),
  result: jsonb("result").$type<Record<string, unknown>>(),
  error: text("error"),
  aiRunId: uuid("ai_run_id"),
  approvalId: uuid("approval_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
}, (t) => [index("plan_runs_created_idx").on(t.createdAt)]);

export const knowledgeEntries = pgTable("knowledge_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** document | rule | lesson */
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  /** active | draft | archived */
  status: text("status").notNull().default("active"),
  /** manual | site | document | lesson */
  source: text("source").notNull().default("manual"),
  assetId: uuid("asset_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("knowledge_entries_biz_idx").on(t.business, t.kind)]);

export const catalogSources = pgTable("catalog_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** site | sitemap | document | manual */
  kind: text("kind").notNull(),
  url: text("url"),
  title: text("title").notNull().default(""),
  /** idle | crawling | done | failed */
  status: text("status").notNull().default("idle"),
  lastCrawledAt: ts("last_crawled_at"),
  itemCount: integer("item_count").notNull().default(0),
  error: text("error"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const catalogItems = pgTable("catalog_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  sourceId: uuid("source_id"),
  url: text("url"),
  title: text("title").notNull(),
  /** Price as found on the page (fact, not a number to compute with). */
  priceText: text("price_text"),
  priceCents: integer("price_cents"),
  currency: text("currency"),
  imageUrl: text("image_url"),
  imageAssetId: uuid("image_asset_id"),
  /** active | hidden | gone */
  status: text("status").notNull().default("active"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  checkedAt: ts("checked_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("catalog_items_biz_idx").on(t.business, t.status), uniqueIndex("catalog_items_url_idx").on(t.business, t.url).where(sql`${t.url} is not null`)]);

/** Cache + review of a product page fetched through `safeFetch` (page text is untrusted). */
export const productResearch = pgTable("product_research", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  url: text("url").notNull(),
  finalUrl: text("final_url"),
  /** Extracted facts: { title, price, images[], description } — only what the page says. */
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  /** ok | error code from safe-fetch (blocked_address, too_large, timeout…) */
  status: text("status").notNull().default("ok"),
  error: text("error"),
  /** pending | accepted | rejected */
  review: text("review").notNull().default("pending"),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
  requestedBy: uuid("requested_by"),
}, (t) => [index("product_research_url_idx").on(t.url, t.fetchedAt)]);

// ------------------------------------------------------------------ trends (D)

export const trendCards = pgTable("trend_cards", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  /** general | niche | season | video | manual */
  level: text("level").notNull(),
  /** google_trends | wikipedia | youtube | suggest | seasonal | manual | … */
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  angle: text("angle"),
  /** Source and facts — a card without source and date is never shown (D). */
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  sourceUrl: text("source_url"),
  observedAt: ts("observed_at").notNull(),
  expiresAt: ts("expires_at"),
  /** new | used | hidden */
  status: text("status").notNull().default("new"),
  dedupeKey: text("dedupe_key"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("trend_cards_dedupe_idx").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`), index("trend_cards_level_idx").on(t.level, t.observedAt)]);

export const manualTrends = pgTable("manual_trends", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  /** Monday of the week (Riga). */
  week: date("week").notNull(),
  network: text("network").notNull().default("tiktok"),
  title: text("title").notNull(),
  url: text("url"),
  note: text("note"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const viralVideos = pgTable("viral_videos", {
  id: uuid("id").primaryKey().defaultRandom(),
  network: text("network").notNull(),
  externalId: text("external_id").notNull(),
  title: text("title").notNull().default(""),
  url: text("url"),
  channel: text("channel"),
  views: bigint("views", { mode: "number" }),
  /** Views per hour (content-core `velocityOf`). */
  velocity: real("velocity"),
  publishedAt: ts("published_at"),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  brandSafe: boolean("brand_safe").notNull().default(true),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("viral_videos_ext_idx").on(t.network, t.externalId)]);

// ------------------------------------------------------------------ library (D)

export const libraryTags = pgTable("library_tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  name: text("name").notNull(),
  color: text("color"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("library_tags_name_idx").on(t.business, sql`lower(${t.name})`)]);
/** Limit from SA: at most 100 tags (per business here). */
export const LIBRARY_TAG_LIMIT = 100;

export const postTags = pgTable("post_tags", {
  postId: uuid("post_id").notNull(),
  tagId: uuid("tag_id").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("post_tags_pk").on(t.postId, t.tagId), index("post_tags_tag_idx").on(t.tagId)]);

export const postFavorites = pgTable("post_favorites", {
  postId: uuid("post_id").notNull(),
  userId: uuid("user_id").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("post_favorites_pk").on(t.userId, t.postId)]);

// ------------------------------------------------------------------ connections and publishing (E)

/** Account of a brand in a channel. Replaces `ig_account` gradually (it stays as the fallback). */
export const socialConnections = pgTable("social_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** instagram | facebook | threads */
  channel: text("channel").$type<SocialChannel>().notNull(),
  externalId: text("external_id").notNull(),
  username: text("username"),
  /** C4: `encrypt()` of the access token. Never returned to the browser, logged or sent to a model. */
  tokenCipher: text("token_cipher"),
  tokenKid: text("token_kid"),
  tokenExpiresAt: ts("token_expires_at"),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  /** 0011: provider facts that are not scopes, e.g. `{ metaUid }` (Meta user id, found by the data-deletion callback). Never a secret. */
  meta: jsonb("meta").$type<{ metaUid?: string }>().notNull().default({}),
  /** ok | expiring | broken | unknown */
  health: text("health").notNull().default("unknown"),
  healthCheckedAt: ts("health_checked_at"),
  /** active | revoked | pending */
  status: text("status").notNull().default("pending"),
  connectedBy: uuid("connected_by"),
  approvalId: uuid("approval_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  revokedAt: ts("revoked_at"),
}, (t) => [uniqueIndex("social_connections_ext_idx").on(t.channel, t.externalId)]);
export type SocialChannel = "instagram" | "facebook" | "threads";

/** One delivery of one post version to one account. `unknown` is final until a person decides (no auto-retry). */
export const publicationDeliveries = pgTable("publication_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  postId: uuid("post_id").notNull(),
  version: integer("version").notNull().default(0),
  business: businessEnum("business").notNull(),
  /** null = the legacy `ig_account` path or a manual export. */
  connectionId: uuid("connection_id"),
  /** instagram | facebook | threads | manual */
  channel: text("channel").notNull(),
  /** feed | story */
  format: text("format").notNull().default("feed"),
  scheduledAt: ts("scheduled_at"),
  requestKey: text("request_key").notNull(),
  requestHash: text("request_hash"),
  status: text("status").$type<DeliveryStatus>().notNull().default("queued"),
  remoteIds: jsonb("remote_ids").$type<string[]>().notNull().default([]),
  permalink: text("permalink"),
  errorCode: text("error_code"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  approvalId: uuid("approval_id"),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("publication_deliveries_key_idx").on(t.requestKey), index("publication_deliveries_post_idx").on(t.postId), index("publication_deliveries_status_idx").on(t.status, t.scheduledAt)]);
export const DELIVERY_STATUSES = ["queued", "preparing", "media_ready", "submitting", "published", "failed", "unknown", "cancelled"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

// ------------------------------------------------------------------ ads (F)

/** Ad-level daily metrics (campaign level stays in `ad_insights_daily`). */
export const adsAdDaily = pgTable("ads_ad_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  date: date("date").notNull(),
  accountId: text("account_id").notNull(),
  campaignId: text("campaign_id").notNull(),
  campaignName: text("campaign_name"),
  adsetId: text("adset_id"),
  adId: text("ad_id").notNull(),
  adName: text("ad_name"),
  creativeName: text("creative_name"),
  spendCents: integer("spend_cents").notNull().default(0),
  currency: text("currency").notNull().default("EUR"),
  impressions: integer("impressions").notNull().default(0),
  reach: integer("reach"),
  clicks: integer("clicks").notNull().default(0),
  purchases: integer("purchases").notNull().default(0),
  purchaseValueCents: integer("purchase_value_cents").notNull().default(0),
  leads: integer("leads").notNull().default(0),
  frequency: real("frequency"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ads_ad_daily_key_idx").on(t.adId, t.date), index("ads_ad_daily_date_idx").on(t.date)]);

/** Change log of the ad account (budget, creative, audience, placement, bid, schedule). */
export const adsActivity = pgTable("ads_activity", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  accountId: text("account_id").notNull(),
  /** M1-2: `meta` | `google` (the same journal serves both cabinets). */
  platform: text("platform").notNull().default("meta"),
  externalId: text("external_id"),
  /** budget | creative | audience | placement | bid | schedule | status | other */
  category: text("category").notNull(),
  eventType: text("event_type").notNull(),
  objectType: text("object_type"),
  objectId: text("object_id"),
  objectName: text("object_name"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  occurredAt: ts("occurred_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ads_activity_ext_idx").on(t.accountId, t.externalId).where(sql`${t.externalId} is not null`), index("ads_activity_time_idx").on(t.occurredAt)]);

export const adsAnalysisRuns = pgTable("ads_analysis_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  periodFrom: date("period_from").notNull(),
  periodTo: date("period_to").notNull(),
  /** queued | running | done | failed | cancelled | manual */
  status: text("status").notNull().default("queued"),
  progress: integer("progress").notNull().default(0),
  /** Rules fallback facts + model observations/hypotheses (with comparison windows). */
  result: jsonb("result").$type<Record<string, unknown>>(),
  error: text("error"),
  aiRunId: uuid("ai_run_id"),
  labItemId: uuid("lab_item_id"),
  dedupeKey: text("dedupe_key"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
}, (t) => [uniqueIndex("ads_analysis_runs_dedupe_idx").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`)]);

export const adsLessons = pgTable("ads_lessons", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  rule: text("rule").notNull(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  /** candidate | active | archived */
  status: text("status").notNull().default("candidate"),
  approvalId: uuid("approval_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const adsBacktests = pgTable("ads_backtests", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  activityId: uuid("activity_id"),
  objectId: text("object_id"),
  beforeFrom: date("before_from").notNull(),
  beforeTo: date("before_to").notNull(),
  afterFrom: date("after_from").notNull(),
  afterTo: date("after_to").notNull(),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
  /** better | worse | unclear | too_little_data */
  verdict: text("verdict").notNull().default("unclear"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// ------------------------------------------------------------------ SEO (F)

export const seoAuditRuns = pgTable("seo_audit_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  url: text("url").notNull(),
  /** queued | running | done | failed | cancelled */
  status: text("status").notNull().default("queued"),
  progress: integer("progress").notNull().default(0),
  /** content-core `SeoAuditResult` (pages, findings, coverage). */
  result: jsonb("result").$type<Record<string, unknown>>(),
  /** content-core `Report` (score by category). */
  report: jsonb("report").$type<Record<string, unknown>>(),
  score: integer("score"),
  previousRunId: uuid("previous_run_id"),
  error: text("error"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
}, (t) => [index("seo_audit_runs_url_idx").on(t.url, t.createdAt)]);

// ------------------------------------------------------------------ remix (V, flag off), API tokens (deferred)

export const remixProjects = pgTable("remix_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  sourceUrl: text("source_url"),
  sourceAssetId: uuid("source_asset_id"),
  status: text("status").notNull().default("draft"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const remixVariants = pgTable("remix_variants", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull(),
  recipe: text("recipe").notNull(),
  assetId: uuid("asset_id"),
  status: text("status").notNull().default("draft"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("remix_variants_project_idx").on(t.projectId)]);

/** Personal API tokens for MCP (deferred). Only the sha256 hash is stored. */
export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  hint: text("hint"),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  lastUsedAt: ts("last_used_at"),
  expiresAt: ts("expires_at"),
  revokedAt: ts("revoked_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("api_tokens_hash_idx").on(t.tokenHash)]);

/** Every table of this file — for tests/setup-db.ts truncate and the migration check. */
export const CONTENT_FOUNDATION_TABLES = [
  "post_versions", "post_slide_signals", "design_lessons", "brand_fonts", "plan_runs", "knowledge_entries",
  "catalog_sources", "catalog_items", "product_research", "trend_cards", "manual_trends", "viral_videos",
  "library_tags", "post_tags", "post_favorites", "social_connections", "publication_deliveries",
  "ads_ad_daily", "ads_activity", "ads_analysis_runs", "ads_lessons", "ads_backtests", "seo_audit_runs",
  "remix_projects", "remix_variants", "api_tokens",
] as const;
