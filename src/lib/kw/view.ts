/** Data of «Google → Ключевые слова» (M2-4, D.1). Read only; scope comes from the session, the caller checks the permission first. */
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import type { MarketingScope } from "@/lib/marketing/scope";
import { adScope, dayAdd } from "@/lib/ads/repo";
import { resolveTargets } from "@/lib/marketing/targets";
import { ymd } from "@/lib/time";
import { coreLoaded, listCore, listNegativeLists, type CoreRow, type NegativeListView } from "./store";
import { languageCheck, type LangCheckRow } from "./lang-check";
import { loadConflicts, type Conflict } from "./conflicts";
import { normalizeKeyword } from "./normalize";

export const KW_VIEWS = ["core", "account"] as const;
export type KwView = (typeof KW_VIEWS)[number];
export const KW_FILTERS = ["all", "gap", "missing", "expensive", "new"] as const;
export type KwFilter = (typeof KW_FILTERS)[number];

export type TermIdea = { term: string; clicks: number; conversions: number; costCents: number; campaignName: string };
export type BizKeywords = {
  business: Business; loaded: boolean; rows: CoreRow[]; lists: NegativeListView[]; lang: LangCheckRow[]; conflicts: Conflict[]; termIdeas: TermIdea[];
  lastMetricsMonth: string | null; plannerReady: boolean;
};

export async function loadKeywordsScreen(s: Session, ms: MarketingScope, q: { lang?: string; intent?: string; f?: string }, today = ymd(new Date())): Promise<BizKeywords[]> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const out: BizKeywords[] = [];
  const [planner] = await db().select({ id: schema.adAccounts.id }).from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "google"), eq(schema.adAccounts.syncEnabled, true))).limit(1);
  for (const business of scope.biz) {
    const lang = q.lang === "lv" || q.lang === "ru" || q.lang === "en" ? q.lang : undefined;
    const intent = (["hot", "warm", "info", "brand", "competitor_brand", "negative"] as const).find((x) => x === q.intent);
    let rows = await listCore(business, { lang, intent, today });
    const f = (KW_FILTERS as readonly string[]).includes(q.f ?? "") ? (q.f as KwFilter) : "all";
    if (f === "gap") rows = rows.filter((r) => r.gap);
    else if (f === "missing") rows = rows.filter((r) => !r.inAccount && r.status !== "negative");
    else if (f === "expensive") rows = rows.filter((r) => r.clicks30 >= 15 && r.conv30 === 0);
    else if (f === "new") rows = rows.filter((r) => r.source === "search_term" || r.source === "planner" || r.source === "suggest");
    const [metric] = await db().select({ m: sql<string | null>`max(${schema.kwMetricsMonthly.month})::text` }).from(schema.kwMetricsMonthly).innerJoin(schema.kwKeywords, eq(schema.kwKeywords.id, schema.kwMetricsMonthly.keywordId)).where(eq(schema.kwKeywords.business, business));
    out.push({ business, loaded: await coreLoaded(business), rows, lists: await listNegativeLists(business), lang: await languageCheck(business), conflicts: await loadConflicts(business), termIdeas: await termIdeas(business, today), lastMetricsMonth: metric?.m ?? null, plannerReady: !!planner });
  }
  return out;
}

