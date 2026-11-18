/**
 * Data of the screen «Реклама → Google» (M2-3, MARKETING-PLAN C.1 items 1–10). READ ONLY: nothing here writes to a cabinet or offers a button
 * that does. Money and delivery come from `ads_stats_daily` (Google API rows; campaign rows are the totals, lower levels are detail),
 * the structure from `ads_objects`. The permission is checked by the caller BEFORE any query; the business scope is the session's.
 */
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import type { MarketingScope } from "@/lib/marketing/scope";
import { resolveTargets } from "@/lib/marketing/targets";
import { ymd } from "@/lib/time";
import { adScope, adsTotals, dayAdd, type AdsScope, type AdsTotals } from "./repo";
import { accessOf, resolvePeriod, crmLeadsForMeta, type Period, type JournalItem } from "./meta-view";
import { googleOpsState, type OpsState } from "./sync/google";
import { classifyRecommendation, VERDICT_LABEL } from "./google-recommendations";
import { loadConflicts, type Conflict } from "@/lib/kw/conflicts";
import { effectiveLabel } from "./search-terms";
import type { TermLabel } from "@/lib/db/schema/ads-google";

export { accessOf, resolvePeriod };
export const GOOGLE_VIEWS = ["campaigns", "segments", "negatives", "recs", "journal"] as const;
export type GoogleView = (typeof GOOGLE_VIEWS)[number];
export const GOOGLE_VIEW_LABEL: Record<GoogleView, string> = { campaigns: "Кампании", segments: "Сегменты", negatives: "Минус-слова", recs: "Рекомендации Google", journal: "Журнал" };

const S = () => schema.adsStatsDaily;
const statsScope = (scope: AdsScope) => or(scope.biz.length ? inArray(S().business, scope.biz) : undefined, scope.unassigned ? isNull(S().business) : undefined);

// ------------------------------------------------------------------ connection strip (item 1)
export type GoogleConnection = {
  state: "connected" | "broken" | "none" | "script";
  /** Access level of the Cloud project as found at connection: production works, test means no real data. */
  accessLevel: "production" | "test" | null;
  tier: string;
  ops: OpsState;
  accounts: { name: string; externalId: string; currency: string; timezone: string; syncedAt: Date | null; choice: string; lastError: string | null; accessLevel: string | null; scriptAt: Date | null }[];
  autoApply: { on: boolean; types: string[]; checkedAt: string | null } | null;
  lastDay: string | null;
};

/** Time of the last accepted ingest of the Google Ads Script feed (null: not a script cabinet or nothing received yet). */
const scriptAtOf = (a: { meta: unknown }): Date | null => { const m = a.meta as { mode?: string; lastIngestAt?: string } | null; return m?.mode === "script" && m.lastIngestAt ? new Date(m.lastIngestAt) : null; };

export async function loadGoogleConnection(scope: AdsScope, isOwner: boolean): Promise<GoogleConnection> {
  const [cred] = await db().select({ status: schema.integrationCredentials.status, meta: schema.integrationCredentials.meta }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "google_ads"), sql`${schema.integrationCredentials.status} <> 'revoked'`)).orderBy(desc(schema.integrationCredentials.createdAt)).limit(1);
  const accs = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "google"), eq(schema.adAccounts.syncEnabled, true)));
  const mine = accs.filter((a) => !a.defaultBusiness || scope.biz.includes(a.defaultBusiness));
  const [last] = await db().select({ d: sql<string | null>`max(${S().date})::text` }).from(S()).where(and(eq(S().platform, "google"), statsScope(scope)));
  const auto = mine.map((a) => (a.meta as { autoApply?: { on: boolean; types: string[]; checkedAt?: string } } | null)?.autoApply).find((x) => x?.on) ?? null;
  const ops = await googleOpsState();
  const level = mine.some((a) => a.accessLevel === "test") ? "test" : mine.length ? "production" : null;
  return {
    state: !cred ? (mine.some((a) => (a.meta as { mode?: string } | null)?.mode === "script") ? "script" : "none") : cred.status === "active" ? "connected" : "broken", accessLevel: level, tier: ops.tier, ops,
    accounts: mine.map((a) => ({ name: a.name, externalId: a.externalId, currency: a.currency, timezone: a.timezone, syncedAt: a.syncedAt, choice: a.defaultBusiness ?? "prefix", lastError: isOwner ? a.lastError : null, accessLevel: a.accessLevel ?? null, scriptAt: scriptAtOf(a) })),
    autoApply: auto ? { on: true, types: auto.types ?? [], checkedAt: auto.checkedAt ?? null } : null, lastDay: last?.d ?? null,
  };
}

