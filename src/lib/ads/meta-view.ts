/**
 * Data of the screen «Реклама → Meta» (M1-3). Reads ONLY through `ads/repo.ts` (the view `ads_daily_v`) for money and delivery, plus
 * the structure tables (`ads_objects`, `ad_accounts`) and the new breakdown / activity tables. Permission is checked by the caller
 * BEFORE any query; the scope (businesses, «Не распределено» for the owner) comes from the session via `adScope`.
 * Money is dropped here, not hidden in the UI: `money = false` (SMM with `ads.creative.read`) never receives spend, price or results.
 */
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import type { MarketingScope } from "@/lib/marketing/scope";
import { resolveTargets } from "@/lib/marketing/targets";
import { ymd } from "@/lib/time";
import { adScope, adsByDow, adsFrequency, adsFxBlocked, adsLeafRows, adsTotals, dayAdd, metaFreshness, type AdsScope, type AdsTotals } from "./repo";
import { buildTree, filterTree, treeSummary, type ObjInfo, type TreeFilter, type TreeNode } from "./meta-tree";
import { hookRate, holdRate, median, assess, type Assessment } from "./assess";

export const META_PERIODS = ["today", "yesterday", "7d", "14d", "30d", "mtd"] as const;
export type MetaPeriod = (typeof META_PERIODS)[number];
export const PERIOD_LABEL: Record<MetaPeriod, string> = { today: "Сегодня", yesterday: "Вчера", "7d": "7 дней", "14d": "14 дней", "30d": "30 дней", mtd: "Месяц" };
export const META_VIEWS = ["campaigns", "creatives", "breakdowns", "journal"] as const;
export type MetaView = (typeof META_VIEWS)[number];
export const VIEW_LABEL: Record<MetaView, string> = { campaigns: "Кампании", creatives: "Креативы", breakdowns: "Срезы", journal: "Журнал" };

export type Period = { key: MetaPeriod; from: string; to: string; prevFrom: string; prevTo: string; days: number };

/** Days are in the time zone of the business (Riga). The previous period has the same length and ends the day before `from`. */
export function resolvePeriod(p: string | undefined, today = ymd(new Date())): Period {
  const key: MetaPeriod = (META_PERIODS as readonly string[]).includes(p ?? "") ? (p as MetaPeriod) : "14d";
  let from = today, to = today;
  if (key === "yesterday") from = to = dayAdd(today, -1);
  else if (key === "7d") from = dayAdd(today, -6);
  else if (key === "14d") from = dayAdd(today, -13);
  else if (key === "30d") from = dayAdd(today, -29);
  else if (key === "mtd") from = `${today.slice(0, 8)}01`;
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return { key, from, to, prevFrom: dayAdd(from, -days), prevTo: dayAdd(from, -1), days };
}

/** Who sees what: `money` = spend and price (owner, manager, a viewer with the finance flag); `creativesOnly` = an SMM with `ads.creative.read`. */
export function accessOf(s: Session): { full: boolean; money: boolean; creativesOnly: boolean; any: boolean } {
  const full = can(s, "ads.read");
  const money = full || s.flags.finance === true;
  const creatives = can(s, "ads.creative.read");
  return { full, money, creativesOnly: !full && creatives, any: full || creatives };
}

// ------------------------------------------------------------------ connection strip

export type ConnectionInfo = {
  state: "connected" | "broken" | "none";
  accounts: { name: string; externalId: string; currency: string; timezone: string; syncedAt: Date | null; choice: string; lastError: string | null }[];
  apiLastDay: string | null; apiSyncedAt: Date | null; csvLastDay: string | null;
  fxBlocked: { currency: string; days: number }[];
};

