/**
 * The numbers of «Офис маркетологов»: one business, one period, read from the same loaders as the Google screens and turned into plain
 * units a person (and a model) reads: euros with cents, percents with one decimal. Ads metrics only: no contact, no deal, no message.
 * Search terms are typed by strangers: phones, e-mails and similar are masked before they leave the server (`Masker`).
 */
import { createHash } from "node:crypto";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { Masker } from "@/lib/ai/mask";
import { resolveTargets } from "@/lib/marketing/targets";
import { ymd } from "@/lib/time";
import { dayAdd } from "../repo";
import {
  campaignTerms, campaignsOf, crmByCampaign, derive, feedInfo, loadBreakdowns, qualitySummary, resolveGPeriod, seriesOf, shareOf, termsSummary, totalsOf,
  DEVICE_RU, DOW_RU, type GTotals,
} from "../google-overview";
import { protectedKeywords } from "../negatives";
import type { FactsTotals, OfficeFacts } from "./types";

const eur = (cents: number | null | undefined) => (cents == null ? null : Math.round(cents) / 100);
const pct = (x: number | null | undefined) => (x == null ? null : Math.round(x * 1000) / 10);
const r1 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 10) / 10);
const r2 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100) / 100);

export const BRAND: Record<Business, OfficeFacts["brand"]> = {
  homestory: { name: "HomeStory", about: "студия текстиля для дома: шторы и тюль на заказ, блэкаут, пошив, карнизы, замер и монтаж, чистка штор", market: "Рига и пригороды; клиенты ищут на латышском и русском" },
  polar: { name: "Polar Recovery Club", about: "клуб восстановления в Пиньки рядом с Ригой: купели с холодной водой, сауна, дыхательные практики; продажа домашних купелей", market: "Рига и пригороды; поиск на латышском, русском и английском" },
};

export function factsTotals(t: GTotals): FactsTotals {
  const d = derive(t);
  return {
    spend_eur: eur(t.spendCents)!, impressions: t.impressions, clicks: t.clicks, ctr_pct: d.ctr != null ? Math.round(d.ctr * 10000) / 100 : null, cpc_eur: r2(d.cpcCents != null ? d.cpcCents / 100 : null),
    conversions: r1(t.conversions)!, conv_rate_pct: d.convRate != null ? Math.round(d.convRate * 10000) / 100 : null, cost_per_conversion_eur: r2(d.cpaCents != null ? d.cpaCents / 100 : null),
    conversion_value_eur: eur(t.conversionsValueCents)!, roas: r2(d.roas),
  };
}
const ch = (a: number | null, b: number | null | undefined) => (a == null || b == null || b === 0 ? null : Math.round(((a - b) / b) * 1000) / 10);

