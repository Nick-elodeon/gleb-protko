/**
 * Collects the AGGREGATED numbers of the analysis from the database: ad totals (Meta + Google, the one read model `ads_daily_v`),
 * campaigns, creatives, Google search terms, post reach, CRM funnel counts. Nothing personal: no contact, no message, no deal title,
 * no health data. Search terms and campaign / ad names are strangers' or the owner's strings: they are returned as data and handed
 * to the model only as untrusted text.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { adsTotals, adsCampaigns, adsByDay, adsLastDay, dayAdd } from "@/lib/ads/repo";
import { crmFunnel } from "../crm-funnel";
import { resolveTargets } from "../targets";
import { loadCreatives } from "../creative/analytics";
import { TZ } from "@/lib/time";
import type { AdRow, BizFacts, CampaignRow, ContentAgg, InsightFacts, TermAgg } from "./types";

export const clampDays = (n: unknown): 7 | 14 | 30 => ([7, 14, 30] as number[]).includes(Number(n)) ? Number(n) as 7 | 14 | 30 : 14;
const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);
const clip = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);

async function termsAgg(business: Business, from: string, to: string): Promise<TermAgg | null> {
  const rows = (await db().execute(sql`
    select search_term as term, sum(cost_cents)::int as cost, sum(clicks)::int as clicks, sum(conversions)::float as conv, sum(crm_leads)::int as crm
    from ads_search_terms_daily where business = ${business} and date >= ${from} and date <= ${to}
    group by search_term`)) as unknown as { term: string; cost: number; clicks: number; conv: number; crm: number }[];
  if (!rows.length) return null;
  const waste = rows.filter((r) => r.cost > 0 && r.conv === 0 && r.crm === 0).sort((a, b) => b.cost - a.cost);
  const wasteCents = waste.reduce((s, r) => s + r.cost, 0);
  return {
    terms: rows.length, wasteTerms: waste.length, wasteCents, totalCostCents: rows.reduce((s, r) => s + r.cost, 0),
    top: waste.filter((r) => r.cost >= 100).slice(0, 5).map((r) => ({ term: clip(r.term, 60), costCents: r.cost, clicks: r.clicks })),
  };
}

async function contentAgg(business: Business, from: string, to: string, prevFrom: string | null, prevTo: string | null): Promise<ContentAgg | null> {
  const M = schema.mediaInsights, P = schema.posts;
  const q = async (a: string, b: string) => db().select({ type: M.mediaType, reach: sql<number>`coalesce(sum(${M.reach}), 0)::int`, inter: sql<number>`coalesce(sum(${M.interactions}), 0)::int`, ss: sql<number>`coalesce(sum(${M.saves} + ${M.shares}), 0)::int`, n: sql<number>`count(*)::int` })
    .from(M).innerJoin(P, eq(M.postId, P.id)).where(and(eq(P.business, business), gte(M.postedAt, dayStart(a)), lt(M.postedAt, dayStart(dayAdd(b, 1))))).groupBy(M.mediaType);
  const cur = await q(from, to);
  if (!cur.length) return null;
  const prev = prevFrom && prevTo ? await q(prevFrom, prevTo) : null;
  const best = [...cur].sort((a, b) => b.reach / Math.max(1, b.n) - a.reach / Math.max(1, a.n))[0];
  const FORMAT: Record<string, string> = { REELS: "рилс", VIDEO: "видео", CAROUSEL_ALBUM: "карусель", IMAGE: "пост-картинка", STORY: "сторис" };
  return {
    posts: cur.reduce((s, r) => s + r.n, 0), reach: cur.reduce((s, r) => s + r.reach, 0), engagement: cur.reduce((s, r) => s + r.inter, 0), savesShares: cur.reduce((s, r) => s + r.ss, 0),
    prevReach: prev ? prev.reduce((s, r) => s + r.reach, 0) : null, best: cur.length > 1 && best?.type ? (FORMAT[best.type.toUpperCase()] ?? null) : null,
  };
}

export async function collectBiz(business: Business, from: string, to: string, days: number, today: string): Promise<BizFacts> {
  const scope = { biz: [business], unassigned: false };
  const prevTo = dayAdd(from, -1), prevFrom = dayAdd(from, -days);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [cur, prev, meta, google, camps, prevCamps, byDay, last, targets, mtd, terms, content, funnel, prevFunnel, creatives] = await Promise.all([
    adsTotals(scope, from, to), adsTotals(scope, prevFrom, prevTo), adsTotals(scope, from, to, "meta"), adsTotals(scope, from, to, "google"),
    adsCampaigns(scope, from, to, 8), adsCampaigns(scope, prevFrom, prevTo, 60), adsByDay(scope, from, to), adsLastDay(scope),
    resolveTargets(business, today), adsTotals(scope, monthStart, today),
    termsAgg(business, from, to).catch(() => null), contentAgg(business, from, to, prevFrom, prevTo).catch(() => null),
    crmFunnel(business, from, to).catch(() => null), crmFunnel(business, prevFrom, prevTo).catch(() => null),
    loadCreatives(business, today).catch(() => []),
  ]);
  const campaigns: CampaignRow[] = camps.map((c) => { const p = prevCamps.find((x) => x.campaignId === c.campaignId); return { name: clip(c.name, 80), spendCents: c.spendCents, clicks: c.clicks, impressions: c.impressions, leads: c.leads, prevSpendCents: p ? p.spendCents : null, prevLeads: p ? p.leads : null }; });
  const ads: AdRow[] = creatives.filter((a) => a.spendCents > 0).sort((a, b) => b.spendCents - a.spendCents).slice(0, 6).map((a) => ({
    name: clip(a.adName, 80), spendCents: a.spendCents, impressions: a.impressions, clicks: a.clicks, leads: a.leads, frequency: a.frequency,
    ctrDropPct: a.ctrPeak && a.ctrLast7 !== null && a.ctrPeak > 0 ? Math.max(0, Math.round(((a.ctrPeak - a.ctrLast7) / a.ctrPeak) * 100)) : null,
  }));
  const dim = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const monthly = targets.values.monthlyBudgetCents;
  return {
    business, from, to, days, prevFrom, prevTo, cur, prev, byPlatform: { meta, google }, targetCplCents: targets.values.cplCents,
    budget: monthly && !targets.assumed.monthlyBudgetCents ? { monthlyCents: monthly, spentMtdCents: mtd.spendCents, dayOfMonth: Number(today.slice(8, 10)), daysInMonth: dim } : null,
    campaigns, ads, terms, content,
    funnel: funnel ? { ...funnel, prevLeads: prevFunnel?.leads ?? null } : null,
    dataDays: byDay.filter((d) => d.spendCents > 0).length, lastDay: last.lastDay,
  };
}

/** `today` is the Riga date; the period ends yesterday (the day is not over). */
export async function collectFacts(scope: "polar" | "homestory" | "all", days: number, today: string): Promise<InsightFacts> {
  const d = clampDays(days), to = dayAdd(today, -1), from = dayAdd(to, -(d - 1));
  const list: Business[] = scope === "all" ? ["polar", "homestory"] : [scope];
  return { scope, from, to, days: d, businesses: await Promise.all(list.map((b) => collectBiz(b, from, to, d, today))) };
}