// ------------------------------------------------------------------ KPI (item 3)
export type GoogleExtra = { searchIs: number | null; budgetLostIs: number | null; rankLostIs: number | null; invalidClicks: number; invalidShare: number | null; conversions: number; conversionsValueCents: number };

async function extraMetrics(scope: AdsScope, from: string, to: string): Promise<GoogleExtra> {
  const [r] = await db().select({
    impr: sql<number>`coalesce(sum(${S().impressions}), 0)::float`,
    isW: sql<number>`coalesce(sum(${S().searchIs} * ${S().impressions}), 0)::float`, isImp: sql<number>`coalesce(sum(${S().impressions}) filter (where ${S().searchIs} is not null), 0)::float`,
    lostB: sql<number>`coalesce(sum(${S().searchBudgetLostIs} * ${S().impressions}), 0)::float`, lostBImp: sql<number>`coalesce(sum(${S().impressions}) filter (where ${S().searchBudgetLostIs} is not null), 0)::float`,
    lostR: sql<number>`coalesce(sum(${S().searchRankLostIs} * ${S().impressions}), 0)::float`, lostRImp: sql<number>`coalesce(sum(${S().impressions}) filter (where ${S().searchRankLostIs} is not null), 0)::float`,
    inv: sql<number>`coalesce(sum(${S().invalidClicks}), 0)::int`, clicks: sql<number>`coalesce(sum(${S().clicks}), 0)::int`,
    conv: sql<number>`coalesce(sum(${S().conversions}), 0)::float`, convVal: sql<number>`coalesce(sum(${S().conversionsValueCents}), 0)::int`,
  }).from(S()).where(and(eq(S().platform, "google"), eq(S().level, "campaign"), eq(S().source, "api"), gte(S().date, from), lte(S().date, to), statsScope(scope)));
  const w = (a: number, b: number) => (b > 0 ? a / b : null);
  return { searchIs: w(r.isW, r.isImp), budgetLostIs: w(r.lostB, r.lostBImp), rankLostIs: w(r.lostR, r.lostRImp), invalidClicks: r.inv, invalidShare: r.clicks > 0 && r.inv > 0 ? r.inv / r.clicks : null, conversions: r.conv, conversionsValueCents: r.convVal };
}

// ------------------------------------------------------------------ tree (item 4, 6)
export type GoogleNode = {
  id: string; level: "campaign" | "ad_group" | "ad" | "keyword" | "asset_group"; name: string; status: string | null; channelType: string | null; bidStrategy: string | null;
  budgetDailyCents: number | null; budgetShared: boolean; matchType: string | null; business: Business | null;
  spendCents: number; impressions: number; clicks: number; conversions: number; crmLeads: number | null;
  searchIs: number | null; budgetLostIs: number | null; rankLostIs: number | null; topImpPct: number | null; absTopImpPct: number | null;
  qs: { score: number | null; ctr: string | null; relevance: string | null; landing: string | null } | null;
  enough: boolean; light: "green" | "yellow" | "red" | "grey"; lightText: string;
  children: GoogleNode[];
};

const ENOUGH_CLICKS = 100;
export function lightOf(n: Pick<GoogleNode, "spendCents" | "clicks" | "crmLeads">, tCpl: number | null): { enough: boolean; light: GoogleNode["light"]; text: string } {
  const enough = n.clicks >= ENOUGH_CLICKS;
  if (!enough) return { enough, light: "grey", text: "Данных мало: вывода нет." };
  if (!tCpl || n.crmLeads === null) return { enough, light: "grey", text: "Нет цели цены заявки или связи с CRM." };
  if (n.crmLeads === 0) return { enough, light: n.spendCents >= 3 * tCpl ? "red" : "yellow", text: n.spendCents >= 3 * tCpl ? "Потрачено больше трёх целевых цен, заявок в CRM нет." : "Заявок в CRM пока нет." };
  const cpl = n.spendCents / n.crmLeads;
  return cpl <= tCpl ? { enough, light: "green", text: "Цена заявки в цели." } : cpl <= 2 * tCpl ? { enough, light: "yellow", text: "Цена заявки выше цели." } : { enough, light: "red", text: "Цена заявки больше двух целей." };
}

