/**
 * M4 «Защита бюджета» (MARKETING-PLAN F, §5.5, §7 M4; migration `m4_protect`).
 *  - `ads_stats_hourly`: campaign × hour of the cabinet day (Meta `hourly_stats_aggregated_by_advertiser_time_zone`, Google `segments.hour`).
 *    Synced only while the protection is on; kept 14 days (M4-1).
 *  - `site_hits`: server log of landing visits (F.6, `11` §3.3). Before the signed LIA (Q-L2) ONLY gclid/gbraid/wbraid/fbclid/UTM/path/time
 *    are stored — no IP, no UA, no referrer. After it: the IP is encrypted (`ip_cipher`, 30 days; an incident holds it 90, an open claim
 *    180 days), next to it the /24 (/48 for IPv6) prefix and a salted hash for counting (90 days, then the row is deleted).
 *  - `ads_alerts`: one row per campaign and cabinet day (level attention / alarm / autopause), the signals S1…S10 with values, the human label.
 *  - `ads_protection_settings`: business row (`scope='business'`) + campaign rows (`scope='campaign'`): mode off / alert / propose / auto.
 *  - `ads_whitelists`: own IPs / subnets, campaigns «не трогать», periods of an expected spike, partner referrers.
 *  - `ads_ip_exclusions` (M4-5, critic P1-17): only /32 and /64, a term of 14–30 days, removal through «Решения».
 *  - `ads_stop_events` (M4-8): what the emergency stop paused, what was active before it, what the resume wizard brought back.
 */
