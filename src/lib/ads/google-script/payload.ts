/**
 * Token-less Google Ads feed (Google Ads Script, `docs/runbooks/google-ads-script.js`): the versioned payload and the pure helpers.
 * Pure on purpose (zod only): the owner's card imports `scriptFreshness` from here, so no server-only module may be pulled in.
 * Money: the script sends the raw `cost_micros`; the endpoint converts once per row with `microsToCents` (the same rounding as the API sync).
 */
import { z } from "zod";

export const INGEST_VERSION = 1;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const SKEW_SECONDS = 600;
/** Hourly script: no ingest for 26 hours means the script stopped (or lost its authorisation). */
export const STALE_HOURS = 26;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine((s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s; }, "date");
const id = z.union([z.string().regex(/^\d{1,20}$/u), z.number().int().nonnegative()]).transform(String);
const count = z.number().finite().min(0).max(1e12);
const micros = z.number().finite().min(0).max(1e18);
const metrics = {
  costMicros: micros, impressions: count, clicks: count,
  conversions: z.number().finite().min(0).max(1e12).default(0), conversionsValue: z.number().finite().min(0).max(1e15).default(0),
};

/** Share of the search auction, 0..1 (sent by script versions with the share fields; older scripts omit them). */
const share = z.number().finite().min(0).max(1).optional().nullable();
const campaign = z.object({
  id, name: z.string().max(300), status: z.string().max(40).optional().nullable(), budgetMicros: micros.optional().nullable(), ...metrics,
  searchIs: share, searchBudgetLostIs: share, searchRankLostIs: share, topImpPct: share, absTopImpPct: share,
});
/** Campaign × device / hour of a day (optional: older scripts do not send it). Hour is "00".."23" in the cabinet time zone. */
export const BREAKDOWN_DIMS = ["device", "hour"] as const;
const breakdown = z.object({
  campaignId: id, dimension: z.enum(BREAKDOWN_DIMS), value: z.string().min(1).max(40).regex(/^[A-Za-z0-9_]+$/u),
  costMicros: micros, impressions: count, clicks: count, conversions: z.number().finite().min(0).max(1e12).default(0),
});
const adGroup = z.object({ id, campaignId: id, name: z.string().max(300).default(""), campaignName: z.string().max(300).optional(), status: z.string().max(40).optional().nullable(), ...metrics });
const keyword = z.object({
  id, adGroupId: id, campaignId: id, text: z.string().max(300), matchType: z.string().max(20).default("BROAD"), campaignName: z.string().max(300).optional(), adGroupName: z.string().max(300).optional(), ...metrics,
  qualityScore: z.number().int().min(1).max(10).optional().nullable(),
  ctr: z.string().max(40).optional().nullable(), adRelevance: z.string().max(40).optional().nullable(), landing: z.string().max(40).optional().nullable(),
  cpcBidMicros: micros.optional().nullable(),
});
const searchTerm = z.object({
  campaignId: id, adGroupId: z.union([id, z.literal(""), z.null()]).optional().transform((v) => (v === "0" || v == null ? "" : v)), term: z.string().min(1).max(600), matchedKeyword: z.string().max(300).default(""),
  matchType: z.string().max(20).optional().nullable(), status: z.string().max(40).optional().nullable(),
  clicks: count, impressions: count, costMicros: micros, conversions: z.number().finite().min(0).max(1e12).default(0),
});

export const IngestPayload = z.object({
  v: z.literal(INGEST_VERSION),
  customerId: z.string().regex(/^\d{3}-?\d{3}-?\d{4}$/u).transform((s) => s.replace(/-/gu, "")),
  currency: z.string().regex(/^[A-Za-z]{3}$/u).transform((s) => s.toUpperCase()),
  timezone: z.string().min(1).max(64).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "timezone"),
  generatedAt: z.string().datetime({ offset: true }),
  days: z.array(z.object({
    date: day,
    campaigns: z.array(campaign).max(5000).default([]),
    adGroups: z.array(adGroup).max(20000).optional().default([]),
    keywords: z.array(keyword).max(40000).optional().default([]),
    searchTerms: z.array(searchTerm).max(40000).optional().default([]),
    breakdowns: z.array(breakdown).max(40000).optional().default([]),
  })).min(1).max(40),
});
export type IngestPayloadT = z.infer<typeof IngestPayload>;

export type ScriptFreshness = { state: "never" | "fresh" | "stale"; ageHours: number | null };
/** Pure: state of the script feed from the time of the last accepted ingest. */
export function scriptFreshness(last: Date | string | null | undefined, now: Date = new Date()): ScriptFreshness {
  if (!last) return { state: "never", ageHours: null };
  const t = new Date(last).getTime();
  if (Number.isNaN(t)) return { state: "never", ageHours: null };
  const h = Math.max(0, (now.getTime() - t) / 3_600_000);
  return { state: h > STALE_HOURS ? "stale" : "fresh", ageHours: Math.round(h * 10) / 10 };
}
