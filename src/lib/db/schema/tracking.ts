/**
 * End-to-end attribution and conversion return (migration `m6_tracking`, MARKETING-PLAN §5.7 / G, packages M6-1…M6-8; `08` §7.1, `11` §4.3).
 *
 *  tracking_sites          a site / entry point of a business: public `site_key`, allowed origins (CORS), GTM, CMP. Inactive until the owner switches it on.
 *  touchpoints             append-only touches WITHOUT personal data: UTM, platform ids, click ids (only with consent), consent snapshot, `ip_enc`
 *                          (encrypted, ≤ 7 days, for CAPI only). `ref_code` = the neutral code of a WhatsApp / Telegram button (`[ref:ABCD]`).
 *  visitor_links           visitor ↔ contact (form, wa_ref, tg_start). Erased with the contact.
 *  lead_attribution        one row per lead: method / confidence of the source (deterministic > click_id > utm > referrer > self_reported > inferred > unknown),
 *                          first / last paid touch, «Откуда узнали?», spam. The stages (booking, measure, order, payment) inherit it by contact.
 *  meta_leads              Meta Lead Ads: `leadgen_id` with ad / adset / campaign / form ids; field NAMES only (values live in the CRM contact).
 *  conversion_events       the outbox of conversions (uniq kind+source_ref, stable `event_id`). No personal data: it is read from the contact at send time.
 *  conversion_deliveries   one delivery per event and destination: queued / sending / sent / rejected / skipped_consent / expired / unknown / blocked_sensitive.
 *                          `unknown` (the network gave no answer after the request left) is NEVER retried automatically.
 *  conversion_destinations Meta dataset / Google Ads account per business with the action ids; mode off → test → live; secret in `integration_credentials`.
 *  ads_ad_daily_actions    platform conversions by attribution window (1d_click / 7d_click / 28d_click / 1d_view / 1d_ev / default).
 *  ads_spend_recon         spend reconciliation R1–R6.
 *  call_events             calls: hashed caller, number label, mandatory manual source; recording is never on.
 *  ad_creative_drafts      M6-8: ad copy prepared from the studio «для объявления»; never sent to a cabinet (copied by hand).
 *
 * `site_hits` (budget protection, M4) is NOT here: another legal basis (security interest, no cookie, no visitor id).
 * Retention (`11` §4.3 п.11, §9.2 п.5; `08` §7.1): ip_enc 7 days, touchpoints 13 months, conversion journal 24 months, calls 13 months (`tracking.prune`).
 */
import { pgTable, uuid, text, integer, jsonb, date, boolean, real, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type TrackingSiteKind = "site" | "altegio" | "panel_public";
export const trackingSites = pgTable("tracking_sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  kind: text("kind").$type<TrackingSiteKind>().notNull().default("site"),
  domain: text("domain").notNull(),
  /** Public key of the tag (not a secret: it only names the site; the origin check and the rate limits protect the endpoints). */
  siteKey: text("site_key").notNull(),
  /** Exact origins (`https://polar-recovery-club.com`) allowed by CORS. */
  allowedOrigins: jsonb("allowed_origins").$type<string[]>().notNull().default([]),
  gtmContainerId: text("gtm_container_id"),
  cmpVendor: text("cmp_vendor"),
  /** Off until the owner switches it on (after the legal package). An inactive site gets 403 on /api/t/*. */
  active: boolean("active").notNull().default(false),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("tracking_sites_key_idx").on(t.siteKey), uniqueIndex("tracking_sites_domain_idx").on(t.business, t.domain)]);
export type TrackingSite = typeof trackingSites.$inferSelect;

export type TouchKind = "web" | "booking_click" | "phone_click" | "wa_click" | "tg_click" | "form" | "ctwa" | "ig_dm" | "meta_lead" | "call" | "manual" | "book";
export type TouchPlatform = "meta" | "google" | "organic" | "direct" | "other";
export type ClickIds = Partial<Record<"gclid" | "gbraid" | "wbraid" | "fbclid" | "fbc" | "fbp" | "ctwa_clid" | "leadgen_id" | "ig_sid", string>>;
export type ConsentSnapshot = { ad_storage?: "granted" | "denied"; analytics_storage?: "granted" | "denied"; ad_user_data?: "granted" | "denied"; ad_personalization?: "granted" | "denied"; cmp_version?: string; at?: string };