const LEVELS = ["campaign", "ad_group", "ad", "keyword", "asset_group"] as const;

async function loadTree(scope: AdsScope, period: Period, crmBy: Map<string, number>, tCpl: Partial<Record<Business, number | null>>): Promise<GoogleNode[]> {
  const O = schema.adsObjects;
  const rows = await db().select({
    id: S().objectExternalId, level: S().level, spend: sql<number>`sum(${S().spendCents})::int`, impressions: sql<number>`sum(${S().impressions})::int`, clicks: sql<number>`sum(${S().clicks})::int`,
    conv: sql<number>`coalesce(sum(${S().conversions}), 0)::float`,
    isW: sql<number | null>`sum(${S().searchIs} * ${S().impressions}) filter (where ${S().searchIs} is not null)::float / nullif(sum(${S().impressions}) filter (where ${S().searchIs} is not null), 0)`,
    lostB: sql<number | null>`sum(${S().searchBudgetLostIs} * ${S().impressions}) filter (where ${S().searchBudgetLostIs} is not null)::float / nullif(sum(${S().impressions}) filter (where ${S().searchBudgetLostIs} is not null), 0)`,
    lostR: sql<number | null>`sum(${S().searchRankLostIs} * ${S().impressions}) filter (where ${S().searchRankLostIs} is not null)::float / nullif(sum(${S().impressions}) filter (where ${S().searchRankLostIs} is not null), 0)`,
    top: sql<number | null>`avg(${S().topImpPct})::float`, absTop: sql<number | null>`avg(${S().absTopImpPct})::float`,
  }).from(S()).where(and(eq(S().platform, "google"), eq(S().source, "api"), inArray(S().level, [...LEVELS]), gte(S().date, period.from), lte(S().date, period.to), statsScope(scope)))
    .groupBy(S().objectExternalId, S().level).limit(20_000);
  const ids = rows.map((r) => r.id);
  const objs = new Map<string, typeof O.$inferSelect>();
  for (let i = 0; i < ids.length; i += 800) for (const o of await db().select().from(O).where(and(eq(O.platform, "google"), inArray(O.externalId, ids.slice(i, i + 800))))) objs.set(`${o.level}:${o.externalId}`, o);
  const qs = ids.length ? await db().select().from(schema.adsKeywordDaily).where(and(inArray(schema.adsKeywordDaily.objectExternalId, ids), gte(schema.adsKeywordDaily.date, dayAdd(period.to, -7)))).orderBy(desc(schema.adsKeywordDaily.date)) : [];
  const qsBy = new Map<string, (typeof qs)[number]>();
  for (const q of qs) if (!qsBy.has(q.objectExternalId)) qsBy.set(q.objectExternalId, q);

  const nodes = new Map<string, GoogleNode>();
  for (const r of rows) {
    const o = objs.get(`${r.level}:${r.id}`);
    if (!o) continue;
    const q = qsBy.get(r.id);
    const n: GoogleNode = {
      id: r.id, level: r.level as GoogleNode["level"], name: o.level === "keyword" ? (o.keywordText ?? o.name) : o.name, status: o.status, channelType: o.level === "campaign" ? o.objective : null, bidStrategy: o.bidStrategy,
      budgetDailyCents: o.budgetDailyCents, budgetShared: o.budgetShared, matchType: o.matchType, business: o.business,
      spendCents: r.spend, impressions: r.impressions, clicks: r.clicks, conversions: r.conv, crmLeads: r.level === "campaign" ? crmBy.get(r.id) ?? 0 : null,
      searchIs: r.isW, budgetLostIs: r.lostB, rankLostIs: r.lostR, topImpPct: r.top, absTopImpPct: r.absTop,
      qs: o.level === "keyword" && q ? { score: q.qualityScore, ctr: q.qsCtr, relevance: q.qsAdRelevance, landing: q.qsLanding } : null,
      enough: false, light: "grey", lightText: "", children: [],
    };
    const l = lightOf(n, o.business ? tCpl[o.business] ?? null : null);
    n.enough = l.enough; n.light = l.light; n.lightText = l.text;
    nodes.set(`${n.level}:${n.id}`, n);
  }
  const roots: GoogleNode[] = [];
  for (const [key, n] of nodes) {
    const o = objs.get(key)!;
    const parent = n.level === "campaign" ? null
      : n.level === "ad_group" || n.level === "asset_group" ? nodes.get(`campaign:${o.campaignExternalId}`)
      : nodes.get(`ad_group:${o.parentExternalId}`) ?? nodes.get(`campaign:${o.campaignExternalId}`);
    if (parent) parent.children.push(n); else if (n.level === "campaign") roots.push(n);
  }
  const sort = (xs: GoogleNode[]) => { xs.sort((a, b) => b.spendCents - a.spendCents || a.name.localeCompare(b.name)); xs.forEach((x) => sort(x.children)); };
  sort(roots);
  return roots;
}

