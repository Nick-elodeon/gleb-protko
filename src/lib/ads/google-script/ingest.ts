/**
 * Writes of the Google Ads Script feed (POST /api/ads/google/ingest). The script runs inside the advertiser's cabinet, so there is no OAuth
 * credential: the cabinet is an `ad_accounts` row (platform google, `meta.mode = "script"`, no `credential_id`). Everything lands through the
 * same store functions as the API sync (`sync/google-store.ts`), so /ads, /marketing and the scope by business see it at once. Idempotent:
 * the same days sent twice overwrite the same rows. The business of a campaign is resolved by `binding.ts` (prefix / account), never here.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount } from "@/lib/db/schema";
import { closedPeriods, loadBindingContext } from "../binding";
import { microsToCents } from "../google-units";
import type { ProviderQuality, ProviderSearchTerm } from "../providers/google";
import type { ProviderBreakdown, ProviderStat } from "../providers/types";
import { localDay } from "../sync/shared";
import { openMonths } from "../sync/run";
import { campaignBusinessIds, ensureGoogleObjects, pruneSearchTerms, upsertGoogleBreakdowns, upsertGoogleStats, upsertKeywordQuality, upsertSearchTerms } from "../sync/google-store";
import type { IngestPayloadT } from "./payload";

export class IngestRefused extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "IngestRefused"; }
}

export type IngestResult = { account: string; days: number; stats: number; searchTerms: number; keywords: number; campaigns: number; breakdowns: number };
export type ScriptMeta = { mode: "script"; lastIngestAt: string; lastDay: string; ingests: number; rows: number; lastBytes: number };

const fmtId = (d: string) => `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;

/** Finds or creates the cabinet row. A cabinet with another currency is refused: its money is stored in 1/100 of that currency. */
export async function ensureScriptAccount(p: Pick<IngestPayloadT, "customerId" | "currency" | "timezone">): Promise<AdAccount> {
  const T = schema.adAccounts;
  const find = async () => (await db().select().from(T).where(and(eq(T.platform, "google"), eq(T.externalId, p.customerId))))[0];
  let a = await find();
  if (!a) {
    await db().insert(T).values({ platform: "google", externalId: p.customerId, name: `Google Ads ${fmtId(p.customerId)}`, currency: p.currency, timezone: p.timezone, status: "active", accessLevel: "production", syncEnabled: true, meta: { mode: "script" } }).onConflictDoNothing();
    a = (await find())!;
  }
  if (a.currency.toUpperCase() !== p.currency) throw new IngestRefused(`Валюта кабинета ${a.currency}, в запросе ${p.currency}: данные не приняты.`, 422);
  return a;
}

