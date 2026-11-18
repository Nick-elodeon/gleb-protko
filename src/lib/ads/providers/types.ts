/**
 * Ad platform adapter (M1-2, MARKETING-PLAN B.5 / C). The sync (`src/lib/ads/sync`) knows only this interface; Meta is the first
 * implementation (`./meta.ts`), Google joins in M2. A provider never writes to the database and never reads a secret by itself: the
 * caller decrypts the token for one run (`readSecret`) and passes it in `ProviderCtx`.
 */
import type { AdAccountStatus, AdCreativeInfo, AdLevel, AdPlatform, BreakdownDimension } from "@/lib/db/schema";
import type { BucThrottle } from "../buc";

/** What the sync needs of a throttle: one guarded call and the counters for `ads_api_usage`. Meta: `BucThrottle`; Google: `GoogleOps`. */
export type Throttle = Pick<BucThrottle, "run" | "ops" | "errors" | "maxPct">;

export type TokenInfo = { valid: boolean; scopes: string[]; expiresAt: Date | null; appId?: string; type?: string; issuedFor?: string; dataAccessExpiresAt?: Date | null; error?: string };

export type ProviderAccount = { externalId: string; name: string; currency: string; timezone: string; status: AdAccountStatus; accessLevel?: string | null; meta: Record<string, unknown> };

export type ProviderObject = {
  level: Extract<AdLevel, "campaign" | "adset" | "ad" | "ad_group" | "keyword" | "asset_group">;
  externalId: string;
  parentExternalId: string | null;
  campaignExternalId: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  objective: string | null;
  bidStrategy: string | null;
  budgetDailyCents: number | null;
  budgetLifetimeCents: number | null;
  budgetResource: "campaign" | "adset" | "none";
  learningState: string | null;
  creative: AdCreativeInfo | null;
  /** status + budget + bid + targeting hash: a change in the cabinet changes it (actions compare before they execute). */
  fingerprint: string;
  flags: Record<string, unknown>;
  /** Google (M2-2): keyword text and match type (level keyword), a shared budget. */
  keywordText?: string | null;
  matchType?: string | null;
  budgetShared?: boolean;
};

export type ProviderStat = {
  level: "ad" | "campaign" | "ad_group" | "keyword" | "asset_group";
  objectExternalId: string;
  campaignExternalId: string;
  adsetExternalId?: string | null;
  names?: { campaign?: string; adset?: string; ad?: string };
  /** Day in the time zone of the cabinet. */
  date: string;
  currency: string;
  spendCents: number;
  impressions: number;
  reach: number | null;
  frequency: number | null;
  clicks: number;
  linkClicks: number;
  leads: number;
  messages: number;
  purchases: number;
  purchaseValueCents: number;
  video3s: number | null;
  videoThruplay: number | null;
  videoP25: number | null;
  videoP50: number | null;
  videoP75: number | null;
  videoP100: number | null;
  qualityRanking: string | null;
  engagementRanking: string | null;
  conversionRanking: string | null;
  actions: Record<string, number>;
  /** Google (M2-2): all optional; Meta never sets them. */
  conversions?: number | null;
  conversionsValueCents?: number | null;
  invalidClicks?: number | null;
  searchIs?: number | null;
  searchBudgetLostIs?: number | null;
  searchRankLostIs?: number | null;
  topImpPct?: number | null;
  absTopImpPct?: number | null;
};

export type ProviderBreakdown = {
  objectExternalId: string; campaignExternalId: string; date: string; dimension: BreakdownDimension; value: string; currency: string;
  spendCents: number; impressions: number; reach: number | null; clicks: number; leads: number;
};

export type ProviderActivity = {
  externalId: string; category: string; eventType: string; objectType: string | null; objectId: string | null; objectName: string | null;
  occurredAt: Date; data: Record<string, unknown>;
};

/** M4-1: one campaign × hour of the cabinet day (spend in 1/100 of the account currency). */
export type ProviderHourly = {
  campaignExternalId: string; date: string; hour: number; currency: string; spendCents: number; impressions: number; clicks: number;
  conversions?: number | null; invalidClicks?: number | null;
};

