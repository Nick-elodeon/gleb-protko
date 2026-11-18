/**
 * M1 «Обзор и карточки» (migration `m1_cards`): rule cards (M1-5), money screen helpers (M1-8), claims linter acknowledgements (M1-9),
 * Telegram notification preferences (M1-10). Everything here has a `business` (null = «не распределено», owner only).
 */
import { pgTable, uuid, text, integer, real, jsonb, date, boolean, uniqueIndex, index, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

// ------------------------------------------------------------------ M1-5: cards of the rule engine (MARKETING-PLAN §5.5, H.3)

export type CardStatus = "queued" | "active" | "snoozed" | "prepared" | "applied" | "dismissed" | "expired";
export type CardConfidence = "low" | "medium" | "high";
export type CardUrgency = "urgent" | "normal";
export type CardSource = "rule" | "meta_rec" | "google_rec" | "competitor" | "protect";

/** Evidence: the numbers behind a card, with their volume («потрачено 42 €, 0 записей, 180 кликов»). */
export type CardEvidence = {
  window: { from: string; to: string };
  facts: { key: string; label: string; value: number | string; unit?: "cents" | "count" | "pct" | "ratio" | "text"; /** shown only to roles that see money */ money?: boolean }[];
  /** 14-day series for the mini chart. */
  series?: { day: string; spendCents: number; leads: number }[];
  /** «Данных достаточно» (enough) / «мало» (low): below the rule minimum no card exists at all, this is for display. */
  sufficiency: "enough" | "preliminary";
};
export type CardProposal = {
  /** Verb-first button/headline text, e.g. «Выключить кампанию». */
  action: string;
  /** What the human does; there are no actions in the cabinet yet (M3). */
  kind: "pause" | "budget" | "creative" | "tracking" | "check" | "info";
  /** `money`: the card is about spend (hidden from roles without `ads.read`); `creative`: content topic, SMM may see it without numbers in €. */
  topic?: "money" | "creative";
  /** Plain-language risk («может сбросить обучение»). */
  risk?: string;
  assumptions?: string[];
};

export const marketingCards = pgTable("marketing_cards", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  ruleKey: text("rule_key").notNull(),
  source: text("source").$type<CardSource>().notNull().default("rule"),
  objectPlatform: text("object_platform").notNull().default("meta"),
  objectExternalId: text("object_external_id").notNull().default(""),
  objectName: text("object_name").notNull().default(""),
  title: text("title").notNull(),
  /** One plain sentence: what we see. */
  observation: text("observation").notNull().default(""),
  evidence: jsonb("evidence").$type<CardEvidence>().notNull(),
  proposal: jsonb("proposal").$type<CardProposal>().notNull(),
  moneyEffectLowCents: integer("money_effect_low_cents"),
  moneyEffectHighCents: integer("money_effect_high_cents"),
  confidence: text("confidence").$type<CardConfidence>().notNull().default("medium"),
  urgency: text("urgency").$type<CardUrgency>().notNull().default("normal"),
  priorityScore: real("priority_score").notNull().default(0),
  status: text("status").$type<CardStatus>().notNull().default("active"),
  dismissReason: text("dismiss_reason"),
  snoozedUntil: ts("snoozed_until"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  dedupeKey: text("dedupe_key").notNull(),
  shownOn: date("shown_on").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  // ---- M3: explanation (M3-5), the decision it became (M3-3) and the effect check (M3-4)
  explainText: text("explain_text"),
  explainMode: text("explain_mode").$type<"ai" | "template">(),
  aiRunId: uuid("ai_run_id"),
  approvalId: uuid("approval_id"),
  actionId: uuid("action_id"),
  verify: jsonb("verify").$type<Record<string, unknown>>(),
}, (t) => [
  // one live card per object and rule: a re-run of the engine updates it instead of making a second one
  uniqueIndex("marketing_cards_dedupe_live_idx").on(t.dedupeKey).where(sql`${t.status} in ('queued','active','snoozed','prepared')`),
  index("marketing_cards_biz_status_idx").on(t.business, t.status, t.shownOn),
]);
export type MarketingCard = typeof marketingCards.$inferSelect;

/** «Не показывать такое» (rule × object, optionally until a date) and the 72-hour quiet period after a change. */
export const marketingCardSuppressions = pgTable("marketing_card_suppressions", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  ruleKey: text("rule_key").notNull(),
  /** '' = every object of the business for this rule. */
  objectExternalId: text("object_external_id").notNull().default(""),
  until: ts("until"),
  reason: text("reason").notNull().default(""),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("marketing_card_supp_idx").on(t.business, t.ruleKey, t.objectExternalId)]);