export async function loadConnection(scope: AdsScope, isOwner: boolean): Promise<ConnectionInfo> {
  const [cred] = await db().select({ status: schema.integrationCredentials.status }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "meta_ads"), sql`${schema.integrationCredentials.status} <> 'revoked'`)).orderBy(desc(schema.integrationCredentials.createdAt)).limit(1);
  const accs = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "meta"), eq(schema.adAccounts.syncEnabled, true)));
  // a cabinet is shown to those whose business it serves (a mixed cabinet, `default_business` null, to everybody with a scope)
  const mine = accs.filter((a) => !a.defaultBusiness || scope.biz.includes(a.defaultBusiness));
  const fr = await metaFreshness(scope);
  return {
    state: !cred ? "none" : cred.status === "active" ? "connected" : "broken",
    accounts: mine.map((a) => ({ name: a.name, externalId: a.externalId, currency: a.currency, timezone: a.timezone, syncedAt: a.syncedAt, choice: a.defaultBusiness ?? "prefix", lastError: isOwner ? a.lastError : null })),
    apiLastDay: fr.apiLastDay, apiSyncedAt: fr.apiSyncedAt, csvLastDay: fr.csvLastDay, fxBlocked: await adsFxBlocked(scope),
  };
}

// ------------------------------------------------------------------ CRM

export type CrmLeads = { total: number; byCampaign: Map<string, number>; unlinked: number };

/** Deals the CRM got from Meta in the period: lead forms (`source = meta_lead`) and deals whose `campaign` names an ad campaign. No touches yet (M6). */
export async function crmLeadsForMeta(biz: Business[], from: string, to: string, campaigns: { id: string; name: string }[]): Promise<CrmLeads> {
  if (!biz.length) return { total: 0, byCampaign: new Map(), unlinked: 0 };
  const a = fromZonedTime(`${from}T00:00:00`, "Europe/Riga"), b = fromZonedTime(`${dayAdd(to, 1)}T00:00:00`, "Europe/Riga");
  const rows = await db().select({ source: schema.deals.source, campaign: schema.deals.campaign }).from(schema.deals)
    .where(and(inArray(schema.deals.business, biz), gte(schema.deals.createdAt, a), lt(schema.deals.createdAt, b))).limit(10_000);
  const byKey = new Map<string, string>();
  for (const c of campaigns) { byKey.set(c.id, c.id); if (c.name) byKey.set(c.name.toLowerCase(), c.id); }
  const by = new Map<string, number>();
  let total = 0, unlinked = 0;
  for (const r of rows) {
    const id = r.campaign ? byKey.get(r.campaign.trim().toLowerCase()) ?? byKey.get(r.campaign.trim()) : undefined;
    if (id) { by.set(id, (by.get(id) ?? 0) + 1); total++; }
    else if (r.source === "meta_lead") { total++; unlinked++; }
  }
  return { total, byCampaign: by, unlinked };
}

// ------------------------------------------------------------------ the screen

export type MetaScreen = {
  period: Period;
  access: ReturnType<typeof accessOf>;
  connection: ConnectionInfo;
  totals: AdsTotals; prev: AdsTotals | null;
  frequency: number | null;
  crm: CrmLeads;
  tree: TreeNode[]; summary: ReturnType<typeof treeSummary>; filtered: TreeNode[];
  targetCplByBiz: Partial<Record<Business, number | null>>;
  /** Owner only: campaigns that belong to no business yet. */
  unassignedCampaigns: number;
};

async function objectInfo(ids: string[]): Promise<Map<string, ObjInfo>> {
  const m = new Map<string, ObjInfo>();
  for (let i = 0; i < ids.length; i += 800) {
    const part = ids.slice(i, i + 800);
    if (!part.length) continue;
    const rows = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "meta"), inArray(schema.adsObjects.externalId, part)));
    for (const r of rows) m.set(r.externalId, { externalId: r.externalId, level: r.level as ObjInfo["level"], name: r.name, status: r.status, effectiveStatus: r.effectiveStatus, learningState: r.learningState, budgetDailyCents: r.budgetDailyCents, budgetLifetimeCents: r.budgetLifetimeCents, budgetResource: r.budgetResource, business: r.business, namingOk: r.namingOk, lang: r.lang, objective: r.objective });
  }
  return m;
}

