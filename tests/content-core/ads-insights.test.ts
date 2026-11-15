import { describe, expect, it } from 'vitest';
import { buildActions, friendlyAdName, judge, measuresPurchases, periodSummary, qualifies, rankAds, type AdLike, type CampaignLike, type InsightLike } from '@/lib/content-core/ads-insights';

const base: InsightLike = { spend: 100, impressions: 5000, reach: 3000, clicks: 100, ctr: 2, cpc: 1, purchases: 5, purchaseValue: 300, cpa: 20, roas: 3, frequency: 1.5 };
const ad = (over: Partial<AdLike>): AdLike => ({ ...base, adId: 'ad-123456', adName: 'Summer', adsetName: 'Set', campaignName: 'Camp', ...over });
const campaign = (over: Partial<CampaignLike>): CampaignLike => ({ ...base, campaignId: 'c1', campaignName: 'Camp', ...over });

describe('judge', () => {
  it('never calls an unmeasured account "not working"', () => {
    expect(judge({ ...base, purchases: 0 }, false)).toEqual({ verdict: 'unmeasured', reason: 'noMeasure' });
  });
  it('is "too early" by default for small spend or few purchases', () => {
    expect(judge({ ...base, spend: 12 }, true)).toEqual({ verdict: 'early', reason: 'lowSpend' });
    expect(judge({ ...base, purchases: 2 }, true)).toEqual({ verdict: 'early', reason: 'fewPurchases' });
  });
  it('flags spend without purchases, low ROAS and tired audiences', () => {
    expect(judge({ ...base, purchases: 0, roas: 0 }, true).reason).toBe('noPurchases');
    expect(judge({ ...base, roas: 0.6 }, true).reason).toBe('lowRoas');
    expect(judge({ ...base, frequency: 4.2 }, true).reason).toBe('highFrequency');
  });
  it('marks enough data with ROAS from 1 as working', () => {
    expect(judge(base, true)).toEqual({ verdict: 'working', reason: 'enough' });
  });
});

describe('buildActions', () => {
  it('returns nothing when nothing was spent', () => {
    expect(buildActions({ overview: { ...base, spend: 0 }, campaigns: [], ads: [] })).toEqual([]);
  });
  it('explains a missing purchase signal first and does not blame campaigns', () => {
    const actions = buildActions({ overview: { ...base, purchases: 0, purchaseValue: 0, cpa: null, roas: null }, campaigns: [campaign({ purchases: 0 })], ads: [] });
    expect(actions[0]).toMatchObject({ kind: 'noPurchasesAtAll', target: 'signals' });
    expect(actions.some(item => item.kind === 'noResultsCampaign')).toBe(false);
  });
  it('points at the campaign that burns a large share without purchases', () => {
    const actions = buildActions({ overview: { ...base, spend: 100 }, campaigns: [campaign({ campaignId: 'a', campaignName: 'Cold', spend: 40, purchases: 0 }), campaign({ campaignId: 'b', spend: 60 })], ads: [] });
    expect(actions[0]).toMatchObject({ kind: 'noResultsCampaign', params: { name: 'Cold', share: 40, spend: 40 } });
  });
  it('caps the list at three cards and keeps the order of importance', () => {
    const actions = buildActions({
      overview: { ...base, frequency: 4.5 },
      campaigns: [campaign({ campaignId: 'a', spend: 40, purchases: 0 })],
      ads: [ad({ adId: 'x1', roas: 4 }), ad({ adId: 'x2', spend: 5, purchases: 0, roas: null })],
    });
    expect(actions.map(item => item.kind)).toEqual(['noResultsCampaign', 'highFrequency', 'bestAd']);
  });
  it('says there is no clear problem instead of staying silent when spend exists', () => {
    expect(buildActions({ overview: base, campaigns: [campaign({})], ads: [] }).map(item => item.kind)).toEqual(['allClear']);
  });
});

describe('helpers', () => {
  it('keeps the existing data-sufficiency rule', () => {
    expect(qualifies(ad({ spend: 30, purchases: 3 }))).toBe(true);
    expect(qualifies(ad({ spend: 29.9 }))).toBe(false);
    expect(qualifies(ad({ roas: null }))).toBe(false);
  });
  it('ranks enough-data ads first and hides meaningless names', () => {
    expect(rankAds([ad({ adId: 'a', spend: 5, purchases: 0, roas: 9 }), ad({ adId: 'b' })])[0].adId).toBe('b');
    expect(friendlyAdName(ad({ adName: 'video_12', adsetName: '', campaignName: 'Spring sale' }))).toBe('Spring sale');
    expect(friendlyAdName(ad({ adName: 'img 3', adsetName: ' ', campaignName: '' }))).toBe('Ad …123456');
  });
  it('summarises the period without deriving new numbers', () => {
    expect(periodSummary(base)).toEqual({ spend: 100, purchases: 5, cpa: 20, hasSpend: true, hasPurchases: true });
    expect(measuresPurchases({ ...base, purchases: 0 })).toBe(false);
  });
});