import { pgTable, uuid, text, integer, real, jsonb, date, boolean, bigserial, smallint, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";
import type { AdPlatform } from "./ads2";

export const adsStatsHourly = pgTable("ads_stats_hourly", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  campaignExternalId: text("campaign_external_id").notNull(),
  business: businessEnum("business"),
  /** Day and hour in the time zone of the cabinet. */
  date: date("date").notNull(),
  hour: smallint("hour").notNull(),
  currency: text("currency").notNull().default("EUR"),
  spendCents: integer("spend_cents").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  conversions: real("conversions"),
  invalidClicks: integer("invalid_clicks"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_stats_hourly_key_idx").on(t.platform, t.campaignExternalId, t.date, t.hour),
  index("ads_stats_hourly_biz_idx").on(t.business, t.date),
]);
export type AdsStatsHourly = typeof adsStatsHourly.$inferSelect;

export type HitSource = "site" | "panel";
export const siteHits = pgTable("site_hits", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  business: businessEnum("business").notNull(),
  landingPageId: uuid("landing_page_id"),
  ts: ts("ts").notNull(),
  path: text("path").notNull().default("/"),
  /** AES-GCM of the full IP (only after the LIA); emptied after 30 days unless `hold_until`. */
  ipCipher: text("ip_cipher"),
  /** IPv4 /24 or IPv6 /48 (aggregates, `11` §3.3 п.2); never used for an exclusion. */
  ipPrefix: text("ip_prefix"),
  /** HMAC of the exact IP with the salt of the period (the salt rotates, the raw IP is not needed to count repeats). */
  ipHash: text("ip_hash"),
  ipVersion: smallint("ip_version"),
  uaFamily: text("ua_family"),
  isBotUa: boolean("is_bot_ua").notNull().default(false),
  referrerDomain: text("referrer_domain"),
  gclid: text("gclid"),
  gbraid: text("gbraid"),
  wbraid: text("wbraid"),
  fbclid: text("fbclid"),
  utm: jsonb("utm").$type<Record<string, string>>().notNull().default({}),
  geoCountry: text("geo_country"),
  geoRegion: text("geo_region"),
  /** Analytics consent of the visitor: only then `engaged_ms` (client event). */
  consent: boolean("consent").notNull().default(false),
  engagedMs: integer("engaged_ms"),
  leadEntityId: uuid("lead_entity_id"),
  /** Own IP / office subnet (whitelist): never counted by S2, never proposed for an exclusion. */
  whitelisted: boolean("whitelisted").notNull().default(false),
  /** Incident hold (suspicious cluster 90 days, open claim 180 days): the IP is kept until then. */
  holdUntil: ts("hold_until"),
  alertId: uuid("alert_id"),
  source: text("source").$type<HitSource>().notNull().default("site"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("site_hits_biz_idx").on(t.business, t.ts),
  index("site_hits_gclid_idx").on(t.gclid),
  index("site_hits_prefix_idx").on(t.ipPrefix, t.ts),
  index("site_hits_hash_idx").on(t.ipHash, t.ts),
]);
export type SiteHit = typeof siteHits.$inferSelect;

export type AlertLevel = "attention" | "alarm" | "autopause";
export type AlertKind = "fraud" | "pacing" | "delivery";
export type AlertStatus = "open" | "acked" | "resolved" | "ignored" | "false_positive" | "true_positive";
export type SignalCode = "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "S7" | "S8" | "S9" | "S10" | "S11";
export type SignalValue = { code: SignalCode; on: boolean; value: number | null; threshold: number | null; text: string; unavailable?: string };
export type AlertEvidence = {
  hours?: { label: string; clicks: number; spendCents: number }[];
  leads?: number; leadsScope?: "campaign" | "business" | "unknown";
  spendDayCents?: number; spend6hCents?: number; dailyBudgetCents?: number | null; cplTargetCents?: number | null; k?: number;
  dataUntil?: string; reasons?: string[]; watch?: string | null; ips?: { hash: string; clicks: number; masked: string }[];
  pacing?: { code: string; text: string }[]; exempt?: string | null;
};
export const adsAlerts = pgTable("ads_alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull().default(""),
  objectExternalId: text("object_external_id").notNull(),
  objectName: text("object_name").notNull().default(""),
  kind: text("kind").$type<AlertKind>().notNull().default("fraud"),
  level: text("level").$type<AlertLevel>().notNull(),
  signals: jsonb("signals").$type<SignalValue[]>().notNull().default([]),
  evidence: jsonb("evidence").$type<AlertEvidence>().notNull().default({}),
  windowFrom: ts("window_from").notNull(),
  windowTo: ts("window_to").notNull(),
  status: text("status").$type<AlertStatus>().notNull().default("open"),
  /** What the effective mode of the campaign was (alert / propose / auto) and what was done (none / notify / propose / autopause). */
  mode: text("mode").notNull().default("alert"),
  outcome: text("outcome").notNull().default("notify"),
  calibrating: boolean("calibrating").notNull().default(false),
  lossEstimateCents: integer("loss_estimate_cents"),
  actionId: uuid("action_id"),
  approvalId: uuid("approval_id"),
  dedupeKey: text("dedupe_key").notNull(),
  notifiedAt: ts("notified_at"),
  notifiedLevel: text("notified_level").$type<AlertLevel>(),
  reminderAt: ts("reminder_at"),
  snoozedUntil: ts("snoozed_until"),
  label: text("label").$type<"true" | "false" | "unknown">(),
  labeledBy: uuid("labeled_by"),
  labeledAt: ts("labeled_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_alerts_dedupe_idx").on(t.dedupeKey),
  index("ads_alerts_biz_idx").on(t.business, t.createdAt),
  index("ads_alerts_status_idx").on(t.status, t.level),
]);
export type AdsAlert = typeof adsAlerts.$inferSelect;

