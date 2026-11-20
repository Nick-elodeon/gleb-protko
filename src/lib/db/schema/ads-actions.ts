/**
 * M3 «Действия через Решения» (MARKETING-PLAN §5.5, §5.8а, §7 M3; migration `m3_actions`).
 *  - `ads_actions`: ONE row per mutation of an ad cabinet (pause / resume / budget / negative / keyword pause / revert). Created `queued`
 *    when a decision is prepared, `sent` in its own transaction right before the call (critic P1-2), then `ok` / `failed` / `unknown`
 *    (no answer: never retried by itself) / `cancelled`. `request_key` is unique: a double click or a second worker cannot send twice.
 *    Immutable request fields are chained (`prev_hash` → `hash`, M3-10): a row changed by hand is found by the nightly check.
 *  - `ads_intended_state` (M3-11, critic P1-1): what a human / the kill switch / the protection wants of an object, with ONE term
 *    (`revert_at` = confirmation window). Priority human > stop > protect; an automatic return happens only when nothing later
 *    happened on the object or its parents and the stop is off.
 *  - `marketing_weekly_reports` (M3-5), `ad_material_matches` (M3-6), `creative_concepts` / `creative_tags` / `ad_creative_links` (M3-8).
 */
import { pgTable, uuid, text, integer, jsonb, date, boolean, bigserial, uniqueIndex, index, real } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";
import type { AdPlatform } from "./ads2";

export const ADS_ACTION_KINDS = ["pause", "resume", "budget", "negative_add", "keyword_pause", "revert", "ip_exclude", "schedule"] as const;
export type AdsActionKind = (typeof ADS_ACTION_KINDS)[number];
export const ADS_ACTION_STATUSES = ["queued", "sent", "ok", "failed", "unknown", "reverted", "cancelled"] as const;
export type AdsActionStatus = (typeof ADS_ACTION_STATUSES)[number];
export type AdsActionInitiator = "user" | "autopilot" | "protect" | "stop" | "system" | "ai";

/** State of an object as far as an action is concerned (what we change and what we compare after a re-read). */
export type AdsObjectState = {
  status?: string | null;
  budgetDailyCents?: number | null;
  /** negative keyword / keyword text, match type, level of the list */
  text?: string;
  matchType?: string;
  level?: string;
};

/** Result of «Проверка эффекта» (M3-4). */
export type VerifyResult = {
  at: string; days: 3 | 7; metric: string; verdict: "better" | "worse" | "unclear" | "too_little_data";
  before: Record<string, number>; after: Record<string, number>; window: { before: [string, string]; after: [string, string] }; note: string;
};

export const adsActions = pgTable("ads_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Order of the hash chain (M3-10). */
  seq: bigserial("seq", { mode: "number" }).notNull(),
  business: businessEnum("business"),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  kind: text("kind").$type<AdsActionKind>().notNull(),
  targetLevel: text("target_level").notNull(),
  targetExternalId: text("target_external_id").notNull(),
  /** `ads_objects.id` (null for a negative keyword list item). */
  objectId: uuid("object_id"),
  campaignExternalId: text("campaign_external_id"),
  before: jsonb("before").$type<AdsObjectState>().notNull().default({}),
  after: jsonb("after").$type<AdsObjectState>().notNull().default({}),
  fingerprintBefore: text("fingerprint_before"),
  fingerprintAfter: text("fingerprint_after"),
  requestKey: text("request_key").notNull(),
  requestHash: text("request_hash").notNull(),
  approvalId: uuid("approval_id"),
  cardId: uuid("card_id"),
  intentId: uuid("intent_id"),
  initiator: text("initiator").$type<AdsActionInitiator>().notNull().default("user"),
  /** 0025: ai_proposals.id, из которого выросло действие (null — человек или защита). */
  proposalId: uuid("proposal_id"),
  requestedBy: uuid("requested_by"),
  decidedBy: uuid("decided_by"),
  status: text("status").$type<AdsActionStatus>().notNull().default("queued"),
  errorRedacted: text("error_redacted"),
  revertOf: uuid("revert_of"),
  revertAt: ts("revert_at"),
  platformRequestId: text("platform_request_id"),
  /** How many times the platform was called: never more than 1 (no automatic repeat of a money action). */
  attempts: integer("attempts").notNull().default(0),
  /** Executed on a test cabinet / test campaign (M3-13). */
  isTest: boolean("is_test").notNull().default(false),
  /** Who suggested it: AI model and prompt version, if any (M3-10). */
  model: text("model"),
  promptVersion: text("prompt_version"),
  sentAt: ts("sent_at"),
  executedAt: ts("executed_at"),
  reconciledAt: ts("reconciled_at"),
  verify3d: jsonb("verify_3d").$type<VerifyResult>(),
  verify7d: jsonb("verify_7d").$type<VerifyResult>(),
  prevHash: text("prev_hash").notNull().default(""),
  hash: text("hash").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_actions_request_key_idx").on(t.requestKey),
  uniqueIndex("ads_actions_seq_idx").on(t.seq),
  index("ads_actions_biz_idx").on(t.business, t.createdAt),
  index("ads_actions_status_idx").on(t.status, t.revertAt),
  index("ads_actions_target_idx").on(t.platform, t.targetExternalId, t.createdAt),
  index("ads_actions_approval_idx").on(t.approvalId),
]);
export type AdsAction = typeof adsActions.$inferSelect;

