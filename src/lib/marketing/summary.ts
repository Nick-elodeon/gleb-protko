/**
 * «Сводка» маркетинга (M1-4 в минимальном виде, на данных M0): за период по выбранному бизнесу — расход (из единой точки `ads/repo`:
 * API главнее файла), заявки из рекламы по CRM (`deals`: источник `meta_lead` или заполнена кампания; без `attribution_touches`),
 * цена заявки. «Оба» (только владелец): общий расход и число заявок, цена заявки — только по каждому бизнесу отдельно, плюс строка
 * «Не распределено» (расход без бизнеса). Деньги видит только `ads.read`; без него сводка не читает рекламные таблицы вообще.
 */
import { and, gte, inArray, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { can } from "../auth/can";
import { adsTotals, adsTotalsByBusiness, dayAdd, type AdsTotals } from "../ads/repo";
import { TZ, ymd } from "../time";
import { resolveTargets } from "./targets";
import type { MarketingScope } from "./scope";

export const SUMMARY_PERIODS = [7, 14, 30] as const;
export const clampSummaryDays = (n: unknown): 7 | 14 | 30 => ((SUMMARY_PERIODS as readonly number[]).includes(Number(n)) ? Number(n) as 7 | 14 | 30 : 7);

export type BusinessSummary = {
  business: Business;
  spendCents: number; platformLeads: number; impressions: number; clicks: number;
  /** Заявки из рекламы по CRM. */
  crmAdLeads: number;
  /** Все новые сделки за период, любой источник (для сравнения). */
  crmAllLeads: number;
  /** Цена заявки по CRM, центы; `null`, если заявок нет. */
  cplCents: number | null;
  targetCplCents: number | null;
  budget: { monthlyCents: number; spentMtdCents: number; assumed: boolean } | null;
};
export type MarketingSummary = {
  from: string; to: string; days: number; scope: MarketingScope["scope"];
  /** `false`: у роли нет доступа к деньгам, показываются только пояснения. */
  money: boolean;
  blocks: BusinessSummary[];
  /** Только вид «Оба»: суммы расхода и заявок и «Не распределено». */
  total: { spendCents: number; crmAdLeads: number } | null;
  unassigned: AdsTotals | null;
};

const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);

export async function marketingSummary(s: Session, ms: MarketingScope, days: number, today = ymd(new Date())): Promise<MarketingSummary> {
  const d = clampSummaryDays(days);
  const from = dayAdd(today, -(d - 1)), to = today;
  const base = { from, to, days: d, scope: ms.scope };
  if (!can(s, "ads.read")) return { ...base, money: false, blocks: [], total: null, unassigned: null };
  // бизнесы — только из сессии (маркетинговая область уже пересечена с ними; ещё раз на случай прямого вызова)
  const biz = ms.biz.filter((b) => s.businesses.includes(b));
  const scope = { biz, unassigned: ms.isAll && can(s, "marketing.view_all") };
  const monthStart = `${today.slice(0, 7)}-01`;
  const [byBiz, deals] = await Promise.all([
    adsTotalsByBusiness(scope, from, to),
    biz.length ? db().select({
      business: schema.deals.business,
      adLeads: sql<number>`count(*) filter (where ${schema.deals.source} = 'meta_lead' or ${schema.deals.campaign} is not null)::int`,
      all: sql<number>`count(*)::int`,
    }).from(schema.deals).where(and(inArray(schema.deals.business, biz), gte(schema.deals.createdAt, dayStart(from)), lt(schema.deals.createdAt, dayStart(dayAdd(to, 1))))).groupBy(schema.deals.business) : Promise.resolve([]),
  ]);
  const blocks: BusinessSummary[] = [];
  for (const b of biz) {
    const t = byBiz.byBusiness[b], dl = deals.find((x) => x.business === b);
    const [targets, mtd] = await Promise.all([resolveTargets(b, today), adsTotals({ biz: [b], unassigned: false }, monthStart, today)]);
    const crmAdLeads = dl?.adLeads ?? 0;
    blocks.push({
      business: b, spendCents: t.spendCents, platformLeads: t.leads, impressions: t.impressions, clicks: t.clicks,
      crmAdLeads, crmAllLeads: dl?.all ?? 0, cplCents: crmAdLeads > 0 && t.spendCents > 0 ? Math.round(t.spendCents / crmAdLeads) : null,
      targetCplCents: targets.values.cplCents,
      budget: targets.values.monthlyBudgetCents ? { monthlyCents: targets.values.monthlyBudgetCents, spentMtdCents: mtd.spendCents, assumed: targets.assumed.monthlyBudgetCents } : null,
    });
  }
  const unassigned = scope.unassigned ? byBiz.unassigned : null;
  const total = ms.isAll ? { spendCents: blocks.reduce((a, x) => a + x.spendCents, 0) + (unassigned?.spendCents ?? 0), crmAdLeads: blocks.reduce((a, x) => a + x.crmAdLeads, 0) } : null;
  return { ...base, money: true, blocks, total, unassigned };
}