/** Builds the facts of one business and period (the period keys of the screens). */
export async function buildOfficeFacts(biz: Business, p: string | undefined, today = ymd(new Date())): Promise<OfficeFacts> {
  const period = resolveGPeriod(p, today);
  const crm = await crmByCampaign(biz, period.from, period.to);
  const [t, prevT, series, camps, share, feed, quality, terms, bd] = await Promise.all([
    totalsOf(biz, period.from, period.to), totalsOf(biz, period.prevFrom, period.prevTo), seriesOf(biz, period.from, period.to), campaignsOf(biz, period, crm),
    shareOf(biz, period.from, period.to), feedInfo(biz, period.from, period.to, today), qualitySummary(biz, period.to), termsSummary(biz, period.from, period.to),
    loadBreakdowns(biz, period.from, period.to),
  ]);
  const totals = factsTotals(t);
  const hasPrev = prevT.impressions > 0 || prevT.spendCents > 0;
  const prev = hasPrev ? factsTotals(prevT) : null;
  const crmLeads = [...crm.values()].reduce((a, b) => a + b, 0);
  const target = (await resolveTargets(biz, today)).values.cplCents;
  const names = new Map(camps.map((c) => [c.externalId, c.name]));

  // lower levels: ad groups and keywords with spend in the period
  const S = schema.adsStatsDaily, O = schema.adsObjects;
  const lower = async (level: "ad_group" | "keyword", limit: number) => db().select({
    id: S.objectExternalId, campaign: S.campaignExternalId, spend: sql<number>`sum(${S.spendCents})::int`, impressions: sql<number>`sum(${S.impressions})::int`, clicks: sql<number>`sum(${S.clicks})::int`,
    conv: sql<number>`coalesce(sum(${S.conversions}), 0)::float`, name: sql<string | null>`max(${O.name})`, text: sql<string | null>`max(${O.keywordText})`, match: sql<string | null>`max(${O.matchType})`, parent: sql<string | null>`max(${O.parentExternalId})`,
  }).from(S).leftJoin(O, and(eq(O.platform, "google"), eq(O.level, level), eq(O.externalId, S.objectExternalId)))
    .where(and(eq(S.platform, "google"), eq(S.source, "api"), eq(S.level, level), eq(S.business, biz), gte(S.date, period.from), lte(S.date, period.to)))
    .groupBy(S.objectExternalId, S.campaignExternalId).orderBy(sql`sum(${S.spendCents}) desc`).limit(limit);
  const [groups, kws] = await Promise.all([lower("ad_group", 25), lower("keyword", 40)]);
  const groupName = new Map(groups.map((g) => [g.id, g.name ?? g.id]));
  const K = schema.adsKeywordDaily;
  const qsRows = kws.length ? await db().select().from(K).where(and(eq(K.business, biz), gte(K.date, dayAdd(period.to, -14)), lte(K.date, period.to))).orderBy(sql`${K.date} desc`).limit(20_000) : [];
  const qsBy = new Map<string, (typeof qsRows)[number]>();
  for (const r of qsRows) if (!qsBy.has(r.objectExternalId)) qsBy.set(r.objectExternalId, r);
  const cpa = (spend: number, conv: number) => (conv > 0 ? r2(spend / conv / 100) : null);
  const ctr = (c: number, i: number) => (i > 0 ? Math.round((c / i) * 10000) / 100 : null);

  // search terms (masked), suggestions
  const masker = new Masker();
  const protectedKw = await protectedKeywords(biz);
  const allTerms = await campaignTerms(biz, null, period.from, period.to, { protectedKeywords: protectedKw, cpaCents: derive(t).cpaCents }, 200);
  const topTerms = allTerms.slice(0, 40).map((x) => ({ term: masker.text(x.term), clicks: x.clicks, cost_eur: eur(x.costCents), conv: r1(x.conversions), label: x.label ?? "нет", matched: masker.text(x.matchedKeyword) }));
  const suggested = allTerms.filter((x) => x.suggestion?.state === "suggest").slice(0, 15).map((x) => ({ term: masker.text(x.term), reason: x.suggestion!.reason, cost_eur: eur(x.costCents)!, clicks: x.clicks }));

  const sliceRow = (label: string, r: { spendCents: number; clicks: number; impressions: number; conversions: number; days?: number }) => ({
    slice: label, spend_eur: eur(r.spendCents), clicks: r.clicks, ctr_pct: ctr(r.clicks, r.impressions), conv: r1(r.conversions), cost_per_conversion_eur: cpa(r.spendCents, r.conversions),
    ...(r.days != null ? { days: r.days } : {}),
  });

  const notes: string[] = [];
  if (feed.missingDays.length) notes.push(`За ${feed.missingDays.length} дн. периода нет строк Google (пропуск данных или реклама не крутилась).`);
  if (period.to === today) notes.push("Последний день периода — сегодня: цифры за него неполные, Google уточняет их задним числом.");
  if (feed.currencies.some((c) => c !== "EUR")) notes.push(`Валюта кабинета: ${feed.currencies.join(", ")} (суммы не пересчитаны).`);
  if (!bd.hasScriptBreakdowns) notes.push("Разрезов по часам и устройствам нет: их присылает обновлённый скрипт Google Ads.");

  return {
    v: 1, business: biz, brand: BRAND[biz],
    period: { from: period.from, to: period.to, days: period.days, label: period.label, prev_from: period.prevFrom, prev_to: period.prevTo },
    currency: feed.currencies[0] ?? "EUR",
    totals, prev,
    change_pct: prev ? {
      spend: ch(totals.spend_eur, prev.spend_eur), clicks: ch(totals.clicks, prev.clicks), impressions: ch(totals.impressions, prev.impressions), conversions: ch(totals.conversions, prev.conversions),
      ctr: ch(totals.ctr_pct, prev.ctr_pct), cpc: ch(totals.cpc_eur, prev.cpc_eur), cost_per_conversion: ch(totals.cost_per_conversion_eur, prev.cost_per_conversion_eur),
    } : {},
    crm: { leads: crmLeads, cost_per_lead_eur: crmLeads > 0 ? r2(t.spendCents / crmLeads / 100) : null, target_cpl_eur: eur(target) },
    search_share: { impression_share_pct: pct(share.searchIs), lost_budget_pct: pct(share.budgetLostIs), lost_rank_pct: pct(share.rankLostIs), top_pct: pct(share.topImpPct), abs_top_pct: pct(share.absTopImpPct) },
    daily: series.map((d) => ({ d: d.day.slice(5), spend_eur: eur(d.spendCents)!, clicks: d.clicks, conv: r1(d.conversions)! })),
    campaigns: camps.slice(0, 20).map((c) => ({
      name: c.name, type: c.channelType, status: c.status, bidding: c.bidStrategy, budget_day_eur: eur(c.budgetDailyCents), spend_eur: eur(c.spendCents), share_of_spend_pct: pct(c.shareOfSpend),
      impressions: c.impressions, clicks: c.clicks, ctr_pct: ctr(c.clicks, c.impressions), cpc_eur: c.clicks > 0 ? r2(c.spendCents / c.clicks / 100) : null, conversions: r1(c.conversions),
      cost_per_conversion_eur: cpa(c.spendCents, c.conversions), conv_value_eur: eur(c.conversionsValueCents), crm_leads: c.crmLeads,
      impression_share_pct: pct(c.searchIs), lost_budget_pct: pct(c.budgetLostIs), lost_rank_pct: pct(c.rankLostIs), prev_spend_eur: eur(c.prev.spendCents), prev_conversions: r1(c.prev.conversions),
    })),
    ad_groups: groups.map((g) => ({ campaign: names.get(g.campaign) ?? g.campaign, name: g.name ?? g.id, spend_eur: eur(g.spend), clicks: g.clicks, ctr_pct: ctr(g.clicks, g.impressions), conv: r1(g.conv), cost_per_conversion_eur: cpa(g.spend, g.conv) })),
    keywords: kws.map((k) => {
      const q = qsBy.get(k.id);
      return {
        campaign: names.get(k.campaign) ?? k.campaign, ad_group: groupName.get(k.parent ?? "") ?? k.parent, text: k.text ?? k.name ?? k.id, match: k.match ?? q?.matchType ?? null,
        spend_eur: eur(k.spend), clicks: k.clicks, ctr_pct: ctr(k.clicks, k.impressions), cpc_eur: k.clicks > 0 ? r2(k.spend / k.clicks / 100) : null, conv: r1(k.conv), cost_per_conversion_eur: cpa(k.spend, k.conv),
        qs: q?.qualityScore ?? null, qs_expected_ctr: q?.qsCtr ?? null, qs_ad_relevance: q?.qsAdRelevance ?? null, qs_landing: q?.qsLanding ?? null, bid_eur: eur(q?.cpcBidCents ?? null),
      };
    }),
    quality: { keywords_with_score: quality.withScore, avg_qs: r1(quality.avgScore), low_qs_keywords: quality.low, low_qs_spend_eur: eur(quality.lowSpendCents)!, below_avg_ctr: quality.below.ctr, below_avg_relevance: quality.below.relevance, below_avg_landing: quality.below.landing },
    search_terms: { terms: terms.terms, cost_eur: eur(terms.costCents)!, waste_eur: eur(terms.wasteCostCents)!, waste_terms: terms.wasteTerms, irrelevant_eur: eur(terms.irrelevantCostCents)!, top: topTerms, suggested_negatives: suggested },
    breakdowns: {
      dow: bd.dow.map((r) => sliceRow(DOW_RU[r.value] ?? r.value, r)),
      hour: bd.hour.map((r) => sliceRow(`${r.value}:00`, r)),
      device: bd.device.map((r) => sliceRow(DEVICE_RU[r.value] ?? r.value, r)),
    },
    data_quality: {
      last_day: feed.lastDay, missing_days: feed.missingDays.slice(0, 31), missing_days_count: feed.missingDays.length, today_in_period: period.to === today,
      conversions_tracked: t.conversions > 0 || prevT.conversions > 0, breakdowns_available: bd.hasScriptBreakdowns, notes,
    },
  };
}

/** Stable hash of the numbers: the same business, period and numbers return the stored report. */
export function factsHash(f: OfficeFacts): string {
  return createHash("sha256").update(JSON.stringify(f)).digest("hex").slice(0, 32);
}
