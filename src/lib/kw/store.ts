/** Keyword module storage (M2-4): starter core, metrics, account presence, demand gaps, negatives. No network, no cabinet writes. */
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { KwIntent, KwKeyword, KwLang, KwMetric, KwSource, KwStatus } from "../db/schema/kw";
import { STARTER_CORE, STARTER_NEGATIVES } from "./seed";
import { normalizeKeyword } from "./normalize";

const K = () => schema.kwKeywords;

/** Idempotent: a second call inserts nothing. Keywords come as «idea» (nothing is in the account), lists as «proposed». */
export async function loadStarterCore(createdBy: string | null = null, business?: Business): Promise<{ keywords: number; lists: number; items: number; already: boolean }> {
  const rows = STARTER_CORE.filter((k) => !business || k.business === business).map((k) => ({ business: k.business, lang: k.lang, text: k.text, normalized: normalizeKeyword(k.text), cluster: k.cluster, intent: k.intent, status: "idea" as KwStatus, source: "seed_07" as KwSource, createdBy }));
  let keywords = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const r = await db().insert(K()).values(rows.slice(i, i + 200)).onConflictDoNothing().returning({ id: K().id });
    keywords += r.length;
  }
  let lists = 0, items = 0;
  for (const l of STARTER_NEGATIVES.filter((x) => !business || x.business === business)) {
    const ins = await db().insert(schema.kwNegativeLists).values({ business: l.business, name: l.name, lang: l.lang, kind: l.kind, status: "proposed", source: "seed_07" }).onConflictDoNothing().returning({ id: schema.kwNegativeLists.id });
    lists += ins.length;
    const [row] = await db().select({ id: schema.kwNegativeLists.id }).from(schema.kwNegativeLists).where(and(eq(schema.kwNegativeLists.business, l.business), eq(schema.kwNegativeLists.name, l.name)));
    const r = await db().insert(schema.kwNegativeItems).values(l.items.map((text) => ({ listId: row.id, text, matchType: "phrase", status: "proposed" as const }))).onConflictDoNothing().returning({ id: schema.kwNegativeItems.id });
    items += r.length;
  }
  return { keywords, lists, items, already: keywords === 0 && lists === 0 };
}

export const coreLoaded = async (business: Business): Promise<boolean> =>
  (await db().select({ n: sql<number>`count(*)::int` }).from(K()).where(and(eq(K().business, business), eq(K().source, "seed_07"))))[0].n > 0;

export type CoreRow = KwKeyword & {
  metric: Pick<KwMetric, "month" | "avgMonthlySearches" | "rangeLow" | "rangeHigh" | "competition" | "bidLowMicros" | "bidHighMicros" | "monthly"> | null;
  inAccount: boolean; accountStatus: "active" | "paused" | "none" | "negative";
  clicks30: number; spendCents30: number; conv30: number;
  /** Demand is there (Planner) but there is no keyword in the account. */
  gap: boolean;
};

/** Words of the keyword that mean «hasn't enough volume to judge» — never a verdict to delete (D.5). */
export const hasDemand = (m: CoreRow["metric"]): boolean => !!m && ((m.rangeHigh ?? 0) > 10 || (m.avgMonthlySearches ?? 0) > 10);

