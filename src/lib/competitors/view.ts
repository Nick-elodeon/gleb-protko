/**
 * Data of the screen «Конкуренты» (M5-5, `12` §2.5, `E.2`), one call per request, scoped by the businesses of the page (`ms.biz`): every query carries
 * the business in WHERE; a business the user does not have is never read. Money is a separate mask: the provider's snapshot costs and the CPC of the
 * K1 cards are for roles that see ad money (`ads.read`); an SMM sees the feed, the list and the keys without any amount.
 */
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, Competitor, CompetitorEvent, SerpBlock } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import type { MarketingScope } from "@/lib/marketing/scope";
import { dayShift } from "@/lib/marketing/period";
import { isAdBlock } from "./serp/ingest";
import { getScannerSettings, type ScannerSettings } from "./store";
import { libraryLink } from "./adlibrary/manual";
import { buildRadar, type Radar } from "./adlibrary/radar";
import { lastImport } from "./auction/import";
import { serpOverview } from "./serp/connect";
import { activeCredential } from "@/lib/integrations/credentials";

export type CompetitorsView = "feed" | "radar" | "list" | "keys";
export const VIEWS: CompetitorsView[] = ["feed", "radar", "list", "keys"];

export type EventRowView = { id: string; kind: CompetitorEvent["kind"]; ruleKey: string | null; cluster: string; text: string; day: string; competitor: string | null; seen: boolean; fresh: boolean };
export type CompetitorRowView = {
  id: string; name: string; kind: Competitor["kind"]; notes: string; priceNotes: string; domains: string[]; metaPageIds: string[]; instagram: string[]; metaAds: number; googleShare30: number | null; googleShare7: number | null; googleShare7Prev: number | null;
  firstSeen: string | null; lastSeen: string | null; libraryUrl: string;
};
export type MapCell = { share7: number | null; share30: number | null; avgPos: number | null; firstSeen: string | null; lastSeen: string | null; trend: "up" | "down" | "flat" | null; source: "SERP" };
export type MapRow = { domain: string; competitor: string | null; isUs: boolean; cells: Record<string, MapCell> };
export type GapRow = { keywordId: string; text: string; cluster: string; advertisers: string[]; competitorShare: number };
export type SnapshotRowView = { id: string; day: string; slot: string; status: string; items: { block: SerpBlock; position: number; domain: string; title: string; us: boolean }[]; costUsd: number | null };
export type AuctionRowView = { domain: string; competitor: string | null; isUs: boolean; impressionShare: number | null; overlapRate: number | null; positionAboveRate: number | null; topOfPageRate: number | null; outrankingShare: number | null; belowThreshold: boolean };

export type BusinessView = {
  business: Business; settings: ScannerSettings;
  freshness: { serpLastDay: string | null; auction: { periodTo: string; uploadedAt: string } | null; adLibraryLast: string | null; adLibrarySource: "api" | "manual" | "none" };
  snapshots30: number; watchedKeys: number; totalKeys: number;
  events: EventRowView[]; newEvents: number; digest: { weekStart: string; mode: "ai" | "manual"; text: string } | null;
  competitors: CompetitorRowView[]; unknownAdvertisers: { domain: string; share: number }[];
  map: { clusters: string[]; rows: MapRow[] }; gaps: GapRow[]; auction: { period: string; level: string; objectName: string; rows: AuctionRowView[]; warnings: string[] } | null;
  keyList: { id: string; text: string; lang: string; cluster: string; intent: string; watch: boolean; ourAdShare: number | null; advertisers: number | null }[];
  snapshots: SnapshotRowView[]; selectedKeyword: string | null;
  /** «Реклама в Meta» (радар из Social Assist): активные объявления конкурентов, сколько дней идут, предложения, сигналы. */
  radar: Radar | null; selectedCompetitor: { id: string; headlines: string[]; metaItems: { id: string; text: string; title: string; url: string; firstSeen: string; lastSeen: string; source: string }[]; history: { day: string; n: number }[] } | null;
};
export type CompetitorsScreen = {
  view: CompetitorsView; money: boolean; canRun: boolean; isOwner: boolean;
  serp: { connected: boolean; broken: boolean; label: string | null; limitUsd: number | null; spentUsd: number | null; tosCheckedAt: string | null } ;
  adLibraryApi: boolean; businesses: BusinessView[];
};

