/**
 * «Сводка» маркетинга (M1-4 в минимальном виде, на данных M0): за период по выбранному бизнесу — расход (из единой точки `ads/repo`:
 * API главнее файла), заявки из рекламы по CRM (`deals`: источник `meta_lead` или заполнена кампания; без `attribution_touches`),
 * цена заявки. «Оба» (только владелец): общий расход и число заявок, цена заявки — только по каждому бизнесу отдельно, плюс строка
 * «Не распределено» (расход без бизнеса). Деньги видит только `ads.read`; без него сводка не читает рекламные таблицы вообще.
 */
import { and, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { can } from "../auth/can";
import { libraryMaterial } from "../pool/published-import";
import { adsTotals, adsTotalsByBusiness, dayAdd, type AdsTotals } from "../ads/repo";
import { fmtMoney } from "../money";
import { TZ, ymd } from "../time";
import { resolveTargets } from "./targets";
import { dayShift } from "./period";
import type { MarketingScope } from "./scope";
import { MIN_LEADS_FOR_COST } from "../numbers/cost";
import { plural } from "../numbers/phrases";

/** B6: the price of a lead exists only from `MIN_LEADS_FOR_COST` CRM leads: spend ÷ one deal is noise («цена заявки 1 086 €» at 0,32 € of the platform). */
export function cplOf(spendCents: number, leads: number): { cplCents: number | null; cplReason: string | null } {
  if (spendCents <= 0) return { cplCents: null, cplReason: null };
  if (leads < MIN_LEADS_FOR_COST) return { cplCents: null, cplReason: `${leadsWord(leads)} · цену покажем от ${MIN_LEADS_FOR_COST}` };
  return { cplCents: Math.round(spendCents / leads), cplReason: null };
}
const leadsWord = (n: number) => `${n} ${plural(n, "заявка", "заявки", "заявок")}`;

export const SUMMARY_PERIODS = [7, 14, 30] as const;
export const clampSummaryDays = (n: unknown): 7 | 14 | 30 => ((SUMMARY_PERIODS as readonly number[]).includes(Number(n)) ? Number(n) as 7 | 14 | 30 : 7);

export type BusinessSummary = {
  business: Business;
  spendCents: number; platformLeads: number; impressions: number; clicks: number;
  /** Заявки из рекламы по CRM. */
  crmAdLeads: number;
  /** Все новые сделки за период, любой источник (для сравнения). */
  crmAllLeads: number;
  /** Цена заявки по CRM, центы; `null`, если заявок меньше порога (B6: цена из одной заявки случайна) или расхода нет. */
  cplCents: number | null;
  /** Почему цены нет: «2 заявки · цену покажем от 5». */
  cplReason: string | null;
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
    const metaLeads = (await adsTotals({ biz: [b], unassigned: false }, from, to, "meta")).leads; // B1: results of Meta only, Google conversions are another measure
    blocks.push({
      business: b, spendCents: t.spendCents, platformLeads: metaLeads, impressions: t.impressions, clicks: t.clicks,
      crmAdLeads, crmAllLeads: dl?.all ?? 0, ...cplOf(t.spendCents, crmAdLeads),
      targetCplCents: targets.values.cplCents,
      budget: targets.values.monthlyBudgetCents ? { monthlyCents: targets.values.monthlyBudgetCents, spentMtdCents: mtd.spendCents, assumed: targets.assumed.monthlyBudgetCents } : null,
    });
  }
  const unassigned = scope.unassigned ? byBiz.unassigned : null;
  const total = ms.isAll ? { spendCents: blocks.reduce((a, x) => a + x.spendCents, 0) + (unassigned?.spendCents ?? 0), crmAdLeads: blocks.reduce((a, x) => a + x.crmAdLeads, 0) } : null;
  return { ...base, money: true, blocks, total, unassigned };
}

// ====================================================================== M1-4 «Обзор» (12-ux-screens §2.1): one page, blocks 1–9