export type GoogleScreen = {
  period: Period; access: ReturnType<typeof accessOf>; connection: GoogleConnection;
  totals: AdsTotals; prev: AdsTotals | null; extra: GoogleExtra;
  crmTotal: number; tree: GoogleNode[]; unassignedCampaigns: number;
  targetCplByBiz: Partial<Record<Business, number | null>>;
};

export async function loadGoogleScreen(s: Session, ms: MarketingScope, q: { p?: string; cmp?: string }, today = ymd(new Date())): Promise<GoogleScreen> {
  const access = accessOf(s);
  const period = resolvePeriod(q.p, today);
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const [connection, totals, prev, extra] = await Promise.all([
    loadGoogleConnection(scope, s.role === "owner"),
    adsTotals(scope, period.from, period.to, "google"),
    q.cmp === "off" ? Promise.resolve(null) : adsTotals(scope, period.prevFrom, period.prevTo, "google"),
    extraMetrics(scope, period.from, period.to),
  ]);
  const targetCplByBiz: GoogleScreen["targetCplByBiz"] = {};
  for (const b of scope.biz) targetCplByBiz[b] = (await resolveTargets(b, today)).values.cplCents;
  const names = await db().select({ id: schema.adsObjects.externalId, name: schema.adsObjects.name }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "campaign"), isNull(schema.adsObjects.removedAt), or(scope.biz.length ? inArray(schema.adsObjects.business, scope.biz) : undefined, scope.unassigned ? isNull(schema.adsObjects.business) : undefined)));
  const crm = await crmLeadsForMeta(scope.biz, period.from, period.to, names);
  const tree = await loadTree(scope, period, crm.byCampaign, targetCplByBiz);
  const [{ n: unassigned }] = scope.unassigned ? await db().select({ n: sql<number>`count(*)::int` }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "campaign"), isNull(schema.adsObjects.business), isNull(schema.adsObjects.removedAt))) : [{ n: 0 }];
  // `crmLeadsForMeta` also counts Meta lead-form deals as «unlinked»: for Google only the deals that name a Google campaign count
  const crmTotal = [...crm.byCampaign.values()].reduce((a, b) => a + b, 0);
  return { period, access, connection, totals, prev, extra, crmTotal, tree, unassignedCampaigns: unassigned, targetCplByBiz };
}

// ------------------------------------------------------------------ segments (item 8)
export type Segments = {
  device: { value: string; spendCents: number; clicks: number; conversions: number }[];
  geo: { value: string; spendCents: number; clicks: number; conversions: number }[];
  /** [dow 0..6 (Sun..Sat)][hour 0..23]; dollars in cents, conversions of Google (справочно). */
  heat: { dow: number; hour: number; spendCents: number; clicks: number; conversions: number }[];
  weeks: number;
};