const share = (a: number, n: number) => (n > 0 ? Math.round((a / n) * 100) : null);

export async function loadCompetitorsScreen(s: Session, ms: MarketingScope, q: { v?: string; c?: string; k?: string }, today: string): Promise<CompetitorsScreen> {
  const view: CompetitorsView = (VIEWS as string[]).includes(q.v ?? "") ? (q.v as CompetitorsView) : "feed";
  const biz = ms.biz.filter((b) => can(s, "competitors.read", { business: b }));
  const money = biz.length > 0 && biz.every((b) => can(s, "ads.read", { business: b }));
  const canRun = biz.length > 0 && biz.every((b) => can(s, "competitors.run", { business: b }));
  const isOwner = can(s, "integration.manage", {});
  const ov = isOwner || money ? await serpOverview(new Date(`${today}T12:00:00Z`)) : null;
  const cred = ov?.credential ?? (await activeCredential("serp").then((c) => (c ? { status: c.status } : null)));
  const businesses: BusinessView[] = [];
  for (const b of biz) businesses.push(await loadBusiness(b, s, view, q, today, money));
  const adApi = !!(await activeCredential("meta_ad_library"));
  return {
    view, money, canRun, isOwner,
    serp: { connected: !!cred && (cred as { status: string }).status === "active", broken: !!cred && (cred as { status: string }).status === "broken", label: ov?.provider?.label ?? null, limitUsd: money ? ov?.limitUsd ?? null : null, spentUsd: money ? ov?.spentUsd ?? null : null, tosCheckedAt: ov?.tos?.checkedAt ?? null },
    adLibraryApi: adApi, businesses,
  };
}