export type ProtectMode = "off" | "alert" | "propose" | "auto";
export const adsProtectionSettings = pgTable("ads_protection_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  scope: text("scope").$type<"business" | "campaign">().notNull(),
  platform: text("platform").notNull().default(""),
  objectExternalId: text("object_external_id").notNull().default(""),
  mode: text("mode").$type<ProtectMode>().notNull().default("alert"),
  thresholds: jsonb("thresholds").$type<Record<string, number>>().notNull().default({}),
  autopauseHours: integer("autopause_hours").notNull().default(4),
  confirmWithinHours: integer("confirm_within_hours").notNull().default(12),
  maxPerDay: integer("max_per_day").notNull().default(1),
  maxPerWeek: integer("max_per_week").notNull().default(3),
  maxPerBusinessDay: integer("max_per_business_day").notNull().default(2),
  calibrationUntil: ts("calibration_until"),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ads_protection_settings_key_idx").on(t.business, t.scope, t.platform, t.objectExternalId)]);
export type AdsProtectionSettings = typeof adsProtectionSettings.$inferSelect;

export type WhitelistKind = "ip" | "cidr" | "campaign" | "period" | "referrer";
export const adsWhitelists = pgTable("ads_whitelists", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  kind: text("kind").$type<WhitelistKind>().notNull(),
  value: text("value").notNull().default(""),
  validFrom: ts("valid_from"),
  validTo: ts("valid_to"),
  note: text("note").notNull().default(""),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("ads_whitelists_biz_idx").on(t.business, t.kind)]);
export type AdsWhitelist = typeof adsWhitelists.$inferSelect;

export type IpExclusionStatus = "proposed" | "active" | "removal_proposed" | "removed" | "rejected" | "failed";
export const adsIpExclusions = pgTable("ads_ip_exclusions", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  platform: text("platform").$type<AdPlatform>().notNull().default("google"),
  accountId: text("account_id").notNull(),
  campaignExternalId: text("campaign_external_id").notNull(),
  /** `a.b.c.d/32` or `xxxx:…::/64` — nothing wider, ever. */
  cidr: text("cidr").notNull(),
  ipVersion: smallint("ip_version").notNull(),
  ipHash: text("ip_hash"),
  status: text("status").$type<IpExclusionStatus>().notNull().default("proposed"),
  alertId: uuid("alert_id"),
  approvalId: uuid("approval_id"),
  actionId: uuid("action_id"),
  removalApprovalId: uuid("removal_approval_id"),
  removalActionId: uuid("removal_action_id"),
  criterionResource: text("criterion_resource"),
  ttlDays: integer("ttl_days").notNull().default(21),
  expiresAt: ts("expires_at").notNull(),
  clicksBefore: integer("clicks_before").notNull().default(0),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  activatedAt: ts("activated_at"),
  removedAt: ts("removed_at"),
}, (t) => [index("ads_ip_exclusions_campaign_idx").on(t.platform, t.campaignExternalId, t.status), index("ads_ip_exclusions_exp_idx").on(t.status, t.expiresAt)]);
export type AdsIpExclusion = typeof adsIpExclusions.$inferSelect;

export type StopCampaign = { objectId: string; platform: AdPlatform; externalId: string; name: string; business: string | null; status: string | null; dailyCents: number | null };
export type StopResult = { status: "ok" | "failed" | "unknown" | "cancelled" | "skipped"; message: string; actionId?: string | null };
export const adsStopEvents = pgTable("ads_stop_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Businesses (and `_unassigned`) the stop covers. */
  scopes: jsonb("scopes").$type<string[]>().notNull(),
  reason: text("reason").notNull(),
  pauseAll: boolean("pause_all").notNull().default(false),
  setBy: uuid("set_by"),
  setAt: ts("set_at").notNull().defaultNow(),
  activeBefore: jsonb("active_before").$type<StopCampaign[]>().notNull().default([]),
  results: jsonb("results").$type<Record<string, StopResult>>().notNull().default({}),
  releasedAt: ts("released_at"),
  releasedBy: uuid("released_by"),
  resumeResults: jsonb("resume_results").$type<Record<string, StopResult>>().notNull().default({}),
}, (t) => [index("ads_stop_events_set_idx").on(t.setAt)]);
export type AdsStopEvent = typeof adsStopEvents.$inferSelect;

export const ADS_PROTECT_TABLES = ["ads_stats_hourly", "site_hits", "ads_alerts", "ads_protection_settings", "ads_whitelists", "ads_ip_exclusions", "ads_stop_events"] as const;