export async function listCore(business: Business, o: { lang?: KwLang; intent?: KwIntent; gapOnly?: boolean; today?: string } = {}): Promise<CoreRow[]> {
  const where = and(eq(K().business, business), o.lang ? eq(K().lang, o.lang) : undefined, o.intent ? eq(K().intent, o.intent) : undefined);
  const kws = await db().select().from(K()).where(where).orderBy(K().cluster, K().lang, K().text);
  if (!kws.length) return [];
  const ids = kws.map((k) => k.id);
  const metrics = await db().select().from(schema.kwMetricsMonthly).where(inArray(schema.kwMetricsMonthly.keywordId, ids)).orderBy(desc(schema.kwMetricsMonthly.month));
  const latest = new Map<string, KwMetric>();
  for (const m of metrics) if (!latest.has(m.keywordId)) latest.set(m.keywordId, m);

  const objs = await db().select({ text: schema.adsObjects.keywordText, status: schema.adsObjects.status, id: schema.adsObjects.externalId, match: schema.adsObjects.matchType })
    .from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "keyword"), eq(schema.adsObjects.business, business), isNull(schema.adsObjects.removedAt)));
  const byText = new Map<string, { status: string | null; ids: string[] }>();
  for (const o2 of objs) {
    const n = normalizeKeyword(o2.text ?? ""); if (!n) continue;
    const e = byText.get(n) ?? { status: null, ids: [] };
    e.ids.push(o2.id); if (o2.status === "ENABLED" || e.status === null) e.status = o2.status;
    byText.set(n, e);
  }
  const from = (o.today ?? new Date().toISOString().slice(0, 10));
  const since = new Date(Date.parse(`${from}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  const objIds = objs.map((x) => x.id);
  const perf = objIds.length ? await db().select({ id: schema.adsStatsDaily.objectExternalId, clicks: sql<number>`sum(${schema.adsStatsDaily.clicks})::int`, spend: sql<number>`sum(${schema.adsStatsDaily.spendCents})::int`, conv: sql<number>`coalesce(sum(${schema.adsStatsDaily.conversions}),0)::float` })
    .from(schema.adsStatsDaily).where(and(eq(schema.adsStatsDaily.platform, "google"), eq(schema.adsStatsDaily.level, "keyword"), inArray(schema.adsStatsDaily.objectExternalId, objIds), gte(schema.adsStatsDaily.date, since))).groupBy(schema.adsStatsDaily.objectExternalId) : [];
  const perfBy = new Map(perf.map((p) => [p.id, p]));

  const out = kws.map((k): CoreRow => {
    const acc = byText.get(k.normalized);
    const p = (acc?.ids ?? []).map((i) => perfBy.get(i)).filter(Boolean) as typeof perf;
    const m = latest.get(k.id) ?? null;
    const metric = m ? { month: m.month, avgMonthlySearches: m.avgMonthlySearches, rangeLow: m.rangeLow, rangeHigh: m.rangeHigh, competition: m.competition, bidLowMicros: m.bidLowMicros, bidHighMicros: m.bidHighMicros, monthly: m.monthly } : null;
    const inAccount = !!acc;
    const accountStatus: CoreRow["accountStatus"] = k.status === "negative" ? "negative" : !acc ? "none" : acc.status === "ENABLED" ? "active" : "paused";
    return { ...k, metric, inAccount, accountStatus, clicks30: p.reduce((a, x) => a + x.clicks, 0), spendCents30: p.reduce((a, x) => a + x.spend, 0), conv30: p.reduce((a, x) => a + x.conv, 0), gap: !inAccount && hasDemand(metric) && k.intent !== "info" && k.intent !== "competitor_brand" && k.status !== "rejected" && k.status !== "negative" };
  });
  return o.gapOnly ? out.filter((r) => r.gap) : out;
}

/** New ideas (planner, a search term, a hint, by hand): never overwrite what is there, never touch a status. */
export async function addKeywords(business: Business, items: { lang: KwLang; text: string; cluster?: string; intent?: KwIntent }[], source: KwSource, createdBy: string | null = null): Promise<number> {
  const rows = items.map((i) => ({ business, lang: i.lang, text: i.text.trim().slice(0, 120), normalized: normalizeKeyword(i.text), cluster: i.cluster ?? "Идеи", intent: i.intent ?? ("warm" as KwIntent), status: "idea" as KwStatus, source, createdBy })).filter((r) => r.normalized.length >= 2);
  if (!rows.length) return 0;
  return (await db().insert(K()).values(rows).onConflictDoNothing().returning({ id: K().id })).length;
}

export async function setKeywordStatus(id: string, status: KwStatus, note?: string): Promise<boolean> {
  return (await db().update(K()).set({ status, ...(note !== undefined ? { note } : {}), updatedAt: new Date() }).where(eq(K().id, id)).returning({ id: K().id })).length > 0;
}

export type NegativeListView = { id: string; business: Business; name: string; lang: string; kind: string; status: string; items: { id: string; text: string; matchType: string; status: string }[] };
export async function listNegativeLists(business: Business): Promise<NegativeListView[]> {
  const lists = await db().select().from(schema.kwNegativeLists).where(eq(schema.kwNegativeLists.business, business)).orderBy(schema.kwNegativeLists.name);
  if (!lists.length) return [];
  const items = await db().select().from(schema.kwNegativeItems).where(inArray(schema.kwNegativeItems.listId, lists.map((l) => l.id))).orderBy(schema.kwNegativeItems.text);
  return lists.map((l) => ({ id: l.id, business: l.business, name: l.name, lang: l.lang, kind: l.kind, status: l.status, items: items.filter((i) => i.listId === l.id).map((i) => ({ id: i.id, text: i.text, matchType: i.matchType, status: i.status })) }));
}

/** The owner's mark on a proposed list: nothing goes to the account in M2 (M3 has the action). */
export async function setNegativeListStatus(id: string, status: "proposed" | "in_account" | "rejected"): Promise<boolean> {
  const r = await db().update(schema.kwNegativeLists).set({ status }).where(eq(schema.kwNegativeLists.id, id)).returning({ id: schema.kwNegativeLists.id });
  if (r.length) await db().update(schema.kwNegativeItems).set({ status }).where(eq(schema.kwNegativeItems.listId, id));
  return r.length > 0;
}