/** Thresholds per business and rule; all rules are code (D-04), only the parameters live here. */
export const marketingRuleParams = pgTable("marketing_rule_params", {
  business: businessEnum("business").notNull(),
  ruleKey: text("rule_key").notNull(),
  params: jsonb("params").$type<Record<string, number>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.business, t.ruleKey] })]);

/** «Трекинг подтверждён» on a campaign (M0-10, P1-7): without it G2/G3/CT2 act only on deterministic attribution. */
export const marketingTrackingConfirmations = pgTable("marketing_tracking_confirmations", {
  business: businessEnum("business").notNull(),
  platform: text("platform").notNull().default("meta"),
  campaignId: text("campaign_id").notNull(),
  confirmed: boolean("confirmed").notNull().default(true),
  note: text("note").notNull().default(""),
  setBy: uuid("set_by"),
  setAt: ts("set_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.business, t.platform, t.campaignId] })]);

// ------------------------------------------------------------------ M1-8: money screen

/** Manual weekly spend (Google until M2 brings the API): never in `expenses`, never double counted (MARKETING-PLAN §5.8а, Р-9). */
export const marketingManualSpend = pgTable("marketing_manual_spend", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  platform: text("platform").notNull().default("google"),
  periodFrom: date("period_from").notNull(),
  periodTo: date("period_to").notNull(),
  spendCents: integer("spend_cents").notNull(),
  note: text("note").notNull().default(""),
  enteredBy: uuid("entered_by"),
  enteredAt: ts("entered_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("marketing_manual_spend_key_idx").on(t.business, t.platform, t.periodFrom, t.periodTo),
  index("marketing_manual_spend_idx").on(t.business, t.periodFrom),
]);
export type ManualSpend = typeof marketingManualSpend.$inferSelect;

/** «Откуда узнали?» (M1-8; the base has no `lead_attribution`, so the answer lives here). One answer per booking / order / deal. */
export type HowFoundEntity = "booking" | "order" | "deal";
export const leadHowFound = pgTable("lead_how_found", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  entityType: text("entity_type").$type<HowFoundEntity>().notNull(),
  entityId: text("entity_id").notNull(),
  /** Normalized key of `HOW_FOUND_CHIPS` (src/lib/marketing/attribution-normalize.ts). */
  source: text("source").notNull(),
  setBy: uuid("set_by"),
  setAt: ts("set_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("lead_how_found_entity_idx").on(t.entityType, t.entityId), index("lead_how_found_biz_idx").on(t.business, t.setAt)]);

/**
 * Legal entity and VAT answers (P1-14, Q-F1…Q-F3). `vat_nonrecoverable_pct` null = not answered: the default 21 % is used and marked
 * «допущение». `same_legal_entity` null/false keeps E3 (transfer between businesses) switched off.
 */
export const marketingMoneySettings = pgTable("marketing_money_settings", {
  business: businessEnum("business").primaryKey(),
  vatNonrecoverablePct: real("vat_nonrecoverable_pct"),
  vatAnsweredBy: uuid("vat_answered_by"),
  vatAnsweredAt: ts("vat_answered_at"),
  legalEntity: text("legal_entity"),
  sameLegalEntity: boolean("same_legal_entity"),
  /** «НДС уже в цифре платформы» per platform (null/absent = not answered). The payer itself is `ad_accounts.payer_entity`. */
  vatIncluded: jsonb("vat_included").$type<Record<string, boolean | null>>().notNull().default({}),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// ------------------------------------------------------------------ M1-9: claims linter

/** Owner's confirmation of a `warn` finding: reason and evidence link are both required (an empty evidence folder is a block). */
export const marketingLintAcks = pgTable("marketing_lint_acks", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  ruleCode: text("rule_code").notNull(),
  /** The matched wording, normalized, so a changed text needs a new confirmation. */
  term: text("term").notNull(),
  reason: text("reason").notNull(),
  evidenceUrl: text("evidence_url").notNull(),
  ackedBy: uuid("acked_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("marketing_lint_acks_key_idx").on(t.entityType, t.entityId, t.ruleCode, t.term)]);

// ------------------------------------------------------------------ M1-10: per-type Telegram preferences

/** Per user and type (`marketing.recommend`, …). A row exists only when the user changed the default; critical types cannot be switched off. */
export const marketingNotifyPrefs = pgTable("marketing_notify_prefs", {
  userId: uuid("user_id").notNull(),
  type: text("type").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.type] })]);

export const MKT_CARDS_TABLES = [
  "marketing_cards", "marketing_card_suppressions", "marketing_rule_params", "marketing_tracking_confirmations", "marketing_manual_spend",
  "lead_how_found", "marketing_money_settings", "marketing_lint_acks", "marketing_notify_prefs",
] as const;