export async function loadSegments(s: Session, ms: MarketingScope, q: { p?: string }, today = ymd(new Date())): Promise<Segments> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const period = resolvePeriod(q.p, today);
  const H = schema.adsBreakdownsDaily;
  const cond = or(scope.biz.length ? inArray(H.business, scope.biz) : undefined, scope.unassigned ? isNull(H.business) : undefined);
  if (!cond) return { device: [], geo: [], heat: [], weeks: 0 };
  const by = async (dim: "device" | "geo") => (await db().select({ value: H.value, spend: sql<number>`sum(${H.spendCents})::int`, clicks: sql<number>`sum(${H.clicks})::int`, conv: sql<number>`sum(${H.leads})::int` }).from(H)
    .where(and(eq(H.platform, "google"), eq(H.dimension, dim), gte(H.date, period.from), lte(H.date, period.to), cond)).groupBy(H.value).orderBy(desc(sql`sum(${H.spendCents})`)).limit(20)).map((r) => ({ value: r.value, spendCents: r.spend, clicks: r.clicks, conversions: r.conv }));
  // the heat map takes at least 4 weeks (G11 needs them), whatever the period of the screen
  const from = dayAdd(today, -56);
  const heat = await db().select({ dow: sql<number>`extract(dow from ${H.date})::int`, hour: sql<number>`${H.value}::int`, spend: sql<number>`sum(${H.spendCents})::int`, clicks: sql<number>`sum(${H.clicks})::int`, conv: sql<number>`sum(${H.leads})::int`, days: sql<number>`count(distinct ${H.date})::int` })
    .from(H).where(and(eq(H.platform, "google"), eq(H.dimension, "hour"), gte(H.date, from), lte(H.date, dayAdd(today, -1)), cond)).groupBy(sql`extract(dow from ${H.date})`, H.value);
  const dayCount = await db().select({ n: sql<number>`count(distinct ${H.date})::int` }).from(H).where(and(eq(H.platform, "google"), eq(H.dimension, "hour"), gte(H.date, from), cond));
  return { device: await by("device"), geo: await by("geo"), heat: heat.map((h) => ({ dow: h.dow, hour: h.hour, spendCents: h.spend, clicks: h.clicks, conversions: h.conv })), weeks: Math.floor((dayCount[0]?.n ?? 0) / 7) };
}

// ------------------------------------------------------------------ negatives (item 7)
export type NegativesScreen = {
  negatives: { id: string; level: string; text: string; matchType: string; status: string; source: string; setName: string | null; target: string; attached: number }[];
  conflicts: Conflict[];
};
export async function loadNegatives(s: Session, ms: MarketingScope): Promise<NegativesScreen> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const N = schema.adsNegatives;
  const cond = or(scope.biz.length ? inArray(N.business, scope.biz) : undefined, scope.unassigned ? isNull(N.business) : undefined);
  if (!cond) return { negatives: [], conflicts: [] };
  const rows = await db().select().from(N).where(and(eq(N.platform, "google"), cond)).orderBy(N.level, N.text).limit(1000);
  const conflicts: Conflict[] = [];
  for (const b of scope.biz) conflicts.push(...await loadConflicts(b));
  return { negatives: rows.map((n) => ({ id: n.id, level: n.level, text: n.text, matchType: n.matchType, status: n.status, source: n.source, setName: n.setName, target: n.targetExternalId, attached: n.attachedCampaigns.length })), conflicts };
}

// ------------------------------------------------------------------ recommendations (item 9)
export type RecRow = { id: string; type: string; verdict: "safe" | "disputed" | "ignore"; verdictLabel: string; reason: string; objectId: string; business: Business | null; fetchedAt: Date };
export async function loadRecommendations(s: Session, ms: MarketingScope): Promise<RecRow[]> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const R = schema.googleRecommendations;
  const cond = or(scope.biz.length ? inArray(R.business, scope.biz) : undefined, scope.unassigned ? isNull(R.business) : undefined);
  if (!cond) return [];
  const rows = await db().select().from(R).where(cond).orderBy(desc(R.fetchedAt)).limit(200);
  const order = { ignore: 0, disputed: 1, safe: 2 } as const;
  return rows.map((r) => ({ id: r.id, type: r.type, verdict: r.ourVerdict, verdictLabel: VERDICT_LABEL[r.ourVerdict], reason: r.reason, objectId: r.objectExternalId, business: r.business, fetchedAt: r.fetchedAt })).sort((a, b) => order[a.verdict] - order[b.verdict]);
}
void classifyRecommendation;

// ------------------------------------------------------------------ journal (item 10)
export async function loadGoogleJournal(s: Session, ms: MarketingScope): Promise<JournalItem[]> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const A = schema.adsActivity;
  const cond = or(scope.biz.length ? inArray(A.business, scope.biz) : undefined, scope.unassigned ? isNull(A.business) : undefined);
  if (!cond) return [];
  const rows = await db().select().from(A).where(and(eq(A.platform, "google"), gte(A.occurredAt, new Date(Date.now() - 30 * 86_400_000)), cond)).orderBy(desc(A.occurredAt)).limit(100);
  return rows.map((r) => ({
    id: r.id, at: r.occurredAt, category: r.category, eventType: r.eventType, objectName: r.objectName, objectId: r.objectId, business: r.business,
    actor: typeof r.data?.actor === "string" ? r.data.actor : null, label: typeof r.data?.label === "string" ? r.data.label : null, outsidePanel: r.data?.source === "google",
  }));
}