import { adsByDay, adsLastDay } from "../ads/repo";
import { loadFeatureFlags } from "../auth/flags";
import { crmFunnel, adLeadsByDay, emptyFunnel, type CrmFunnel } from "./crm-funnel";
import { cardAudience, listCards, cardCounts, type CardView } from "./cards/store";
import { trackingHealth, type HealthLevel } from "../tracking/health";
import { resolvePeriod, eachDay, type MarketingParams, type Range, type ResolvedPeriod } from "./period";
import { manualSpendInRange } from "./manual-spend";

export type OverviewBanner = { tone: "bad" | "warn" | "info"; text: string; href?: string; hrefLabel?: string };
export type DayPoint = { day: string; spendCents: number; leads: number };
export type OverviewChannel = { platform: "meta" | "google"; state: "ok" | "manual" | "none"; spendCents: number; leads: number | null; cplCents: number | null; note: string };

export type BizOverview = {
  business: Business;
  funnel: CrmFunnel; prevFunnel: CrmFunnel | null;
  spendCents: number; prevSpendCents: number | null;
  platformLeads: number;
  cplCents: number | null; cplReason: string | null; targetCplCents: number | null;
  /** Revenue / spend; `null` while there is no spend or no payments. */
  returnRatio: number | null;
  series: DayPoint[]; prevSeries: DayPoint[] | null;
  channels: OverviewChannel[];
  /** «Мало данных»: the cabinet has data for fewer than 7 days or fewer than 20 clicks (§2.1 «Состояния»). */
  sufficiency: { level: "none" | "low" | "enough"; daysWithData: number; clicks: number };
  /** Last day of the ad data and whether it is a file or a cabinet (`freshness`). */
  lastDay: string | null;
  health: HealthLevel;
};

export type MaterialsBlock = { fresh: number; needDecision: number } | null;
export type Overview = {
  period: ResolvedPeriod;
  scope: MarketingScope["scope"];
  /** `false`: the role has no money (SMM, viewer without finance): money blocks are not loaded at all. */
  money: boolean;
  banners: OverviewBanner[];
  decisions: { cards: CardView[]; total: number } | null;
  blocks: BizOverview[];
  total: { spendCents: number; leads: number } | null;
  unassigned: AdsTotals | null;
  materials: MaterialsBlock;
  pendingContent: number | null;
  protection: { enabled: boolean; text: string } | null;
  competitors: { enabled: boolean; text: string } | null;
};

const MIN_DAYS = 7, MIN_CLICKS = 20;