export const touchpoints = pgTable("touchpoints", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  siteId: uuid("site_id"),
  /** Random id from the `gp_vid` cookie (set by the tag only after consent); null without consent. */
  visitorId: uuid("visitor_id"),
  /** Messengers / Lead Ads: the contact is known at once (no visitor). */
  contactId: uuid("contact_id"),
  occurredAt: ts("occurred_at").notNull().defaultNow(),
  kind: text("kind").$type<TouchKind>().notNull(),
  /** Path without query (no personal data in URLs). */
  landingPath: text("landing_path"),
  referrerHost: text("referrer_host"),
  utmSource: text("utm_source"), utmMedium: text("utm_medium"), utmCampaign: text("utm_campaign"), utmContent: text("utm_content"), utmTerm: text("utm_term"), utmId: text("utm_id"),
  platform: text("platform").$type<TouchPlatform>().notNull().default("direct"),
  campaignId: text("campaign_id"), adsetId: text("adset_id"), adId: text("ad_id"),
  clickIds: jsonb("click_ids").$type<ClickIds>().notNull().default({}),
  /** The campaign name follows the convention `{biz}_{plat}_{goal}_{geo}_{lang}_{offer}_{yymm}` (`08` §2.1). */
  namingOk: boolean("naming_ok"),
  consentSnapshot: jsonb("consent_snapshot").$type<ConsentSnapshot>().notNull().default({}),
  /** encrypt(ip) — only with ad_user_data consent, only for CAPI, deleted after 7 days. */
  ipEnc: text("ip_enc"),
  uaHash: text("ua_hash"),
  /** Neutral code of a WhatsApp / Telegram button (`[ref:ABCD]`, `/start ABCD`), unique. */
  refCode: text("ref_code"),
  /** The browser event id (Pixel `eventID` = CAPI `event_id`). */
  eventId: text("event_id"),
  /** Idempotency of webhooks: one touch per message / lead. */
  dedupeKey: text("dedupe_key"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("touchpoints_visitor_idx").on(t.visitorId, t.occurredAt),
  index("touchpoints_contact_idx").on(t.contactId, t.occurredAt),
  index("touchpoints_biz_idx").on(t.business, t.occurredAt),
  uniqueIndex("touchpoints_ref_idx").on(t.refCode),
  uniqueIndex("touchpoints_dedupe_idx").on(t.dedupeKey),
]);
export type Touchpoint = typeof touchpoints.$inferSelect;

export type VisitorLinkVia = "form" | "wa_ref" | "tg_start" | "email_hidden";
export const visitorLinks = pgTable("visitor_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  visitorId: uuid("visitor_id").notNull(),
  contactId: uuid("contact_id").notNull(),
  via: text("via").$type<VisitorLinkVia>().notNull(),
  linkedAt: ts("linked_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("visitor_links_key_idx").on(t.visitorId, t.contactId), index("visitor_links_contact_idx").on(t.contactId)]);

export type LeadKind = "form" | "book" | "wa" | "ig_dm" | "tg" | "call" | "altegio" | "meta_lead" | "manual";
export type AttributionMethod = "leadgen" | "ctwa_ad" | "ig_ctd_ad" | "click_id" | "utm" | "referrer" | "self_reported" | "inferred" | "unknown";
export type AttributionConfidence = "deterministic" | "high" | "medium" | "low" | "self" | "none";
export const leadAttribution = pgTable("lead_attribution", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  contactId: uuid("contact_id").notNull(),
  dealId: uuid("deal_id"),
  orderId: uuid("order_id"),
  bookingId: text("booking_id"),
  leadKind: text("lead_kind").$type<LeadKind>().notNull(),
  /** The lead's own idempotency key: `deal:<id>`, `t_lead:<touch>`, `call:<id>`, `booking:<id>`. */
  sourceRef: text("source_ref").notNull(),
  /** Event id of the lead (Pixel `eventID` = CAPI `event_id` = Google `transactionId`). */
  leadEventId: uuid("lead_event_id").notNull().defaultRandom(),
  leadAt: ts("lead_at").notNull(),
  firstTouchId: uuid("first_touch_id"),
  lastTouchId: uuid("last_touch_id"),
  platform: text("platform").$type<TouchPlatform | "unknown">().notNull().default("unknown"),
  campaignId: text("campaign_id"), adsetId: text("adset_id"), adId: text("ad_id"),
  method: text("method").$type<AttributionMethod>().notNull().default("unknown"),
  confidence: text("confidence").$type<AttributionConfidence>().notNull().default("none"),
  lookbackDays: integer("lookback_days").notNull().default(14),
  unattributedReason: text("unattributed_reason"),
  /** «Откуда узнали?» (key of HOW_FOUND_CHIPS); mandatory for a manual lead / call. */
  selfReportedSource: text("self_reported_source"),
  modelVersion: integer("model_version").notNull().default(1),
  spam: boolean("spam").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("lead_attribution_ref_idx").on(t.sourceRef),
  index("lead_attribution_biz_idx").on(t.business, t.leadAt),
  index("lead_attribution_contact_idx").on(t.contactId, t.leadAt),
]);
export type LeadAttribution = typeof leadAttribution.$inferSelect;

export const metaLeads = pgTable("meta_leads", {
  leadgenId: text("leadgen_id").primaryKey(),
  business: businessEnum("business"),
  pageId: text("page_id"), formId: text("form_id"), adId: text("ad_id"), adsetId: text("adset_id"), campaignId: text("campaign_id"),
  adName: text("ad_name"), adsetName: text("adset_name"), campaignName: text("campaign_name"),
  createdTime: ts("created_time"),
  contactId: uuid("contact_id"), dealId: uuid("deal_id"),
  /** Names of the form fields only (`full_name`, `phone_number`…): the values go to the CRM contact, never here. */
  fieldNames: jsonb("field_names").$type<string[]>().notNull().default([]),
  /** received → enriched (ids from the Graph API) | unrouted (unknown page). */
  status: text("status").$type<"received" | "enriched" | "unrouted">().notNull().default("received"),
  receivedAt: ts("received_at").notNull().defaultNow(),
  enrichedAt: ts("enriched_at"),
}, (t) => [index("meta_leads_biz_idx").on(t.business, t.receivedAt), index("meta_leads_contact_idx").on(t.contactId)]);
export type MetaLead = typeof metaLeads.$inferSelect;

export type ConversionKind = "lead" | "qualified" | "booked" | "attended" | "order" | "paid";
export const conversionEvents = pgTable("conversion_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  contactId: uuid("contact_id"),
  leadAttributionId: uuid("lead_attribution_id"),
  kind: text("kind").$type<ConversionKind>().notNull(),
  /** `lead:<attribution>`, `booking:<id>`, `order:<id>`, `payment:<id>`, `deal:<id>`. */
  sourceRef: text("source_ref").notNull(),
  occurredAt: ts("occurred_at").notNull(),
  valueCents: integer("value_cents"),
  currency: text("currency").notNull().default("EUR"),
  /** Stable: the lead's `lead_event_id` for `lead`, otherwise a hash of kind + source_ref. Also the Google `transactionId`. */
  eventId: text("event_id").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("conversion_events_key_idx").on(t.kind, t.sourceRef), index("conversion_events_biz_idx").on(t.business, t.occurredAt), index("conversion_events_contact_idx").on(t.contactId)]);
