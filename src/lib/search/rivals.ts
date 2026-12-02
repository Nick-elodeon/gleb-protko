/**
 * «Конкуренты в поиске»: who competes with the business on ITS key queries, from legal sources only (port of Social Assist «по запросам и топам»):
 *   - Search Console (our own positions, impressions, clicks per query);
 *   - Keyword Planner (demand, competition in ads, top-of-page bid range) from the cache — the page never calls Google by itself;
 *   - SERP snapshots of the paid provider the owner connected in «Конкуренты» (who is in organic top-10 and in the ads) — no scraping of Google here;
 *   - Auction Insights from the CSV the manager uploaded (impression share, overlap, outranking).
 * One business per call: every query carries the business in WHERE. Money (bids) is masked for a reader without `ads.read`.
 * No AI: numbers in, a table out.
 */
import { and, desc, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { KwLang } from "@/lib/db/schema/kw";
import { normalizeKeyword } from "@/lib/kw/normalize";
import { lastImport } from "@/lib/competitors/auction/import";
import { brandTerms, positionsFor, topQueries } from "./gsc-read";
import { readCached, volumeKey, type Volume } from "./demand";
import { ourDomains, sitesOf } from "./gsc-sync";

export type RivalQuery = {
  keyword: string; lang: KwLang; from: "core" | "gsc"; cluster: string; intent: string;
  demand: Volume["google"]; demandNoData: boolean; bing: number | null;
  our: { position: number; clicks: number; impressions: number } | null;
  /** From SERP snapshots (last 30 days): domains in organic top-10 (best position) and advertisers; empty without snapshots. */
  organic: { domain: string; position: number; us: boolean }[];
  advertisers: string[];
  serpDay: string | null;
};
export type RivalDomain = {
  domain: string; competitor: string | null;
  /** In how many of our key queries the domain is in organic top-10 / top-3, and its average position there (SERP). */
  organicTop10: number; organicTop3: number; avgPosition: number | null;
  /** Demand-weighted share of our key queries where it is in top-10 (0..1), when demand is known. */
  demandShare: number | null;
  adsQueries: number;
  auction: { impressionShare: number | null; overlapRate: number | null; outrankingShare: number | null; belowThreshold: boolean } | null;
};
export type RivalsScreen = {
  business: Business;
  sources: { gsc: boolean; gscLastDay: string | null; demandCached: number; serpSnapshots: number; serpLastDay: string | null; auction: { periodFrom: string; periodTo: string } | null };
  queries: RivalQuery[];
  domains: RivalDomain[];
  /** Our visibility: demand of key queries where we are in Google top-10 / top-3 (Search Console position), out of all known demand. */
  visibility: { top3: number; top10: number; known: number } | null;
};

const looksRu = (s: string) => /[а-яё]/i.test(s);

/** Key queries: the keyword core of the business (not rejected / negative / competitor brands) + top non-branded Search Console queries. */
export async function keyQueries(business: Business, limit = 80): Promise<{ keyword: string; lang: KwLang; from: "core" | "gsc"; cluster: string; intent: string; id: string | null }[]> {
  const K = schema.kwKeywords;
  const core = await db().select().from(K).where(and(eq(K.business, business), notInArray(K.status, ["rejected", "negative"]), notInArray(K.intent, ["competitor_brand", "negative"]))).orderBy(K.cluster, K.text).limit(limit);
  const out: { keyword: string; lang: KwLang; from: "core" | "gsc"; cluster: string; intent: string; id: string | null }[] = core.map((k) => ({ keyword: k.normalized, lang: k.lang, from: "core" as const, cluster: k.cluster, intent: k.intent as string, id: k.id }));
  const seen = new Set(out.map((o) => o.keyword));
  for (const q of await topQueries(business, brandTerms(business), 40)) {
    const k = normalizeKeyword(q.query);
    if (!k || seen.has(k) || out.length >= limit + 40) continue;
    seen.add(k);
    out.push({ keyword: k, lang: looksRu(k) ? "ru" : "lv", from: "gsc", cluster: "Search Console", intent: "", id: null });
  }
  return out;
}

export async function loadRivals(business: Business, o: { money: boolean; today?: string } = { money: false }): Promise<RivalsScreen> {
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  const keys = await keyQueries(business);
  const [sites, cached, ours, own] = await Promise.all([sitesOf(business), readCached(keys.map((k) => ({ keyword: k.keyword, lang: k.lang }))), positionsFor(business, keys.map((k) => k.keyword)), ourDomains(business)]);
  const ownSet = new Set(own);

  // ---- SERP snapshots of the core keywords (provider data the competitors lane already stores)
  const ids = keys.map((k) => k.id).filter((x): x is string => Boolean(x));
  const S = schema.serpSnapshots, I = schema.serpItems;
  const snaps = ids.length ? await db().select({ id: S.id, keywordId: S.keywordId, day: S.day }).from(S).where(and(eq(S.business, business), inArray(S.keywordId, ids), gte(S.day, since), eq(S.status, "ok"))).orderBy(desc(S.day), desc(S.takenAt)) : [];
  const latest = new Map<string, { id: string; day: string }>();
  for (const s of snaps) if (!latest.has(s.keywordId)) latest.set(s.keywordId, { id: s.id, day: s.day });
  const snapIds = [...latest.values()].map((s) => s.id);
  const items = snapIds.length ? await db().select({ snapshotId: I.snapshotId, block: I.block, position: I.position, domain: I.domain, isUs: I.isUs }).from(I).where(and(eq(I.business, business), inArray(I.snapshotId, snapIds))) : [];
  const bySnap = new Map<string, typeof items>();
  for (const it of items) bySnap.set(it.snapshotId, [...(bySnap.get(it.snapshotId) ?? []), it]);

  const queries: RivalQuery[] = keys.map((k) => {
    const v = cached.volumes.get(volumeKey(k.keyword, k.lang));
    const snap = k.id ? latest.get(k.id) : undefined;
    const its = snap ? bySnap.get(snap.id) ?? [] : [];
    const organic = new Map<string, number>();
    for (const it of its) if (it.block === "organic" && it.domain && it.position <= 10) organic.set(it.domain, Math.min(organic.get(it.domain) ?? 99, it.position));
    const advertisers = [...new Set(its.filter((it) => it.block === "ad_top" || it.block === "ad_bottom").map((it) => it.domain).filter(Boolean))];
    const g = v?.google ?? null;
    return {
      keyword: k.keyword, lang: k.lang, from: k.from, cluster: k.cluster, intent: k.intent,
      demand: g ? (o.money ? g : { ...g, lowBidMicros: null, highBidMicros: null }) : null, demandNoData: v?.googleNoData ?? false, bing: v?.bing?.impressions ?? null,
      our: ours.get(k.keyword) ?? null,
      organic: [...organic].map(([domain, position]) => ({ domain, position, us: ownSet.has(domain.replace(/^www\./, "")) || its.some((x) => x.domain === domain && x.isUs) })).sort((a, b) => a.position - b.position),
      advertisers, serpDay: snap?.day ?? null,
    };
  });

  // ---- domains across our key queries
  const D = new Map<string, { top10: number; top3: number; posSum: number; demand: number; ads: number }>();
  let demandAll = 0;
  for (const q of queries) {
    const d = q.demand?.avgMonthly ?? 0;
    if (q.organic.length) demandAll += d;
    for (const x of q.organic) {
      if (x.us) continue;
      const e = D.get(x.domain) ?? { top10: 0, top3: 0, posSum: 0, demand: 0, ads: 0 };
      e.top10++; if (x.position <= 3) e.top3++; e.posSum += x.position; e.demand += d;
      D.set(x.domain, e);
    }
    for (const a of q.advertisers) { if (ownSet.has(a.replace(/^www\./, ""))) continue; const e = D.get(a) ?? { top10: 0, top3: 0, posSum: 0, demand: 0, ads: 0 }; e.ads++; D.set(a, e); }
  }
  const imp = await lastImport(business);
  const auctionRows = imp ? await db().select().from(schema.auctionInsightsRows).where(and(eq(schema.auctionInsightsRows.importId, imp.id), eq(schema.auctionInsightsRows.business, business), eq(schema.auctionInsightsRows.isUs, false))) : [];
  for (const r of auctionRows) if (!D.has(r.domain)) D.set(r.domain, { top10: 0, top3: 0, posSum: 0, demand: 0, ads: 0 });
  const auctionBy = new Map(auctionRows.map((r) => [r.domain, r]));
  const doms = [...D.keys()];
  const names = doms.length ? new Map((await db().select({ domain: schema.competitorDomains.domain, name: schema.competitors.name }).from(schema.competitorDomains).innerJoin(schema.competitors, eq(schema.competitors.id, schema.competitorDomains.competitorId)).where(and(eq(schema.competitorDomains.business, business), inArray(schema.competitorDomains.domain, doms)))).map((r) => [r.domain, r.name])) : new Map<string, string>();
  const domains: RivalDomain[] = [...D].map(([domain, e]) => {
    const a = auctionBy.get(domain);
    return {
      domain, competitor: names.get(domain) ?? null, organicTop10: e.top10, organicTop3: e.top3, avgPosition: e.top10 ? Math.round((e.posSum / e.top10) * 10) / 10 : null,
      demandShare: demandAll > 0 ? e.demand / demandAll : null, adsQueries: e.ads,
      auction: a ? { impressionShare: a.impressionShare, overlapRate: a.overlapRate, outrankingShare: a.outrankingShare, belowThreshold: a.belowThreshold } : null,
    };
  }).sort((x, y) => y.organicTop10 - x.organicTop10 || y.adsQueries - x.adsQueries || (y.auction?.impressionShare ?? 0) - (x.auction?.impressionShare ?? 0) || x.domain.localeCompare(y.domain)).slice(0, 40);

  // ---- our visibility from Search Console positions × Planner demand
  let known = 0, top3 = 0, top10 = 0;
  for (const q of queries) { const d = q.demand?.avgMonthly; if (d == null) continue; known += d; if (q.our && q.our.position <= 10) top10 += d; if (q.our && q.our.position <= 3) top3 += d; }
  const [last] = sites.length ? await db().select({ d: sql<string | null>`max(${schema.gscSiteDaily.date})::text` }).from(schema.gscSiteDaily).where(eq(schema.gscSiteDaily.business, business)) : [{ d: null }];
  return {
    business,
    sources: { gsc: sites.some((s) => s.status === "active"), gscLastDay: last?.d ?? null, demandCached: [...cached.volumes.values()].filter((v) => v.google || v.googleNoData).length, serpSnapshots: latest.size, serpLastDay: snaps[0]?.day ?? null, auction: imp ? { periodFrom: imp.periodFrom, periodTo: imp.periodTo } : null },
    queries: queries.sort((a, b) => (b.demand?.avgMonthly ?? -1) - (a.demand?.avgMonthly ?? -1) || (b.our?.impressions ?? 0) - (a.our?.impressions ?? 0) || a.keyword.localeCompare(b.keyword)),
    domains,
    visibility: known > 0 ? { top3: top3 / known, top10: top10 / known, known } : null,
  };
}