export type CabinetRef = { externalId: string; currency: string; timezone: string };
export type ProviderCtx = {
  token: string; account: CabinetRef; throttle: Throttle;
  /** Google: `login-customer-id` of the manager account and the advertiser's own developer token (both optional). Never a secret in a log. */
  google?: { loginCustomerId?: string | null; developerToken?: string | null };
};

export interface AdProvider {
  readonly platform: AdPlatform;
  /** Check the token: scopes, expiry. Never throws for an invalid token (`valid: false`). */
  inspectToken(token: string, throttle: Throttle): Promise<TokenInfo>;
  listAccounts(token: string, throttle: Throttle): Promise<ProviderAccount[]>;
  fetchStructure(ctx: ProviderCtx): Promise<ProviderObject[]>;
  fetchInsights(ctx: ProviderCtx, q: { from: string; to: string; level: ProviderStat["level"] }): Promise<ProviderStat[]>;
  fetchBreakdowns(ctx: ProviderCtx, q: { from: string; to: string; dimension: BreakdownDimension }): Promise<ProviderBreakdown[]>;
  fetchActivities(ctx: ProviderCtx, q: { since: Date }): Promise<ProviderActivity[]>;
  /** M4-1 (protection only): campaign × hour for the given days of the cabinet. */
  fetchHourly?(ctx: ProviderCtx, q: { from: string; to: string }): Promise<ProviderHourly[]>;
}

// ------------------------------------------------------------------ M3-2: cabinet mutations (shared contract of Meta and Google)
// Only `src/lib/ads/actions/executor.ts` calls a mutator, after the decision, the kill switch, the limits and a fresh re-read.
// A mutator NEVER retries a write by itself (critic P1-2): a rate-limit or validation error is `MutationRejected` (nothing changed),
// a timeout / 5xx / unreadable answer is `MutationOutcomeUnknown` (the change may have happened: a person checks the cabinet).

export type MutationTarget = { level: AdLevel; externalId: string; campaignExternalId?: string | null; parentExternalId?: string | null };

/** The object as the platform reports it right now (the same fingerprint as `fetchStructure`). */
export type ObjectSnapshot = {
  level: AdLevel; externalId: string; status: string | null; budgetDailyCents: number | null; budgetLifetimeCents: number | null;
  /** Where the budget of this object lives (campaign = CBO / shared budget, adset = ABO, none). */
  budgetResource: "campaign" | "adset" | "none" | "shared";
  /** Google: the budget resource is shared by several campaigns (changing it changes all of them). */
  budgetShared?: boolean;
  fingerprint: string;
};

export type MutationOp =
  | { op: "status"; status: "PAUSED" | "ACTIVE" | "ENABLED" }
  | { op: "budget"; dailyCents: number }
  | { op: "negative_add"; text: string; matchType: "PHRASE" | "EXACT"; level: "campaign" | "ad_group" | "shared_set" }
  | { op: "keyword_status"; status: "PAUSED" | "ENABLED" }
  /** M4-5 (Google, campaign level): add an IP block (/32 or /64 only) or remove the criterion we created. */
  | { op: "ip_block"; action: "add"; cidr: string }
  | { op: "ip_block"; action: "remove"; resource: string };

export type MutationResult = { requestId: string | null; validateOnly: boolean };

/** The platform answered and refused: nothing changed (validation, permission, rate limit). Safe to prepare again by hand. */
export class MutationRejected extends Error {
  constructor(message: string, readonly code?: string | number, readonly rateLimited = false) { super(message); this.name = "MutationRejected"; }
}
/** No usable answer (timeout, connection reset, 5xx): the change may or may not have happened. Never repeated automatically. */
export class MutationOutcomeUnknown extends Error {
  constructor(message: string) { super(message); this.name = "MutationOutcomeUnknown"; }
}

export interface AdMutator {
  readonly platform: AdPlatform;
  /** Fresh state of one object (null: it does not exist / was removed). */
  readObject(ctx: ProviderCtx, target: MutationTarget): Promise<ObjectSnapshot | null>;
  /** One write. `validateOnly`: the platform checks the request without applying it (preview, Google `validate_only`, Meta `execution_options`). */
  mutate(ctx: ProviderCtx, target: MutationTarget, op: MutationOp, opts: { requestKey: string; validateOnly?: boolean; currency?: string }): Promise<MutationResult>;
}
