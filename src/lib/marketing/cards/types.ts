/**
 * Rule card engine v1, no AI (M1-5, MARKETING-PLAN H.2–H.3). Pure types: the rules are functions of `RuleInput`, which is assembled
 * from the database by `input.ts`; nothing here knows about the clock or the network.
 */
import type { Business } from "../../db/schema";
import type { CardConfidence, CardEvidence, CardProposal, CardUrgency } from "../../db/schema/mkt-cards";
import type { HealthLevel } from "../../tracking/health";
import type { TrackingState } from "../rules/guards";

export type DayRow = { date: string; spendCents: number; impressions: number; clicks: number; leads: number };

export type CampaignInput = {
  platform: "meta" | "google";
  id: string;
  name: string;
  /** Daily rows of the last 28 days (days without a row are absent = zero). */
  days: DayRow[];
  /** New CRM deals of this campaign (`deals.campaign` = name) per day, last 28 days. */
  crmLeads: { date: string; n: number }[];
  tracking: TrackingState;
};

export type AdInput = {
  adId: string; adName: string; adsetId: string | null; campaignId: string;
  /** Ad-level days (last 14): impressions, clicks, spend, platform leads, frequency of the day. */
  days: (DayRow & { frequency: number | null })[];
};

/** Google-only inputs of the rules A1–A7 and G11 (M2-5). Absent / empty for a business without a Google account: the rules then give nothing. */
export type GoogleTermInput = { term: string; campaignId: string; campaignName: string; matchedKeyword: string; clicks: number; costCents: number; conversions: number; crmLeads: number; impressions: number; label: "relevant" | "irrelevant" | "unsure" | null; reason: string | null; added: boolean };
export type GoogleCampaignInput = { id: string; name: string; channelType: string | null; bidStrategy: string | null; conversions30d: number; days14: number; spend14Cents: number; budgetLostIs14: number | null; rankLostIs14: number | null; broadKeywords: number };
export type GoogleAdInput = { campaignId: string; adGroupId: string; adId: string; adName: string; impressions: number; clicks: number };
export type GoogleHourRow = { date: string; hour: number; spendCents: number; clicks: number; conversions: number; campaignId: string };
export type GoogleRuleInput = {
  terms: GoogleTermInput[];
  campaigns: GoogleCampaignInput[];
  ads: GoogleAdInput[];
  hours: GoogleHourRow[];
  /** Days between the first Google stats row of the business and today. */
  dataDays: number;
  autoApply: { on: boolean; types: string[] } | null;
  /** Google recommendations rejected by our verdict (A4/A5), newest first. */
  ignoredRecommendations: { type: string; campaignId: string; reason: string }[];
};

/** Competitors part of `RuleInput` (M5-5): the K1 / K2 events of the last 7 days and the numbers E.3 compares them with. */
export type CompetitorEventInput = { id: string; kind: "new_advertiser" | "advertiser_up" | "our_gone" | "competitor_gone"; cluster: string; domain: string | null; name: string | null; day: string; text: string };
export type CompetitorRuleInput = {
  events: CompetitorEventInput[];
  /** Snapshots of the last 7 days per cluster (K1 needs ≥ 7). */
  snapshots7: Record<string, number>;
  /** Average CPC of the business's Google campaigns: last 7 days against the 14 days before them, cents; null without data. */
  cpc: { last7Cents: number; base14Cents: number } | null;
  /** Our share of snapshots with our ad in the ad block, per cluster: 7 days against the 7 before, percent. */
  shareDrop: Record<string, { now: number; before: number }>;
  campaignActive: boolean | null;
};

export type RuleInput = {
  business: Business;
  /** Riga day of the run; data is complete up to yesterday. */
  today: string;
  /** Targets of the owner. `cplCents` = «tCPA» (cost of a lead); `assumed` says the value is a default, not the owner's answer. */
  targets: { cplCents: number | null; monthlyBudgetCents: number | null; budgetAssumed: boolean; dailyCapCents: number | null };
  campaigns: CampaignInput[];
  ads: AdInput[];
  /** Business-level spend of the current month up to yesterday and the days of the month. */
  month: { spentMtdCents: number; dayOfMonth: number; daysInMonth: number; daysElapsed: number };
  health: { level: HealthLevel };
  /** Last day with any ad data of the business (sync freshness). */
  lastDataDay: string | null;
  /** M2-5: Google data for A1–A7 and G11; the Meta rules do not read it. */
  google?: GoogleRuleInput;
  /** M3-8: per-creative totals with tags (only when `ads.creatives` is on). */
  creatives?: import("../creative/analytics").CreativeInput[];
  /** M5-5: competitor events for K1 / K2. */
  competitors?: CompetitorRuleInput;
  /** M6-6: tracking rules G8 / G13 / G14 (only when `ads.attribution` is on). */
  tracking?: import("../rules/tracking").TrackingRuleInput;
};

export type RuleParams = Record<string, number>;

export type Candidate = {
  ruleKey: string;
  objectPlatform: string;
  objectId: string;
  objectName: string;
  title: string;
  observation: string;
  evidence: CardEvidence;
  proposal: CardProposal;
  moneyEffect: { lowCents: number; highCents: number } | null;
  /** Monthly money the card is about when there is no effect range (ranking only), cents. */
  rankBaseCents?: number;
  confidence: CardConfidence;
  urgency: CardUrgency;
};

/** «Наблюдаем»: the object has no card, but the person sees why (G1 and the guards). */
export type Watch = { ruleKey: string; objectId: string; objectName: string; text: string };

export type Evaluation = { cards: Candidate[]; watches: Watch[] };

export type RuleDef = {
  key: string;
  title: string;
  /** Plain words for the catalogue «Правила и пороги». */
  what: string;
  defaults: RuleParams;
  /** Which roles may see the card: money cards need `ads.read`. */
  topic: "money" | "creative";
  evaluate: (input: RuleInput, params: RuleParams) => Evaluation;
};
