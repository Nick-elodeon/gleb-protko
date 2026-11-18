/**
 * Ad platform adapter (M1-2, MARKETING-PLAN B.5 / C). The sync (`src/lib/ads/sync`) knows only this interface; Meta is the first
 * implementation (`./meta.ts`), Google joins in M2. A provider never writes to the database and never reads a secret by itself: the
 * caller decrypts the token for one run (`readSecret`) and passes it in `ProviderCtx`.
 */
import type { AdAccountStatus, AdCreativeInfo, AdLevel, AdPlatform, BreakdownDimension } from "@/lib/db/schema";
import type { BucThrottle } from "../buc";

export type TokenInfo = { valid: boolean; scopes: string[]; expiresAt: Date | null; appId?: string; type?: string; issuedFor?: string; dataAccessExpiresAt?: Date | null; error?: string };

export type ProviderAccount = { externalId: string; name: string; currency: string; timezone: string; status: AdAccountStatus; accessLevel?: string | null; meta: Record<string, unknown> };

export type ProviderObject = {
  level: Extract<AdLevel, "campaign" | "adset" | "ad">;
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
};

export type ProviderStat = {
  level: "ad" | "campaign";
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
};

export type ProviderBreakdown = {
  objectExternalId: string; campaignExternalId: string; date: string; dimension: BreakdownDimension; value: string; currency: string;
  spendCents: number; impressions: number; reach: number | null; clicks: number; leads: number;
};

export type ProviderActivity = {
  externalId: string; category: string; eventType: string; objectType: string | null; objectId: string | null; objectName: string | null;
  occurredAt: Date; data: Record<string, unknown>;
};

export type CabinetRef = { externalId: string; currency: string; timezone: string };
export type ProviderCtx = { token: string; account: CabinetRef; throttle: BucThrottle };

export interface AdProvider {
  readonly platform: AdPlatform;
  /** Check the token: scopes, expiry. Never throws for an invalid token (`valid: false`). */
  inspectToken(token: string, throttle: BucThrottle): Promise<TokenInfo>;
  listAccounts(token: string, throttle: BucThrottle): Promise<ProviderAccount[]>;
  fetchStructure(ctx: ProviderCtx): Promise<ProviderObject[]>;
  fetchInsights(ctx: ProviderCtx, q: { from: string; to: string; level: "ad" | "campaign" }): Promise<ProviderStat[]>;
  fetchBreakdowns(ctx: ProviderCtx, q: { from: string; to: string; dimension: BreakdownDimension }): Promise<ProviderBreakdown[]>;
  fetchActivities(ctx: ProviderCtx, q: { since: Date }): Promise<ProviderActivity[]>;
}