// ------------------------------------------------------------------ search terms (item 5)
export type TermRow = {
  term: string; campaignId: string; campaignName: string; matchedKeyword: string; matchType: string | null; sourceView: string;
  clicks: number; impressions: number; costCents: number; conversions: number; crmLeads: number; label: TermLabel | null; labelBy: "human" | "ai" | null; reason: string | null; added: boolean; business: Business | null;
};
export const TERM_FILTERS = ["all", "waste", "irrelevant", "unsure", "unlabeled", "converting"] as const;
export type TermFilter = (typeof TERM_FILTERS)[number];

export async function loadSearchTerms(s: Session, ms: MarketingScope, q: { p?: string; f?: string; q?: string }, today = ymd(new Date())): Promise<{ rows: TermRow[]; total: number; period: Period }> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const period = resolvePeriod(q.p ?? "30d", today);
  const T = schema.adsSearchTermsDaily;
  const cond = or(scope.biz.length ? inArray(T.business, scope.biz) : undefined, scope.unassigned ? isNull(T.business) : undefined);
  if (!cond) return { rows: [], total: 0, period };
  const agg = await db().select({
    term: T.searchTerm, campaignId: T.campaignExternalId, business: T.business, matched: sql<string>`max(${T.matchedKeyword})`, matchType: sql<string | null>`max(${T.matchType})`, view: sql<string>`max(${T.sourceView})`,
    clicks: sql<number>`sum(${T.clicks})::int`, impressions: sql<number>`sum(${T.impressions})::int`, cost: sql<number>`sum(${T.costCents})::int`, conv: sql<number>`sum(${T.conversions})::float`, crm: sql<number>`sum(${T.crmLeads})::int`,
    human: sql<string | null>`max(${T.humanLabel})`, ai: sql<string | null>`max(${T.aiLabel})`, reason: sql<string | null>`max(${T.aiReason})`, added: sql<boolean>`bool_or(${T.termStatus} in ('ADDED','EXCLUDED'))`,
  }).from(T).where(and(gte(T.date, period.from), lte(T.date, period.to), cond, q.q ? sql`${T.searchTerm} ilike ${"%" + q.q.replace(/[%_\\]/g, "") + "%"}` : undefined))
    .groupBy(T.searchTerm, T.campaignExternalId, T.business).orderBy(desc(sql`sum(${T.costCents})`)).limit(1000);
  const names = new Map((await db().select({ id: schema.adsObjects.externalId, name: schema.adsObjects.name }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "campaign"), inArray(schema.adsObjects.externalId, [...new Set(agg.map((a) => a.campaignId))].slice(0, 800))))).map((o) => [o.id, o.name]));
  let rows: TermRow[] = agg.map((a) => {
    const label = effectiveLabel({ humanLabel: a.human as TermLabel | null, aiLabel: a.ai as TermLabel | null });
    return { term: a.term, campaignId: a.campaignId, campaignName: names.get(a.campaignId) ?? a.campaignId, matchedKeyword: a.matched ?? "", matchType: a.matchType, sourceView: a.view, clicks: a.clicks, impressions: a.impressions, costCents: a.cost, conversions: a.conv, crmLeads: a.crm, label, labelBy: a.human ? "human" : a.ai ? "ai" : null, reason: a.human ? "ваша метка" : a.reason, added: !!a.added, business: a.business };
  });
  const total = rows.length;
  const f = (TERM_FILTERS as readonly string[]).includes(q.f ?? "") ? (q.f as TermFilter) : "all";
  if (f === "waste") rows = rows.filter((r) => r.conversions === 0 && r.crmLeads === 0 && r.clicks >= 15);
  else if (f === "irrelevant") rows = rows.filter((r) => r.label === "irrelevant");
  else if (f === "unsure") rows = rows.filter((r) => r.label === "unsure");
  else if (f === "unlabeled") rows = rows.filter((r) => r.label === null);
  else if (f === "converting") rows = rows.filter((r) => r.conversions >= 2 || r.crmLeads > 0);
  return { rows: rows.slice(0, 300), total, period };
}