export type IntentSource = "human" | "stop" | "protect";
export type IntentState = "active" | "done" | "cancelled" | "superseded" | "asked";
export const adsIntendedState = pgTable("ads_intended_state", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  targetLevel: text("target_level").notNull(),
  targetExternalId: text("target_external_id").notNull(),
  campaignExternalId: text("campaign_external_id"),
  desired: jsonb("desired").$type<AdsObjectState>().notNull(),
  source: text("source").$type<IntentSource>().notNull(),
  /** human 3 > stop 2 > protect 1 */
  priority: integer("priority").notNull(),
  actionId: uuid("action_id"),
  /** Fingerprint right after our change: a different one at return time = somebody changed it outside the panel. */
  fingerprintAfter: text("fingerprint_after"),
  /** What to come back to at `revert_at` (null: the state stays). */
  revertTo: jsonb("revert_to").$type<AdsObjectState>(),
  revertAt: ts("revert_at"),
  state: text("state").$type<IntentState>().notNull().default("active"),
  reason: text("reason").notNull().default(""),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  closedAt: ts("closed_at"),
}, (t) => [
  index("ads_intended_target_idx").on(t.platform, t.targetExternalId, t.state),
  index("ads_intended_revert_idx").on(t.state, t.revertAt),
]);
export type AdsIntendedState = typeof adsIntendedState.$inferSelect;

/** M3-5: the weekly report per business (facts always, text from AI or the template). */
export const marketingWeeklyReports = pgTable("marketing_weekly_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  weekStart: date("week_start").notNull(),
  facts: jsonb("facts").$type<{ id: string; label: string; value: number | string; unit: string }[]>().notNull(),
  text: text("text").notNull(),
  mode: text("mode").$type<"ai" | "template">().notNull(),
  aiRunId: uuid("ai_run_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("marketing_weekly_reports_key_idx").on(t.business, t.weekStart)]);

/** M3-6: «вероятное совпадение» of an ad thumbnail with a pool material; a person confirms. */
export const adMaterialMatches = pgTable("ad_material_matches", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  platform: text("platform").$type<AdPlatform>().notNull(),
  adExternalId: text("ad_external_id").notNull(),
  materialId: uuid("material_id").notNull(),
  method: text("method").$type<"sha256" | "dhash">().notNull(),
  /** Hamming distance for dhash (0 for sha256). */
  distance: integer("distance").notNull().default(0),
  status: text("status").$type<"proposed" | "confirmed" | "rejected">().notNull().default("proposed"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ad_material_matches_key_idx").on(t.platform, t.adExternalId, t.materialId), index("ad_material_matches_biz_idx").on(t.business, t.status)]);

// ------------------------------------------------------------------ M3-8: creative tags (09 §5.5)

export const creativeConcepts = pgTable("creative_concepts", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  angle: text("angle").notNull(),
  hookType: text("hook_type"),
  character: text("character"),
  parentId: uuid("parent_id"),
  variantChanged: text("variant_changed"),
  name: text("name").notNull().default(""),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("creative_concepts_biz_idx").on(t.business, t.angle)]);

export type CreativeLinkSource = "studio" | "manual" | "name_parse" | "hash_match";
export const adCreativeLinks = pgTable("ad_creative_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  platform: text("platform").$type<AdPlatform>().notNull(),
  adExternalId: text("ad_external_id").notNull(),
  conceptId: uuid("concept_id"),
  postId: uuid("post_id"),
  materialIds: jsonb("material_ids").$type<string[]>().notNull().default([]),
  linkSource: text("link_source").$type<CreativeLinkSource>().notNull(),
  confirmedBy: uuid("confirmed_by"),
  confirmedAt: ts("confirmed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ad_creative_links_key_idx").on(t.platform, t.adExternalId)]);

/** 14 fields of `09` §5.5 (the 8 starting ones are filled first). One row per ad link (or per concept). */
export const creativeTags = pgTable("creative_tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  conceptId: uuid("concept_id"),
  adCreativeLinkId: uuid("ad_creative_link_id"),
  business: businessEnum("business").notNull(),
  angle: text("angle"),
  format: text("format"),
  lengthBucket: text("length_bucket"),
  hookType: text("hook_type"),
  hookText: text("hook_text"),
  hookFrame: text("hook_frame"),
  character: text("character"),
  langText: text("lang_text"),
  langAudio: text("lang_audio"),
  langCaption: text("lang_caption"),
  audio: text("audio"),
  offer: text("offer"),
  cta: text("cta"),
  setting: text("setting"),
  season: text("season"),
  version: text("version"),
  risk: text("risk").$type<"low" | "med" | "high">(),
  aiMarked: boolean("ai_marked").notNull().default(false),
  setBy: text("set_by").$type<"ai" | "human" | "name">().notNull().default("name"),
  confidence: real("confidence"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("creative_tags_link_idx").on(t.adCreativeLinkId), index("creative_tags_biz_idx").on(t.business, t.angle)]);

export const ADS_ACTIONS_TABLES = [
  "ads_actions", "ads_intended_state", "marketing_weekly_reports", "ad_material_matches", "creative_concepts", "ad_creative_links", "creative_tags",
] as const;
