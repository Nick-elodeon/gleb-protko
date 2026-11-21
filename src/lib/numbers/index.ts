/** `lib/numbers`: the ONE place that decides period, scope and definition of every number of an owner screen (03-spec §5). */
export * from "./types";
export * from "./period";
export * from "./format";
export { adSpend, scopeKey, ASSUMED_VAT_PCT, type AdSpend } from "./spend";
export { crmLeads, platformResults, newPeopleList, type CrmLeads, type PlatformResults } from "./leads";
export { plural, leadsPhrase, clientsOwePhrase, ordersPhrase, invoicesPhrase, paymentsPhrase, adLeadsPhrase } from "./phrases";
export { costPerLead, costReasonText, MIN_LEADS_FOR_COST, MAX_UNLINKED_SHARE } from "./cost";
export { received, revenueNet, altegioUnpaidEstimate, revenueSources, noSourceHint, noSourceHref, type Received, type RevenueSources } from "./revenue";
export { owed, owedV1, owedItems, type Owed, type OwedFull, type OwedItem } from "./debt";
export { ownerLine, type OwnerLine } from "./owner";
export { NUM_LABELS, type NumKey, type NumLabel } from "./labels";
export { adsHeadline, type AdsHeadline } from "./ads-block";
export { profit, profitFromPnl, withoutRevenue, profitLabel, filterOf, adsVatAssumption, type Profit } from "./profit";
export { monthResult, verdictOf, BIZ_NAME, type MonthResult, type BizResult } from "./month-result";
export { loadAdsVatRefundable, isPlatformBill, platformOf, adCost, billCost, type RawAdSpend, type AdsInput } from "./ads-cost";
