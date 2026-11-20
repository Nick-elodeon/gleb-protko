/**
 * The headline of the «Реклама» screens as ONE call (for /marketing «Итог» and /ads, markup by П7): spend, leads confirmed in the CRM, what the
 * cabinets counted (Meta and Google apart, no total: B1) and the price made only of comparable numbers (B6). Every part carries period and source.
 */
import type { AdsScope } from "../ads/repo";
import { costPerLead } from "./cost";
import { crmLeads, platformResults, type CrmLeads, type PlatformResults } from "./leads";
import type { NumRange } from "./period";
import { adSpend, type AdSpend } from "./spend";
import type { Num } from "./types";

export type AdsHeadline = { spend: AdSpend; leads: CrmLeads; cost: Num; platform: PlatformResults };

export async function adsHeadline(scope: AdsScope, range: NumRange): Promise<AdsHeadline> {
  const [spend, leads, platform] = await Promise.all([adSpend(scope, range), crmLeads(scope, range, { fromAds: true }), platformResults(scope, range)]);
  return { spend, leads, cost: costPerLead(spend, leads), platform };
}