const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export async function ingestPayload(p: IngestPayloadT, o: { bytes: number; now?: Date }): Promise<IngestResult> {
  const now = o.now ?? new Date();
  const account = await ensureScriptAccount(p);
  const bc = await loadBindingContext();
  const closed = await closedPeriods();
  const cur = account.currency.toUpperCase();

  const names = new Map<string, string>();
  const camps = new Map<string, { date: string; name: string; status: string | null; budgetMicros: number | null }>();
  for (const d of [...p.days].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const c of d.campaigns) { if (c.name) names.set(c.id, c.name); camps.set(c.id, { date: d.date, name: c.name, status: c.status ?? null, budgetMicros: c.budgetMicros ?? null }); }
  }
  for (const d of p.days) {
    for (const g of d.adGroups) if (g.campaignName && !names.has(g.campaignId)) names.set(g.campaignId, g.campaignName);
    for (const k of d.keywords) if (k.campaignName && !names.has(k.campaignId)) names.set(k.campaignId, k.campaignName);
  }

  const base = (date: string, m: { costMicros: number; impressions: number; clicks: number; conversions: number; conversionsValue: number }) => ({
    date, currency: cur, spendCents: microsToCents(m.costMicros), impressions: Math.round(num(m.impressions)), reach: null, frequency: null, clicks: Math.round(num(m.clicks)), linkClicks: Math.round(num(m.clicks)),
    leads: 0, messages: 0, purchases: 0, purchaseValueCents: 0, video3s: null, videoThruplay: null, videoP25: null, videoP50: null, videoP75: null, videoP100: null,
    qualityRanking: null, engagementRanking: null, conversionRanking: null, actions: {} as Record<string, number>,
    conversions: num(m.conversions), conversionsValueCents: Math.round(num(m.conversionsValue) * 100), invalidClicks: null,
  });
  const stats: ProviderStat[] = [];
  const terms: ProviderSearchTerm[] = [];
  const quality: { date: string; q: ProviderQuality }[] = [];
  // device / hour: the same table and the same rule as the API sync (`leads` of a Google breakdown = Google conversions, rounded)
  const breakdowns: ProviderBreakdown[] = [];
  let keywordRows = 0;
  for (const d of p.days) {
    for (const c of d.campaigns) stats.push({
      ...base(d.date, c), level: "campaign", objectExternalId: c.id, campaignExternalId: c.id, adsetExternalId: null, names: { campaign: names.get(c.id) ?? c.name },
      // share of the search auction (null when the script did not send it: older script or not a search campaign)
      searchIs: c.searchIs ?? null, searchBudgetLostIs: c.searchBudgetLostIs ?? null, searchRankLostIs: c.searchRankLostIs ?? null, topImpPct: c.topImpPct ?? null, absTopImpPct: c.absTopImpPct ?? null,
    });
    for (const b of d.breakdowns) breakdowns.push({
      objectExternalId: b.campaignId, campaignExternalId: b.campaignId, date: d.date, dimension: b.dimension, value: b.value, currency: cur,
      spendCents: microsToCents(b.costMicros), impressions: Math.round(num(b.impressions)), reach: null, clicks: Math.round(num(b.clicks)), leads: Math.round(num(b.conversions)),
    });
    for (const g of d.adGroups) stats.push({ ...base(d.date, g), level: "ad_group", objectExternalId: g.id, campaignExternalId: g.campaignId, adsetExternalId: g.id, names: { campaign: names.get(g.campaignId), adset: g.name } });
    for (const k of d.keywords) {
      const ext = `${k.adGroupId}~${k.id}`;
      stats.push({ ...base(d.date, k), level: "keyword", objectExternalId: ext, campaignExternalId: k.campaignId, adsetExternalId: k.adGroupId, names: { campaign: names.get(k.campaignId), adset: k.adGroupName, ad: k.text } });
      keywordRows++;
      if (k.qualityScore != null) quality.push({ date: d.date, q: { keywordExternalId: ext, campaignExternalId: k.campaignId, adGroupExternalId: k.adGroupId, text: k.text, matchType: k.matchType.toUpperCase(), qualityScore: k.qualityScore, ctr: k.ctr ?? null, adRelevance: k.adRelevance ?? null, landing: k.landing ?? null, cpcBidCents: k.cpcBidMicros != null ? microsToCents(k.cpcBidMicros) : null } });
    }
    for (const t of d.searchTerms) terms.push({
      campaignExternalId: t.campaignId, adGroupExternalId: t.adGroupId, date: d.date, term: t.term, matchedKeyword: t.matchedKeyword, matchType: t.matchType ? t.matchType.toUpperCase() : null,
      view: t.adGroupId ? "search_term_view" : "campaign_search_term_view", status: t.status ?? null, clicks: Math.round(t.clicks), impressions: Math.round(t.impressions), costCents: microsToCents(t.costMicros), conversions: t.conversions,
    });
  }

  await ensureGoogleObjects(account, stats, bc);
  const ids = [...new Set([...stats.map((s) => s.campaignExternalId), ...terms.map((t) => t.campaignExternalId), ...breakdowns.map((b) => b.campaignExternalId)])];
  const biz = await campaignBusinessIds(account, ids, bc, names);

  // the latest known status / budget / name of each campaign (the placeholder objects carry none)
  const O = schema.adsObjects;
  for (const [cid, c] of camps) {
    const st = c.status ? c.status.toUpperCase() : null;
    await db().update(O).set({
      ...(c.name ? { name: c.name } : {}), ...(st ? { status: st, effectiveStatus: st, removedAt: st === "REMOVED" ? now : null } : {}),
      ...(c.budgetMicros != null ? { budgetDailyCents: microsToCents(c.budgetMicros), budgetResource: "campaign" as const } : {}), syncedAt: now,
    }).where(and(eq(O.platform, "google"), eq(O.level, "campaign"), eq(O.accountId, account.externalId), eq(O.externalId, cid)));
  }

  // a closed month is frozen: the feed never rewrites or adds its numbers
  const nStats = await upsertGoogleStats(account, openMonths(stats, closed), biz, now);
  const nTerms = await upsertSearchTerms(account, openMonths(terms, closed), biz, now);
  const nBreak = breakdowns.length ? await upsertGoogleBreakdowns(account, openMonths(breakdowns, closed), biz, now) : 0;
  const byDay = new Map<string, ProviderQuality[]>();
  for (const x of quality) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x.q]);
  for (const [date, rows] of byDay) await upsertKeywordQuality(account, rows, biz, date, now);
  if (terms.length) {
    await pruneSearchTerms(account, localDay(account.timezone, now));
    try {
      const S = await import("../search-terms");
      await S.inheritHumanLabels();
      for (const b of ["polar", "homestory"] as const) await S.classifyPending(b, { today: localDay(account.timezone, now), useAi: false });
    } catch { /* labels are a convenience */ }
  }

  const lastDay = p.days.map((d) => d.date).sort().at(-1)!;
  const prev = (account.meta as { ingests?: number; rows?: number } | null) ?? {};
  const meta: ScriptMeta = { mode: "script", lastIngestAt: now.toISOString(), lastDay, ingests: (prev.ingests ?? 0) + 1, rows: nStats + nTerms, lastBytes: o.bytes };
  await db().update(schema.adAccounts).set({
    syncedAt: now, lastError: null, meta: sql`coalesce(${schema.adAccounts.meta}, '{}'::jsonb) || ${JSON.stringify(meta)}::jsonb`,
    syncState: sql`coalesce(${schema.adAccounts.syncState}, '{}'::jsonb) || ${JSON.stringify({ script: { at: now.toISOString(), ok: true, rows: nStats + nTerms } })}::jsonb`,
  }).where(eq(schema.adAccounts.id, account.id));
  // observability without the body: counts only (ads_api_usage is the API quota counter, a script call is not an API operation)
  console.info("[google-script]", JSON.stringify({ account: account.externalId, days: p.days.length, stats: nStats, terms: nTerms, keywords: keywordRows, breakdowns: nBreak, bytes: o.bytes }));
  return { account: account.externalId, days: p.days.length, stats: nStats, searchTerms: nTerms, keywords: keywordRows, campaigns: camps.size, breakdowns: nBreak };
}

export type ScriptStatus = { accounts: { externalId: string; name: string; lastIngestAt: string | null; lastDay: string | null; ingests: number }[]; lastIngestAt: string | null };
export async function scriptStatus(): Promise<ScriptStatus> {
  const rows = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "google"), sql`${schema.adAccounts.meta}->>'mode' = 'script'`)).orderBy(schema.adAccounts.name);
  const accounts = rows.map((a) => { const m = (a.meta ?? {}) as Partial<ScriptMeta>; return { externalId: a.externalId, name: a.name, lastIngestAt: m.lastIngestAt ?? null, lastDay: m.lastDay ?? null, ingests: m.ingests ?? 0 }; });
  return { accounts, lastIngestAt: accounts.map((a) => a.lastIngestAt).filter((x): x is string => !!x).sort().at(-1) ?? null };
}