export type ConversionEvent = typeof conversionEvents.$inferSelect;

export type ConversionDestinationKind = "meta_capi" | "meta_capi_msg" | "google_dm";
export type ConversionDeliveryStatus = "queued" | "sending" | "sent" | "rejected" | "skipped_consent" | "expired" | "unknown" | "blocked_sensitive";
export const conversionDeliveries = pgTable("conversion_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversionEventId: uuid("conversion_event_id").notNull(),
  destinationId: uuid("destination_id").notNull(),
  destination: text("destination").$type<ConversionDestinationKind>().notNull(),
  /** 0 = the event, 1.. = Google corrections with the same `transactionId`. */
  seq: integer("seq").notNull().default(0),
  status: text("status").$type<ConversionDeliveryStatus>().notNull().default("queued"),
  /** Why skipped / expired / blocked / rejected (no personal data). */
  reason: text("reason"),
  /** Our idempotency key of the batch request (Meta does not dedupe two server events reliably). */
  requestKey: text("request_key"),
  attempts: integer("attempts").notNull().default(0),
  /** Not before (anti-spam hold of a lead, «клик ещё не обработан» retry). */
  nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
  requestId: text("request_id"),
  /** Redacted answer (counts, warnings): never the request body. */
  response: jsonb("response").$type<Record<string, unknown>>(),
  error: text("error"),
  validateOnly: boolean("validate_only").notNull().default(false),
  /** Value of a correction (Google), cents. */
  valueCents: integer("value_cents"),
  sentAt: ts("sent_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("conversion_deliveries_key_idx").on(t.conversionEventId, t.destinationId, t.seq),
  index("conversion_deliveries_due_idx").on(t.destinationId, t.status, t.nextAttemptAt),
]);
export type ConversionDelivery = typeof conversionDeliveries.$inferSelect;

export type DestinationMode = "off" | "test" | "live";
/** Meta: `actions` = event names per kind (`{lead:"Lead", booked:"Schedule", attended:"Purchase"}`), `config` = { waba_id?, ig_account_id? }.
 *  Google: `externalAccountId` = 10-digit customer id (operating), `loginAccountId`, `actions` = conversion action id per kind (UPLOAD_CLICKS). */