/** «≥ 2 конверсий и цена в цели → добавить как ключ» (D.1 п.3): terms that converted and are not a keyword yet. */
async function termIdeas(business: Business, today: string): Promise<TermIdea[]> {
  const T = schema.adsSearchTermsDaily;
  const target = (await resolveTargets(business, today)).values.cplCents;
  const rows = await db().select({ term: T.searchTerm, campaignId: T.campaignExternalId, clicks: sql<number>`sum(${T.clicks})::int`, conv: sql<number>`sum(${T.conversions})::float`, cost: sql<number>`sum(${T.costCents})::int`, added: sql<boolean>`bool_or(${T.termStatus} in ('ADDED','EXCLUDED'))` })
    .from(T).where(and(eq(T.business, business), gte(T.date, dayAdd(today, -30)))).groupBy(T.searchTerm, T.campaignExternalId).having(sql`sum(${T.conversions}) >= 2`).orderBy(desc(sql`sum(${T.conversions})`)).limit(30);
  const known = new Set((await db().select({ n: schema.kwKeywords.normalized }).from(schema.kwKeywords).where(eq(schema.kwKeywords.business, business))).map((r) => r.n));
  const names = new Map((await db().select({ id: schema.adsObjects.externalId, name: schema.adsObjects.name }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "campaign"), inArray(schema.adsObjects.externalId, rows.map((r) => r.campaignId))))).map((o) => [o.id, o.name]));
  return rows.filter((r) => !r.added && !known.has(normalizeKeyword(r.term)) && (target == null || r.cost / r.conv <= target)).map((r) => ({ term: r.term, clicks: r.clicks, conversions: r.conv, costCents: r.cost, campaignName: names.get(r.campaignId) ?? "" }));
}

// ------------------------------------------------------------------ account keywords with Quality Score history (C.1 п.6)
export type AccountKeyword = { id: string; text: string; matchType: string | null; status: string | null; campaignName: string; business: Business | null; clicks: number; spendCents: number; conversions: number; qs: (number | null)[]; qsParts: { ctr: string | null; relevance: string | null; landing: string | null } | null };

export async function loadAccountKeywords(s: Session, ms: MarketingScope, today = ymd(new Date())): Promise<AccountKeyword[]> {
  const scope = adScope(s, ms.isAll ? "all" : ms.scope);
  const O = schema.adsObjects;
  const biz = scope.biz;
  if (!biz.length) return [];
  const kws = await db().select().from(O).where(and(eq(O.platform, "google"), eq(O.level, "keyword"), inArray(O.business, biz), isNull(O.removedAt))).limit(1500);
  if (!kws.length) return [];
  const ids = kws.map((k) => k.externalId);
  const camps = new Map((await db().select({ id: O.externalId, name: O.name }).from(O).where(and(eq(O.platform, "google"), eq(O.level, "campaign"), inArray(O.externalId, [...new Set(kws.map((k) => k.campaignExternalId ?? ""))])))).map((c) => [c.id, c.name]));
  const Q = schema.adsKeywordDaily;
  const qs = await db().select().from(Q).where(and(inArray(Q.objectExternalId, ids), gte(Q.date, dayAdd(today, -14)))).orderBy(Q.date);
  const qsBy = new Map<string, typeof qs>();
  for (const r of qs) qsBy.set(r.objectExternalId, [...(qsBy.get(r.objectExternalId) ?? []), r]);
  const S = schema.adsStatsDaily;
  const perf = await db().select({ id: S.objectExternalId, clicks: sql<number>`sum(${S.clicks})::int`, spend: sql<number>`sum(${S.spendCents})::int`, conv: sql<number>`coalesce(sum(${S.conversions}), 0)::float` }).from(S)
    .where(and(eq(S.platform, "google"), eq(S.level, "keyword"), inArray(S.objectExternalId, ids), gte(S.date, dayAdd(today, -30)))).groupBy(S.objectExternalId);
  const pb = new Map(perf.map((p) => [p.id, p]));
  return kws.map((k) => {
    const hist = qsBy.get(k.externalId) ?? [], last = hist.at(-1);
    return { id: k.externalId, text: k.keywordText ?? k.name, matchType: k.matchType, status: k.status, campaignName: camps.get(k.campaignExternalId ?? "") ?? "", business: k.business, clicks: pb.get(k.externalId)?.clicks ?? 0, spendCents: pb.get(k.externalId)?.spend ?? 0, conversions: pb.get(k.externalId)?.conv ?? 0, qs: hist.map((h) => h.qualityScore), qsParts: last ? { ctr: last.qsCtr, relevance: last.qsAdRelevance, landing: last.qsLanding } : null };
  }).sort((a, b) => b.spendCents - a.spendCents);
}