/** Active campaigns of the scope that delivered nothing in the period (so «нет показов» is visible, not silent). */
async function idleCampaigns(scope: AdsScope, exclude: Set<string>): Promise<ObjInfo[]> {
  const cond = or(scope.biz.length ? inArray(schema.adsObjects.business, scope.biz) : undefined, scope.unassigned ? isNull(schema.adsObjects.business) : undefined);
  if (!cond) return [];
  const rows = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "meta"), eq(schema.adsObjects.level, "campaign"), isNull(schema.adsObjects.removedAt), eq(schema.adsObjects.effectiveStatus, "ACTIVE"), cond)).limit(200);
  return rows.filter((r) => !exclude.has(r.externalId)).map((r) => ({ externalId: r.externalId, level: "campaign" as const, name: r.name, status: r.status, effectiveStatus: r.effectiveStatus, learningState: r.learningState, budgetDailyCents: r.budgetDailyCents, budgetLifetimeCents: r.budgetLifetimeCents, budgetResource: r.budgetResource, business: r.business, namingOk: r.namingOk, lang: r.lang, objective: r.objective }));
}

export async function loadMetaScreen(s: Session, ms: MarketingScope, q: { p?: string; cmp?: string; filter?: TreeFilter }, today = ymd(new Date())): Promise<MetaScreen> {
  const access = accessOf(s);
  const period = resolvePeriod(q.p, today);
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const [connection, totals, prev, leaves, freq] = await Promise.all([
    loadConnection(scope, s.role === "owner"),
    adsTotals(scope, period.from, period.to, "meta"),
    q.cmp === "off" ? Promise.resolve(null) : adsTotals(scope, period.prevFrom, period.prevTo, "meta"),
    adsLeafRows(scope, period.from, period.to),
    adsFrequency(scope, period.from, period.to),
  ]);
  const ids = [...new Set(leaves.flatMap((r) => [r.campaignId, ...(r.adsetId ? [r.adsetId] : []), r.adId]))];
  const info = await objectInfo(ids);
  const idle = await idleCampaigns(scope, new Set(leaves.map((r) => r.campaignId)));
  const campaigns = [...new Set(leaves.map((r) => r.campaignId))].map((id) => ({ id, name: info.get(id)?.name ?? leaves.find((r) => r.campaignId === id)?.campaignName ?? "" }));
  for (const c of idle) campaigns.push({ id: c.externalId, name: c.name });
  const crm = await crmLeadsForMeta(scope.biz, period.from, period.to, campaigns);
  const targetCplByBiz: Partial<Record<Business, number | null>> = {};
  for (const b of scope.biz) targetCplByBiz[b] = (await resolveTargets(b)).values.cplCents;
  const tree = buildTree(leaves, { info, money: access.money, targetCpl: (b) => (b ? targetCplByBiz[b] ?? null : null), frequencyByCampaign: freq.byCampaign, crmByCampaign: crm.byCampaign, idleCampaigns: idle });
  return {
    period, access, connection, totals: access.money ? totals : { spendCents: 0, impressions: totals.impressions, clicks: totals.clicks, leads: 0 },
    prev: prev && (access.money ? prev : { spendCents: 0, impressions: prev.impressions, clicks: prev.clicks, leads: 0 }),
    frequency: freq.overall, crm: access.money ? crm : { total: 0, byCampaign: new Map(), unlinked: 0 },
    tree, summary: treeSummary(tree), filtered: filterTree(tree, q.filter ?? {}), targetCplByBiz,
    unassignedCampaigns: s.role === "owner" ? (await db().select({ n: sql<number>`count(*)::int` }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "meta"), eq(schema.adsObjects.level, "campaign"), isNull(schema.adsObjects.business), isNull(schema.adsObjects.removedAt))))[0].n : 0,
  };
}

// ------------------------------------------------------------------ creatives