async function loadBusiness(business: Business, s: Session, view: CompetitorsView, q: { c?: string; k?: string }, today: string, money: boolean): Promise<BusinessView> {
  const S = schema.serpSnapshots, I = schema.serpItems, K = schema.kwKeywords, C = schema.competitors, D = schema.competitorDomains, P = schema.competitorPages, A = schema.adLibraryItems, E = schema.competitorEvents;
  const from30 = dayShift(today, -29), from7 = dayShift(today, -6), prev7From = dayShift(today, -13);
  const settings = await getScannerSettings(business);
  const comps = await db().select().from(C).where(and(eq(C.business, business), eq(C.status, "active"))).orderBy(C.name);
  const doms = await db().select().from(D).where(eq(D.business, business));
  const pages = await db().select().from(P).where(eq(P.business, business));
  const kws = await db().select().from(K).where(and(eq(K.business, business), inArray(K.status, ["idea", "active", "paused"]))).orderBy(K.cluster, K.text);
  const snaps = await db().select({ id: S.id, day: S.day, slot: S.slot, keywordId: S.keywordId, status: S.status, cost: S.costMicros }).from(S).where(and(eq(S.business, business), gte(S.day, from30), sql`${S.slot} <> 'probe'`, sql`${S.status} in ('ok','empty')`));
  const items = snaps.length ? await db().select().from(I).where(and(eq(I.business, business), gte(I.day, from30))) : [];
  const snapDay = new Map(snaps.map((x) => [x.id, x]));
  const kwById = new Map(kws.map((k) => [k.id, k]));
  const compById = new Map(comps.map((c) => [c.id, c]));

  // presence of every advertiser in ad blocks, per snapshot
  type Pres = { snapshots: Set<string>; snaps7: Set<string>; snapsPrev: Set<string>; pos: number[]; first: string; last: string; us: boolean; comp: string | null };
  const presence = new Map<string, Map<string, Pres>>(); // domain → cluster → Pres
  const totals = { all30: new Map<string, number>(), all7: new Map<string, number>(), allPrev: new Map<string, number>() };
  const clusterOf = (kid: string) => { const k = kwById.get(kid); return k ? k.cluster || k.text : ""; };
  for (const sn of snaps) {
    const cl = clusterOf(sn.keywordId); if (!cl) continue;
    totals.all30.set(cl, (totals.all30.get(cl) ?? 0) + 1);
    if (sn.day >= from7) totals.all7.set(cl, (totals.all7.get(cl) ?? 0) + 1); else if (sn.day >= prev7From) totals.allPrev.set(cl, (totals.allPrev.get(cl) ?? 0) + 1);
  }
  for (const it of items) {
    if (!isAdBlock(it.block)) continue;
    const sn = snapDay.get(it.snapshotId); if (!sn) continue;
    const cl = clusterOf(sn.keywordId); if (!cl) continue;
    const key = it.isUs ? "__us__" : it.domain;
    const byCl = presence.get(key) ?? new Map<string, Pres>(); presence.set(key, byCl);
    const p = byCl.get(cl) ?? { snapshots: new Set(), snaps7: new Set(), snapsPrev: new Set(), pos: [], first: it.day, last: it.day, us: it.isUs, comp: it.competitorId ? compById.get(it.competitorId)?.name ?? null : null };
    p.snapshots.add(it.snapshotId); if (it.day >= from7) p.snaps7.add(it.snapshotId); else if (it.day >= prev7From) p.snapsPrev.add(it.snapshotId);
    p.pos.push(it.position); if (it.day < p.first) p.first = it.day; if (it.day > p.last) p.last = it.day;
    byCl.set(cl, p);
  }
  const clusters = [...new Set(kws.filter((k) => k.watchSerp).map((k) => k.cluster || k.text))].filter((c) => (totals.all30.get(c) ?? 0) > 0).sort();
  const mapRows: MapRow[] = [];
  const cellOf = (byCl: Map<string, Pres>, cl: string): MapCell | null => {
    const p = byCl.get(cl); if (!p) return null;
    const s7 = share(p.snaps7.size, totals.all7.get(cl) ?? 0), sp = share(p.snapsPrev.size, totals.allPrev.get(cl) ?? 0);
    return { share7: s7, share30: share(p.snapshots.size, totals.all30.get(cl) ?? 0), avgPos: p.pos.length ? Math.round((p.pos.reduce((a, x) => a + x, 0) / p.pos.length) * 10) / 10 : null, firstSeen: p.first, lastSeen: p.last, trend: s7 === null || sp === null ? null : s7 - sp >= 10 ? "up" : sp - s7 >= 10 ? "down" : "flat", source: "SERP" };
  };
  const usMap = presence.get("__us__");
  mapRows.push({ domain: "Мы", competitor: null, isUs: true, cells: Object.fromEntries(clusters.map((cl) => [cl, usMap ? cellOf(usMap, cl) : null]).filter(([, v]) => v) as [string, MapCell][]) });
  const advRows: MapRow[] = [];
  for (const [domain, byCl] of presence) {
    if (domain === "__us__") continue;
    const cells = Object.fromEntries(clusters.map((cl) => [cl, cellOf(byCl, cl)]).filter(([, v]) => v) as [string, MapCell][]);
    if (!Object.keys(cells).length) continue;
    advRows.push({ domain, competitor: [...byCl.values()].find((p) => p.comp)?.comp ?? null, isUs: false, cells });
  }
  advRows.sort((a, b) => Object.values(b.cells).reduce((x, c) => x + (c.share30 ?? 0), 0) - Object.values(a.cells).reduce((x, c) => x + (c.share30 ?? 0), 0));
  mapRows.push(...advRows.slice(0, 40));

  // competitors
  const adCount = new Map((await db().select({ c: A.competitorId, n: sql<number>`count(*)::int`, last: sql<string>`max(${A.lastSeen})::text` }).from(A).where(and(eq(A.business, business), gte(A.lastSeen, dayShift(today, -30)))).groupBy(A.competitorId)).map((r) => [r.c, r]));
  const domOf = (cid: string) => doms.filter((d) => d.competitorId === cid).map((d) => d.domain);
  const compRows: CompetitorRowView[] = comps.map((c) => {
    const own = domOf(c.id);
    const pr = [...presence].filter(([d]) => own.some((o) => d === o || d.endsWith(`.${o}`))).map(([, m]) => m);
    const uni = (f: (p: Pres) => Set<string>) => { const set = new Set<string>(); for (const m of pr) for (const p of m.values()) for (const x of f(p)) set.add(x); return set.size; };
    const allSnaps = snaps.length, s7 = [...totals.all7.values()].reduce((a, x) => a + x, 0), sp = [...totals.allPrev.values()].reduce((a, x) => a + x, 0);
    const firsts = pr.flatMap((m) => [...m.values()].map((p) => p.first)).sort(), lasts = pr.flatMap((m) => [...m.values()].map((p) => p.last)).sort();
    const pg = pages.filter((p) => p.competitorId === c.id);
    return {
      id: c.id, name: c.name, kind: c.kind, notes: c.notes, priceNotes: c.priceNotes, domains: own, metaPageIds: pg.filter((p) => p.platform === "meta").map((p) => p.externalId), instagram: pg.filter((p) => p.platform === "instagram").map((p) => p.handle),
      metaAds: adCount.get(c.id)?.n ?? 0, googleShare30: allSnaps ? share(uni((p) => p.snapshots), allSnaps) : null, googleShare7: share(uni((p) => p.snaps7), s7), googleShare7Prev: share(uni((p) => p.snapsPrev), sp),
      firstSeen: firsts[0] ?? null, lastSeen: lasts[lasts.length - 1] ?? null, libraryUrl: libraryLink(c, pg.find((p) => p.platform === "meta" && p.externalId)?.externalId),
    };
  });
  const known = new Set(doms.map((d) => d.domain));
  const unknown = advRows.filter((r) => !r.competitor && ![...known].some((k) => r.domain === k || r.domain.endsWith(`.${k}`)))
    .map((r) => ({ domain: r.domain, share: Math.max(...Object.values(r.cells).map((c) => (c.share30 ?? 0))) })).slice(0, 8);

  // events and digest
  const evRows = await db().select().from(E).where(and(eq(E.business, business), gte(E.day, dayShift(today, -13)), isNull(E.dismissedAt))).orderBy(desc(E.day), desc(E.createdAt)).limit(60);
  const events: EventRowView[] = evRows.map((e) => ({ id: e.id, kind: e.kind, ruleKey: e.ruleKey, cluster: e.keywordCluster, text: e.text, day: e.day, competitor: e.competitorId ? compById.get(e.competitorId)?.name ?? null : null, seen: !!e.seenAt, fresh: !e.seenAt }));
  const [dg] = await db().select().from(schema.competitorDigests).where(eq(schema.competitorDigests.business, business)).orderBy(desc(schema.competitorDigests.weekStart)).limit(1);

  // gaps: competitors in the ads of a watched keyword where we are absent
  const gaps: GapRow[] = [];
  const perKw = new Map<string, { n: number; adv: Map<string, number>; us: number }>();
  for (const sn of snaps) { const e = perKw.get(sn.keywordId) ?? { n: 0, adv: new Map(), us: 0 }; e.n++; perKw.set(sn.keywordId, e); }
  const seenInSnap = new Set<string>();
  for (const it of items) {
    if (!isAdBlock(it.block)) continue; const sn = snapDay.get(it.snapshotId); if (!sn) continue; const e = perKw.get(sn.keywordId); if (!e) continue;
    const k = `${it.snapshotId}|${it.isUs ? "us" : it.domain}`; if (seenInSnap.has(k)) continue; seenInSnap.add(k);
    if (it.isUs) e.us++; else e.adv.set(it.domain, (e.adv.get(it.domain) ?? 0) + 1);
  }
  for (const [kid, e] of perKw) {
    const k = kwById.get(kid); if (!k || e.n < 3 || e.us > 0) continue;
    const top = [...e.adv].filter(([, n]) => n / e.n >= 0.3).sort((a, b) => b[1] - a[1]);
    if (top.length) gaps.push({ keywordId: kid, text: k.text, cluster: k.cluster, advertisers: top.slice(0, 3).map(([d]) => d), competitorShare: Math.round((top[0]![1] / e.n) * 100) });
  }
  gaps.sort((a, b) => b.competitorShare - a.competitorShare);

  // positions per keyword (latest day)
  const pos = await db().select().from(schema.kwPositionsDaily).where(and(inArray(schema.kwPositionsDaily.keywordId, kws.map((k) => k.id).concat(["00000000-0000-0000-0000-000000000000"])), gte(schema.kwPositionsDaily.date, dayShift(today, -2)))).orderBy(desc(schema.kwPositionsDaily.date));
  const latestPos = new Map<string, (typeof pos)[number]>(); for (const p of pos) if (!latestPos.has(p.keywordId)) latestPos.set(p.keywordId, p);
  const keyList = kws.map((k) => ({ id: k.id, text: k.text, lang: k.lang, cluster: k.cluster, intent: k.intent, watch: k.watchSerp, ourAdShare: latestPos.get(k.id)?.ourAdShare ?? null, advertisers: latestPos.get(k.id)?.advertisersCount ?? null }));

  // the selected keyword: its snapshots, newest first
  let snapshots: SnapshotRowView[] = [];
  const selK = q.k && kwById.has(q.k) ? q.k : null;
  if (view === "keys" && selK) {
    const mine = (await db().select().from(S).where(and(eq(S.business, business), eq(S.keywordId, selK), sql`${S.slot} <> 'probe'`)).orderBy(desc(S.day), desc(S.takenAt)).limit(30));
    const its = mine.length ? await db().select().from(I).where(and(eq(I.business, business), inArray(I.snapshotId, mine.map((m) => m.id)))) : [];
    snapshots = mine.map((m) => ({ id: m.id, day: m.day, slot: m.slot, status: m.status, costUsd: money ? m.costMicros / 1e6 : null, items: its.filter((x) => x.snapshotId === m.id).sort((a, b) => a.block.localeCompare(b.block) || a.position - b.position).map((x) => ({ block: x.block, position: x.position, domain: x.domain, title: x.title, us: x.isUs })) }));
  }

  // the selected competitor
  let selectedCompetitor: BusinessView["selectedCompetitor"] = null;
  const selC = q.c && compById.has(q.c) ? q.c : null;
  if (view === "list" && selC) {
    const own = domOf(selC), c = compById.get(selC)!;
    const heads = items.filter((it) => isAdBlock(it.block) && own.some((o) => it.domain === o || it.domain.endsWith(`.${o}`)) && it.title);
    const headlines = [...new Set(heads.map((h) => h.title))].slice(0, 12);
    const lib = c.kind === "person" ? [] : await db().select().from(A).where(and(eq(A.business, business), eq(A.competitorId, selC))).orderBy(desc(A.lastSeen)).limit(20);
    const byDay = new Map<string, Set<string>>(); for (const h of heads) { const t = byDay.get(h.day) ?? new Set(); t.add(h.snapshotId); byDay.set(h.day, t); }
    selectedCompetitor = { id: selC, headlines: c.kind === "person" ? [] : headlines, metaItems: lib.map((l) => ({ id: l.id, text: l.textUntrusted, title: l.title, url: l.snapshotUrl, firstSeen: l.firstSeen, lastSeen: l.lastSeen, source: l.source })), history: [...byDay].map(([day, set]) => ({ day, n: set.size })).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 14) };
  }

  // last Auction Insights
  let auction: BusinessView["auction"] = null;
  const li = await lastImport(business);
  if (li) {
    const rows = await db().select().from(schema.auctionInsightsRows).where(eq(schema.auctionInsightsRows.importId, li.id));
    auction = { period: `${li.periodFrom} — ${li.periodTo}`, level: li.level, objectName: li.objectName, warnings: li.warnings, rows: rows.sort((a, b) => Number(b.isUs) - Number(a.isUs) || (b.impressionShare ?? 0) - (a.impressionShare ?? 0)).map((r) => ({ domain: r.isUs ? "Мы" : r.domain, competitor: r.competitorId ? compById.get(r.competitorId)?.name ?? null : null, isUs: r.isUs, impressionShare: r.impressionShare, overlapRate: r.overlapRate, positionAboveRate: r.positionAboveRate, topOfPageRate: r.topOfPageRate, outrankingShare: r.outrankingShare, belowThreshold: r.belowThreshold })) };
  }
    // radar of the Meta Ad Library (only on its tab: one more query)
  let radar: Radar | null = null;
  if (view === "radar") {
    const rows = await db().select().from(A).where(and(eq(A.business, business), eq(A.platform, "meta"), gte(A.lastSeen, dayShift(today, -120)))).orderBy(desc(A.lastSeen)).limit(400);
    radar = buildRadar(rows.filter((r) => !r.competitorId || compById.get(r.competitorId)?.kind !== "person").map((r) => ({
      id: r.id, competitorId: r.competitorId, competitor: (r.competitorId ? compById.get(r.competitorId)?.name : null) ?? (r.pageName || "Без названия"), externalId: r.externalId, title: r.title, text: r.textUntrusted, url: r.snapshotUrl,
      firstSeen: r.firstSeen, lastSeen: r.lastSeen, deliveryStart: r.deliveryStart, deliveryStop: r.deliveryStop, languages: r.languages, platforms: r.details?.platforms ?? [], captions: r.details?.captions ?? [], createdOn: r.details?.createdOn ?? null, euReach: r.euReach,
    })), today);
  }
  const lastDay = snaps.reduce((m, x) => (x.day > m ? x.day : m), "");
  const [libLast] = await db().select({ d: sql<string | null>`max(${A.lastSeen})::text`, api: sql<number>`count(*) filter (where ${A.source} = 'api')::int` }).from(A).where(eq(A.business, business));
  return {
    business, settings,
    freshness: { serpLastDay: lastDay || null, auction: li ? { periodTo: li.periodTo, uploadedAt: li.createdAt.toISOString() } : null, adLibraryLast: libLast?.d ?? null, adLibrarySource: !libLast?.d ? "none" : (libLast.api ?? 0) > 0 ? "api" : "manual" },
    snapshots30: snaps.length, watchedKeys: kws.filter((k) => k.watchSerp).length, totalKeys: kws.length,
    events, newEvents: events.filter((e) => e.fresh).length, digest: dg ? { weekStart: dg.weekStart, mode: dg.mode, text: dg.text } : null,
    competitors: compRows, unknownAdvertisers: unknown, map: { clusters, rows: mapRows }, gaps: gaps.slice(0, 12), auction, keyList, snapshots, selectedKeyword: selK, selectedCompetitor, radar,
  };
}

/** How many new findings: for the Overview block and the menu badge (a count, no text). */
export async function newFindingsCount(s: Session, businesses: Business[], today: string): Promise<number> {
  const mine = businesses.filter((b) => can(s, "competitors.read", { business: b }));
  if (!mine.length) return 0;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.competitorEvents).where(and(inArray(schema.competitorEvents.business, mine), gte(schema.competitorEvents.day, dayShift(today, -13)), isNull(schema.competitorEvents.dismissedAt), isNull(schema.competitorEvents.seenAt)));
  return r?.n ?? 0;
}