async function bizOverview(b: Business, per: ResolvedPeriod, today: string): Promise<BizOverview> {
  const scope = { biz: [b], unassigned: false };
  const r = per.range;
  const targets = await resolveTargets(b, today);
  const [funnel, prevFunnel, totals, prevTotals, spendByDay, prevSpendByDay, leadDays, prevLeadDays, last, health, manual, metaT, googleT, googleLast, prevManual] = await Promise.all([
    crmFunnel(b, r.from, r.to), per.prev ? crmFunnel(b, per.prev.from, per.prev.to) : Promise.resolve(null),
    adsTotals(scope, r.from, r.to), per.prev ? adsTotals(scope, per.prev.from, per.prev.to) : Promise.resolve(null),
    adsByDay(scope, r.from, r.to), per.prev ? adsByDay(scope, per.prev.from, per.prev.to) : Promise.resolve(null),
    adLeadsByDay(b, r.from, r.to), per.prev ? adLeadsByDay(b, per.prev.from, per.prev.to) : Promise.resolve(null),
    adsLastDay(scope), trackingHealth(b, dayShift(today, -28), dayShift(today, -1)), manualSpendInRange(b, "google", r.from, r.to),
    adsTotals(scope, r.from, r.to, "meta"), adsTotals(scope, r.from, r.to, "google"), adsLastDay(scope, "google"),
    per.prev ? manualSpendInRange(b, "google", per.prev.from, per.prev.to) : Promise.resolve(null),
  ]);
  const mk = (range: Range, spend: { day: string; spendCents: number }[], leads: Map<string, number>): DayPoint[] => {
    const m = new Map(spend.map((x) => [x.day, x.spendCents]));
    return eachDay(range.from, range.to).map((day) => ({ day, spendCents: m.get(day) ?? 0, leads: leads.get(day) ?? 0 }));
  };
  const daysWithData = spendByDay.filter((d) => d.spendCents > 0).length;
  const lvl: BizOverview["sufficiency"]["level"] = totals.spendCents === 0 && totals.impressions === 0 ? "none" : daysWithData < MIN_DAYS || totals.clicks < MIN_CLICKS ? "low" : "enough";
  // `totals` is every platform that takes part in the sums: Google API spend (M2) is already in it, the manual Google entries only for the days the API does not cover
  const spendAll = totals.spendCents + manual.spendCents;
  const metaApi = (await adsLastDay(scope, "meta")).hasApi;
  const gDate = (d: string | null) => d?.split("-").reverse().join(".");
  const channels: OverviewChannel[] = [
    { platform: "meta", state: metaT.spendCents > 0 || metaApi ? (metaApi ? "ok" : "manual") : "none", spendCents: metaT.spendCents, leads: metaT.leads, cplCents: metaT.leads > 0 && metaT.spendCents > 0 ? Math.round(metaT.spendCents / metaT.leads) : null,
      note: metaApi ? "по данным кабинета" : metaT.spendCents > 0 ? "по файлу из Ads Manager" : "не подключено" },
    googleT.spendCents > 0 || googleLast.hasApi
      ? { platform: "google", state: "ok", spendCents: googleT.spendCents + manual.spendCents, leads: null, cplCents: null, note: manual.spendCents > 0 ? `по данным кабинета; до подключения введено вручную (до ${gDate(manual.lastTo)})` : "по данным кабинета" }
      : { platform: "google", state: manual.spendCents > 0 ? "manual" : "none", spendCents: manual.spendCents, leads: null, cplCents: null, note: manual.spendCents > 0 ? `введено вручную до ${gDate(manual.lastTo)}` : "не подключено" },
  ];
  return {
    business: b, funnel, prevFunnel, spendCents: spendAll, prevSpendCents: prevTotals ? prevTotals.spendCents + (prevManual?.spendCents ?? 0) : null,
    platformLeads: metaT.leads, ...cplOf(spendAll, funnel.leads), targetCplCents: targets.values.cplCents,
    returnRatio: spendAll > 0 && funnel.revenueCents > 0 ? funnel.revenueCents / spendAll : null,
    series: mk(r, spendByDay, leadDays), prevSeries: per.prev && prevSpendByDay && prevLeadDays ? mk(per.prev, prevSpendByDay, prevLeadDays) : null,
    channels, sufficiency: { level: lvl, daysWithData, clicks: totals.clicks }, lastDay: last.lastDay, health: health.level,
  };
}

/** Block 8: new and undecided materials of the pool (the pool lane adds «unused»). Needs `pool.read`; «Общее» (no business) only for the owner. */
async function materialsBlock(s: Session, biz: Business[], includeShared: boolean): Promise<MaterialsBlock> {
  if (!can(s, "pool.read")) return null;
  const M = schema.materialItems;
  const since = new Date(Date.now() - 30 * 86_400_000);
  const bizCond = includeShared ? or(inArray(M.business, biz), isNull(M.business)) : inArray(M.business, biz);
  const [r] = await db().select({
    fresh: sql<number>`count(*) filter (where ${M.state} in ('inbox','ready'))::int`,
    needDecision: sql<number>`count(*) filter (where ${M.state} in ('inbox','ready') and ${M.peopleState} = 'unknown')::int`,
  }).from(M).where(and(bizCond, isNull(M.deletedAt), libraryMaterial(), gte(M.createdAt, since)));
  return { fresh: r?.fresh ?? 0, needDecision: r?.needDecision ?? 0 };
}