export type CreativeCard = {
  adId: string; name: string; campaignName: string | null; business: Business | null; lang: string | null; format: string | null; thumbnailUrl: string | null; title: string | null;
  impressions: number; ctr: number | null; hook: number | null; hold: number | null;
  ctrVsMedian: number | null; hookVsMedian: number | null;
  spendCents: number | null; leads: number | null; cplCents: number | null; assessment: Assessment | null;
  enough: boolean;
};

export async function loadCreatives(s: Session, ms: MarketingScope, q: { p?: string }, today = ymd(new Date())): Promise<{ cards: CreativeCard[]; hasVideoFields: boolean; medianCtr: number | null; medianHook: number | null; access: ReturnType<typeof accessOf> }> {
  const access = accessOf(s);
  const period = resolvePeriod(q.p, today);
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const leaves = await adsLeafRows(scope, period.from, period.to);
  const info = await objectInfo([...new Set(leaves.flatMap((r) => [r.adId, r.campaignId]))]);
  const adRows = await db().select({ id: schema.adsObjects.externalId, creative: schema.adsObjects.creative }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, "meta"), eq(schema.adsObjects.level, "ad"), inArray(schema.adsObjects.externalId, leaves.map((r) => r.adId).slice(0, 1500))));
  const creative = new Map(adRows.map((r) => [r.id, r.creative]));
  const targets: Partial<Record<Business, number | null>> = {};
  for (const b of scope.biz) targets[b] = (await resolveTargets(b)).values.cplCents;
  const hasVideo = leaves.some((r) => r.hasVideo);
  // medians of the account's OWN ads with enough delivery (not world benchmarks)
  const base = leaves.filter((r) => r.impressions >= 1000);
  const mCtr = median(base.map((r) => (r.linkClicks || r.clicks) / r.impressions));
  const mHook = median(base.flatMap((r) => (r.hasVideo ? [r.video3s / r.impressions] : [])));
  const cards: CreativeCard[] = leaves.map((r) => {
    const c = creative.get(r.adId);
    const ctr = r.impressions > 0 ? (r.linkClicks || r.clicks) / r.impressions : null;
    const hook = hookRate(r.video3s, r.impressions, r.hasVideo), hold = holdRate(r.videoThruplay, r.video3s, r.hasVideo);
    const biz = r.business;
    const a = assess({ spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads, days: r.days, targetCplCents: biz ? targets[biz] ?? null : null, status: info.get(r.adId)?.effectiveStatus ?? null, learningState: info.get(r.adId)?.learningState ?? null });
    return {
      adId: r.adId, name: info.get(r.adId)?.name || r.adName || r.adId, campaignName: info.get(r.campaignId)?.name ?? r.campaignName, business: biz, lang: info.get(r.campaignId)?.lang ?? null,
      format: c?.format ?? (r.hasVideo ? "video" : null), thumbnailUrl: c?.thumbnailUrl ?? null, title: c?.title ?? null,
      impressions: r.impressions, ctr, hook, hold, ctrVsMedian: ctr != null && mCtr ? ctr / mCtr : null, hookVsMedian: hook != null && mHook ? hook / mHook : null,
      spendCents: access.money ? r.spendCents : null, leads: access.money ? r.leads : null, cplCents: access.money && r.leads > 0 ? Math.round(r.spendCents / r.leads) : null,
      assessment: access.money ? a : null, enough: a.enough || r.impressions >= 1000,
    };
  });
  // best first among ads with enough data (by price of a lead when money is visible, by CTR otherwise); the rest after them
  cards.sort((p, q2) => Number(q2.enough) - Number(p.enough) || (access.money && p.cplCents != null && q2.cplCents != null ? p.cplCents - q2.cplCents : (q2.ctr ?? 0) - (p.ctr ?? 0)));
  return { cards, hasVideoFields: hasVideo, medianCtr: mCtr, medianHook: mHook, access };
}

