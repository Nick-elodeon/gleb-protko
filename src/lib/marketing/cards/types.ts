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
