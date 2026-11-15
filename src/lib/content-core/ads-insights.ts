/**
 * Plain-language reading of an already loaded Meta Ads snapshot.
 * Pure rules only: no network, no AI, no invented numbers. Every card carries the
 * figures it was derived from so the owner can check them in Meta Ads Manager.
 */
export type InsightLike = { spend: number; impressions: number; reach: number | null; clicks: number; ctr: number | null; cpc: number | null; purchases: number; purchaseValue: number; cpa: number | null; roas: number | null; frequency: number | null };
export type CampaignLike = InsightLike & { campaignId: string; campaignName: string };
export type AdLike = InsightLike & { adId: string; adName: string; adsetName: string; campaignName: string };

/** Guideline already used by the bot and the server-side fallback analysis. Amounts are in the account currency. */
export const MIN_SPEND = 30;
export const MIN_PURCHASES = 3;
export const HIGH_FREQUENCY = 4;
const NO_RESULT_SHARE = 0.25;

export type Verdict = 'working' | 'early' | 'attention' | 'unmeasured';
export type VerdictReason = 'enough' | 'lowSpend' | 'fewPurchases' | 'noPurchases' | 'lowRoas' | 'highFrequency' | 'noMeasure';

export function qualifies(row: InsightLike) { return row.spend >= MIN_SPEND && row.purchases >= MIN_PURCHASES && row.roas !== null; }
/** A shop without a pixel reports zero purchases everywhere; that must never read as "not working". */
export function measuresPurchases(overview: InsightLike) { return overview.purchases > 0; }

export function judge(row: InsightLike, measured: boolean): { verdict: Verdict; reason: VerdictReason } {
  if (!measured) return { verdict: 'unmeasured', reason: 'noMeasure' };
  if (!(row.spend >= MIN_SPEND)) return { verdict: 'early', reason: 'lowSpend' };
  if (row.frequency !== null && row.frequency >= HIGH_FREQUENCY) return { verdict: 'attention', reason: 'highFrequency' };
  if (row.purchases === 0) return { verdict: 'attention', reason: 'noPurchases' };
  if (row.purchases < MIN_PURCHASES) return { verdict: 'early', reason: 'fewPurchases' };
  if (row.roas !== null && row.roas < 1) return { verdict: 'attention', reason: 'lowRoas' };
  return { verdict: 'working', reason: 'enough' };
}

export function friendlyAdName(ad: Pick<AdLike, 'adId' | 'adName' | 'adsetName' | 'campaignName'>, untitled = 'Ad') {
  const useful = (value: string) => {
    const text = value.trim();
    return !text || /^(?:video|image|img|foto|photo|ad|reklama)[_\s-]*\d*$/i.test(text) ? '' : text;
  };
  return useful(ad.adName) || useful(ad.adsetName) || useful(ad.campaignName) || `${untitled} …${ad.adId.slice(-6)}`;
}
export function rankAds<T extends AdLike>(rows: T[]) {
  return [...rows].sort((a, b) => Number(qualifies(b)) - Number(qualifies(a)) || (b.roas ?? 0) - (a.roas ?? 0) || b.spend - a.spend);
}

export function periodSummary(overview: InsightLike) {
  return { spend: overview.spend, purchases: overview.purchases, cpa: overview.cpa, hasSpend: overview.spend > 0, hasPurchases: overview.purchases > 0 };
}

export type ActionKind = 'noPurchasesAtAll' | 'noResultsCampaign' | 'highFrequency' | 'bestAd' | 'wait' | 'allClear';
export type ActionTarget = 'signals' | 'ads' | 'campaigns' | 'create';
export type InsightAction = {
  id: string; kind: ActionKind; severity: 'attention' | 'tip' | 'info'; target?: ActionTarget;
  params: { name?: string; spend?: number; share?: number; frequency?: number; roas?: number; purchases?: number; count?: number };
};
const percent = (value: number) => Math.round(value * 100);

export function buildActions(report: { overview: InsightLike; campaigns: CampaignLike[]; ads: AdLike[] }): InsightAction[] {
  const { overview } = report;
  if (!(overview.spend > 0)) return [];
  const measured = measuresPurchases(overview);
  const found: InsightAction[] = [];
  if (!measured && overview.spend >= MIN_SPEND) found.push({ id: 'noPurchasesAtAll', kind: 'noPurchasesAtAll', severity: 'attention', target: 'signals', params: { spend: overview.spend } });
  if (measured) {
    const worst = report.campaigns
      .filter(row => row.purchases === 0 && row.spend >= MIN_SPEND && row.spend / overview.spend >= NO_RESULT_SHARE)
      .sort((a, b) => b.spend - a.spend)[0];
    if (worst) found.push({ id: `noResults:${worst.campaignId}`, kind: 'noResultsCampaign', severity: 'attention', target: 'campaigns', params: { name: worst.campaignName || worst.campaignId, spend: worst.spend, share: percent(worst.spend / overview.spend) } });
  }
  if (overview.frequency !== null && overview.frequency >= HIGH_FREQUENCY) found.push({ id: 'highFrequency', kind: 'highFrequency', severity: 'attention', params: { frequency: overview.frequency } });
  if (measured) {
    const best = rankAds(report.ads).find(row => judge(row, true).verdict === 'working');
    if (best) found.push({ id: `best:${best.adId}`, kind: 'bestAd', severity: 'tip', target: 'create', params: { name: friendlyAdName(best), roas: best.roas ?? undefined, purchases: best.purchases, spend: best.spend } });
    const early = report.ads.filter(row => row.spend > 0 && judge(row, true).verdict === 'early').length;
    if (early) found.push({ id: 'wait', kind: 'wait', severity: 'info', target: 'ads', params: { count: early } });
  }
  const top = found.slice(0, 3);
  return top.length ? top : [{ id: 'allClear', kind: 'allClear', severity: 'info', params: {} }];
}