export const conversionDestinations = pgTable("conversion_destinations", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  platform: text("platform").$type<"meta" | "google">().notNull(),
  externalAccountId: text("external_account_id").notNull(),
  loginAccountId: text("login_account_id"),
  actions: jsonb("actions").$type<Record<string, string>>().notNull().default({}),
  config: jsonb("config").$type<Record<string, string>>().notNull().default({}),
  /** off: nothing is queued; test: Meta `test_event_code` / Google `validateOnly`; live: real. Live needs the owner's step-up. */
  mode: text("mode").$type<DestinationMode>().notNull().default("off"),
  testEventCode: text("test_event_code"),
  credentialId: uuid("credential_id"),
  /** When test mode started: live is refused for 14 days (`13` P1-19 / §9.4 п.9). */
  testSince: ts("test_since"),
  updatedBy: uuid("updated_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("conversion_destinations_key_idx").on(t.business, t.platform)]);
export type ConversionDestination = typeof conversionDestinations.$inferSelect;

export type AttributionWindow = "1d_click" | "7d_click" | "28d_click" | "1d_view" | "1d_ev" | "default";
export const adsAdDailyActions = pgTable("ads_ad_daily_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<"meta" | "google">().notNull(),
  business: businessEnum("business"),
  campaignId: text("campaign_id"),
  adId: text("ad_id").notNull(),
  date: date("date").notNull(),
  actionType: text("action_type").notNull(),
  window: text("window").$type<AttributionWindow>().notNull(),
  count: real("count").notNull().default(0),
  valueCents: integer("value_cents").notNull().default(0),
}, (t) => [uniqueIndex("ads_ad_daily_actions_key_idx").on(t.platform, t.adId, t.date, t.actionType, t.window), index("ads_ad_daily_actions_biz_idx").on(t.business, t.date)]);

export type ReconCheck = "R1" | "R2" | "R3" | "R4" | "R5" | "R6";
export const adsSpendRecon = pgTable("ads_spend_recon", {
  id: uuid("id").primaryKey().defaultRandom(),
  date: date("date").notNull(),
  business: businessEnum("business"),
  platform: text("platform").notNull(),
  accountId: text("account_id").notNull().default(""),
  check: text("check").$type<ReconCheck>().notNull(),
  aCents: integer("a_cents"), bCents: integer("b_cents"),
  diffPct: real("diff_pct"),
  status: text("status").$type<"ok" | "warn" | "fail" | "info">().notNull(),
  note: text("note").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ads_spend_recon_key_idx").on(t.date, t.platform, t.accountId, t.check)]);

export const callEvents = pgTable("call_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  startedAt: ts("started_at").notNull(),
  durationSec: integer("duration_sec"),
  /** hashPersonal(normalized phone): no raw number here. */
  callerHash: text("caller_hash"),
  /** Static number label (`site`, `google_ads`, `meta_ads`, `gbp`) when the owner set numbers per source. */
  numberLabel: text("number_label"),
  touchId: uuid("touch_id"),
  contactId: uuid("contact_id"),
  /** «Откуда узнали?» — mandatory. */
  sourceManual: text("source_manual").notNull(),
  /** Calls are never recorded. */
  recording: text("recording").$type<"none">().notNull().default("none"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("call_events_biz_idx").on(t.business, t.startedAt), index("call_events_contact_idx").on(t.contactId)]);

export const adCreativeDrafts = pgTable("ad_creative_drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  postId: uuid("post_id"),
  platform: text("platform").$type<"meta" | "google">().notNull().default("meta"),
  language: text("language").notNull().default("lv"),
  headline: text("headline").notNull().default(""),
  primaryText: text("primary_text").notNull().default(""),
  cta: text("cta").notNull().default(""),
  /** Landing URL with the UTM template of `08` §2.1 (no personal data). */
  landingUrl: text("landing_url").notNull().default(""),
  campaignName: text("campaign_name").notNull().default(""),
  materialIds: jsonb("material_ids").$type<string[]>().notNull().default([]),
  /** Linter result at the last save (block / warn / info), `11` §5.4. */
  lint: jsonb("lint").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<"draft" | "ready" | "archived">().notNull().default("draft"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("ad_creative_drafts_biz_idx").on(t.business, t.status, t.updatedAt)]);
export type AdCreativeDraft = typeof adCreativeDrafts.$inferSelect;

/** Tables of this migration (truncate list of the tests, erasure audit). */
export const TRACKING_TABLES = [
  "tracking_sites", "touchpoints", "visitor_links", "lead_attribution", "meta_leads", "conversion_events", "conversion_deliveries",
  "conversion_destinations", "ads_ad_daily_actions", "ads_spend_recon", "call_events", "ad_creative_drafts",
] as const;