async function pendingPosts(biz: Business[]): Promise<number> {
  if (!biz.length) return 0;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.posts).where(and(inArray(schema.posts.business, biz), inArray(schema.posts.status, ["ready", "pending_approval"])));
  return r?.n ?? 0;
}

const ruDate = (d: string) => d.split("-").reverse().slice(0, 2).join(".");

import { newFindingsCount } from "../competitors/view";
export async function loadOverview(s: Session, ms: MarketingScope, params: MarketingParams, today = ymd(new Date())): Promise<Overview> {
  const per = resolvePeriod(params, today);
  const biz = ms.biz.filter((b) => s.businesses.includes(b));
  const flags = await loadFeatureFlags();
  const money = can(s, "ads.read");
  const owner = ms.isAll && can(s, "marketing.view_all");
  const base: Overview = {
    period: per, scope: ms.scope, money, banners: [], decisions: null, blocks: [], total: null, unassigned: null, materials: null, pendingContent: null,
    protection: null, competitors: null,
  };
  if (flags["ads.competitors"] === true) {
    const n = await newFindingsCount(s, biz, today).catch(() => 0);
    base.competitors = { enabled: true, text: n > 0 ? `Новых находок по конкурентам: ${n}.` : "Новых находок по конкурентам нет." };
  }
  base.materials = await materialsBlock(s, biz, can(s, "marketing.view_all"));
  if (!money) { base.pendingContent = await pendingPosts(biz); return base; }

  base.blocks = await Promise.all(biz.map((b) => bizOverview(b, per, today)));
  if (owner) {
    const u = await adsTotalsByBusiness({ biz, unassigned: true }, per.range.from, per.range.to);
    base.unassigned = u.unassigned;
    base.total = { spendCents: base.blocks.reduce((a, x) => a + x.spendCents, 0) + u.unassigned.spendCents, leads: base.blocks.reduce((a, x) => a + x.funnel.leads, 0) };
  }
  base.protection = { enabled: flags["ads.protection"] === true, text: flags["ads.protection"] === true ? "Защита бюджета включена." : "Защита бюджета пока не включена: расход проверяйте в кабинете." };

  if (flags["marketing.assistant"] === true && cardAudience(s).allowed) {
    const [cards, counts] = await Promise.all([listCards(s, biz, { limit: 3 }), cardCounts(s, biz)]);
    base.decisions = { cards, total: counts.active };
  }
  // block 2: the strip appears only when there is a problem
  for (const b of base.blocks) {
    const who = ms.isAll ? `${b.business === "polar" ? "Polar" : "HomeStory"}: ` : "";
    if (b.lastDay && b.lastDay < dayShift(today, -3)) base.banners.push({ tone: "warn", text: `${who}данные рекламы устарели: последняя строка за ${ruDate(b.lastDay)}.`, href: "/ads", hrefLabel: "Загрузить отчёт" });
    if (b.health === "red") base.banners.push({ tone: "warn", text: `${who}заявки плохо привязываются к рекламе: выводы по CRM пока предварительные.` });
  }
  const urgent = base.decisions?.cards.find((c) => c.urgency === "urgent");
  if (urgent) base.banners.unshift({ tone: "bad", text: `Срочно: ${urgent.title}. ${urgent.observation}`, href: "/marketing/assistant", hrefLabel: "Открыть" });
  if (base.unassigned && base.unassigned.spendCents > 0) base.banners.push({ tone: "info", text: `Не распределено: ${fmtMoney(base.unassigned.spendCents)} расхода без бизнеса. Привяжите кампании.`, href: "/ads", hrefLabel: "Открыть «Реклама»" });
  return base;
}