// ------------------------------------------------------------------ breakdowns

export type BreakdownRow = { value: string; spendCents: number | null; impressions: number; clicks: number; leads: number | null; fewData: boolean };

/** Period sums by one dimension (age/gender, placement, device, region); money in EUR by the daily rate; a segment under 1 000 impressions is marked. */
export async function loadBreakdown(s: Session, ms: MarketingScope, dimension: "age_gender" | "placement" | "device" | "region", q: { p?: string }, today = ymd(new Date())): Promise<BreakdownRow[]> {
  const access = accessOf(s);
  const period = resolvePeriod(q.p, today);
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  if (!scope.biz.length && !scope.unassigned) return [];
  const bizCond = [scope.biz.length ? sql`b.business in (${sql.join(scope.biz.map((x) => sql`${x}`), sql`, `)})` : null, scope.unassigned ? sql`b.business is null` : null].filter(Boolean) as ReturnType<typeof sql>[];
  const rows = await db().execute(sql`
    select b.value as value,
      coalesce(sum(case when b.currency = 'EUR' then b.spend_cents when f.rate is not null then round(b.spend_cents / f.rate) else 0 end), 0)::int as spend,
      coalesce(sum(b.impressions), 0)::int as impressions, coalesce(sum(b.clicks), 0)::int as clicks, coalesce(sum(b.leads), 0)::int as leads
    from ads_breakdowns_daily b
    left join lateral (select x.rate from fx_daily x where x.currency = b.currency and x.day <= b.date and x.day >= b.date - 10 order by x.day desc limit 1) f on true
    where b.platform = 'meta' and b.dimension = ${dimension} and b.date >= ${period.from} and b.date <= ${period.to} and (${sql.join(bizCond, sql` or `)})
    group by b.value order by 2 desc, 3 desc limit 60`);
  return (rows as unknown as { value: string; spend: number; impressions: number; clicks: number; leads: number }[]).map((r) => ({
    value: r.value, spendCents: access.money ? r.spend : null, impressions: r.impressions, clicks: r.clicks, leads: access.money ? r.leads : null, fewData: r.impressions < 1000,
  }));
}

export async function loadDow(s: Session, ms: MarketingScope, q: { p?: string }, today = ymd(new Date())) {
  const access = accessOf(s);
  const period = resolvePeriod(q.p, today);
  const rows = await adsByDow(adScope(s, ms.isAll ? "all" : ms.scope), period.from, period.to);
  return rows.map((r) => ({ dow: r.dow, spendCents: access.money ? r.spendCents : null, impressions: r.impressions, clicks: r.clicks, leads: access.money ? r.leads : null, fewData: r.impressions < 1000 }));
}

// ------------------------------------------------------------------ journal

export type JournalItem = { id: string; at: Date; category: string; eventType: string; objectName: string | null; objectId: string | null; business: Business | null; actor: string | null; label: string | null; outsidePanel: boolean };

export async function loadJournal(s: Session, ms: MarketingScope): Promise<JournalItem[]> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const cond = or(scope.biz.length ? inArray(schema.adsActivity.business, scope.biz) : undefined, scope.unassigned ? isNull(schema.adsActivity.business) : undefined);
  if (!cond) return [];
  const rows = await db().select().from(schema.adsActivity).where(and(eq(schema.adsActivity.platform, "meta"), cond)).orderBy(desc(schema.adsActivity.occurredAt)).limit(100);
  return rows.map((r) => ({
    id: r.id, at: r.occurredAt, category: r.category, eventType: r.eventType, objectName: r.objectName, objectId: r.objectId, business: r.business,
    actor: typeof r.data?.actor === "string" ? r.data.actor : null, label: typeof r.data?.label === "string" ? r.data.label : null,
    // from the cabinet change log (`source = meta`) = a change made outside the panel; the rest are entries the team typed by hand. Panel actions arrive with M3 (`ads_actions`)
    outsidePanel: r.data?.source === "meta",
  }));
}
