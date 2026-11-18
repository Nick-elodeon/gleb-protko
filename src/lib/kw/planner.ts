/**
 * Keyword Planner (M2-4, MARKETING-PLAN D.3): `kw.planner.monthly` on the 5th and the «Идеи» button. READ ONLY (Keyword Planning is a
 * read service). The geo / language constants are [П]: before every run the ids are checked by a GAQL query
 * (`geo_target_constant`, `language_constant`); a mismatch stops the run with a clear message instead of storing numbers for
 * another country or language. One language per request (Google's rule), the pace is one request per second per customer.
 * Niche LV/RU queries come back as «0–10»: the numbers are stored as a range of the last 12 months and are never read as absolute.
 */
import { and, eq, notInArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { KwLang } from "../db/schema/kw";
import { readSecret } from "../integrations/credentials";
import { accessToken, parseGoogleSecret } from "../integrations/google/auth";
import { GoogleAdsError, GoogleQuotaStop } from "../integrations/google/errors";
import { GoogleOps, gaql, planner } from "../ads/providers/google-api";
import { googleCabinet } from "../ads/providers/google";
import type { ProviderCtx } from "../ads/providers/types";
import { googleOpsState } from "../ads/sync/google";
import { normalizeKeyword } from "./normalize";

export const PLANNER_GEO = { id: "2428", name: "Latvia", country: "LV" } as const;
export const PLANNER_LANG: Record<KwLang, { id: string; code: string }> = { lv: { id: "1020", code: "lv" }, ru: { id: "1031", code: "ru" }, en: { id: "1000", code: "en" } };
export const CHUNK = 500;
export const PACE_MS = 1_000;

export type Verified = { ok: true } | { ok: false; reason: string };

/** Verify the constants against Google itself (2 operations). */
export async function verifyConstants(ctx: ProviderCtx): Promise<Verified> {
  const geo = await gaql(ctx, `SELECT geo_target_constant.id, geo_target_constant.country_code, geo_target_constant.name, geo_target_constant.target_type FROM geo_target_constant WHERE geo_target_constant.id = ${PLANNER_GEO.id}`);
  const g = geo[0]?.geoTargetConstant;
  if (!g || String(g.countryCode) !== PLANNER_GEO.country) return { ok: false, reason: `Код региона ${PLANNER_GEO.id} в Google не соответствует Латвии (получено: ${g?.name ?? "ничего"}). Запуск остановлен, цифры не записаны.` };
  const ids = Object.values(PLANNER_LANG).map((l) => l.id).join(", ");
  const langs = await gaql(ctx, `SELECT language_constant.id, language_constant.code, language_constant.name FROM language_constant WHERE language_constant.id IN (${ids})`);
  const byId = new Map(langs.map((r) => [String(r.languageConstant?.id), String(r.languageConstant?.code ?? "")]));
  for (const [k, l] of Object.entries(PLANNER_LANG)) if (byId.get(l.id) !== l.code) return { ok: false, reason: `Код языка ${l.id} (${k}) в Google не совпал с «${l.code}». Запуск остановлен, цифры не записаны.` };
  return { ok: true };
}

const MONTHS: Record<string, string> = { JANUARY: "01", FEBRUARY: "02", MARCH: "03", APRIL: "04", MAY: "05", JUNE: "06", JULY: "07", AUGUST: "08", SEPTEMBER: "09", OCTOBER: "10", NOVEMBER: "11", DECEMBER: "12" };
export type PlannerMetrics = { text: string; avg: number | null; low: number | null; high: number | null; monthly: { month: string; searches: number | null }[]; competition: string | null; competitionIndex: number | null; bidLowMicros: number | null; bidHighMicros: number | null };

const int = (v: unknown): number | null => { if (v === null || v === undefined || v === "") return null; const n = Number(v); return Number.isFinite(n) ? Math.round(n) : null; };

/** One result of `generateKeywordHistoricalMetrics` / `generateKeywordIdeas` → the stored shape. */
export function mapMetrics(r: { text?: string; keywordMetrics?: Record<string, any>; keywordIdeaMetrics?: Record<string, any> }): PlannerMetrics { // eslint-disable-line @typescript-eslint/no-explicit-any
  const m = r.keywordMetrics ?? r.keywordIdeaMetrics ?? {};
  const monthly = ((m.monthlySearchVolumes ?? []) as { month?: string; year?: string | number; monthlySearches?: string | number }[])
    .map((x) => ({ month: `${x.year}-${MONTHS[String(x.month)] ?? "00"}`, searches: int(x.monthlySearches) })).sort((a, b) => a.month.localeCompare(b.month)).slice(-12);
  const vals = monthly.map((x) => x.searches).filter((x): x is number => x !== null);
  return {
    text: String(r.text ?? ""), avg: int(m.avgMonthlySearches), low: vals.length ? Math.min(...vals) : int(m.avgMonthlySearches), high: vals.length ? Math.max(...vals) : int(m.avgMonthlySearches), monthly,
    competition: m.competition ? String(m.competition) : null, competitionIndex: int(m.competitionIndex), bidLowMicros: int(m.lowTopOfPageBidMicros), bidHighMicros: int(m.highTopOfPageBidMicros),
  };
}

let last = 0;
export type Pace = (ms: number) => Promise<void>;
async function pace(sleep: Pace, now: () => number) { const wait = last + PACE_MS - now(); if (wait > 0) await sleep(wait); last = now(); }

/** Context of the first bound Google account; null when there is none. */
export async function plannerContext(now = new Date(), sleep?: Pace): Promise<{ ctx: ProviderCtx; ops: GoogleOps } | null> {
  const [a] = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "google"), eq(schema.adAccounts.syncEnabled, true))).orderBy(schema.adAccounts.name).limit(1);
  if (!a?.credentialId) return null;
  const secret = parseGoogleSecret(await readSecret(a.credentialId));
  const token = await accessToken(secret, { now: now.getTime() });
  const st = await googleOpsState(now);
  const ops = new GoogleOps({ limit: st.limit, usedToday: st.used, sleep });
  return { ctx: { token, account: googleCabinet(a), throttle: ops, google: { loginCustomerId: a.loginCustomerId, developerToken: secret.developerToken } }, ops };
}

export type PlannerResult = { ok: boolean; skipped?: string; error?: string; keywords: number; requests: number };
export type PlannerOpts = { now?: Date; sleep?: Pace; clock?: () => number; ctx?: { ctx: ProviderCtx; ops: GoogleOps }; business?: Business };

/** The 5th of the month: metrics of the whole core (idea / active / paused), one request per (business, language, chunk). */
export async function runPlannerMonthly(o: PlannerOpts = {}): Promise<PlannerResult> {
  const now = o.now ?? new Date(), sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), clock = o.clock ?? Date.now;
  const c = o.ctx ?? await plannerContext(now, o.sleep).catch(() => null);
  if (!c) return { ok: true, skipped: "Keyword Planner недоступен до подключения Google Ads.", keywords: 0, requests: 0 };
  const month = `${now.toISOString().slice(0, 7)}-01`;
  let keywords = 0, requests = 0;
  try {
    const v = await verifyConstants(c.ctx);
    if (!v.ok) return { ok: false, error: v.reason, keywords, requests };
    const rows = await db().select().from(schema.kwKeywords).where(and(o.business ? eq(schema.kwKeywords.business, o.business) : undefined, notInArray(schema.kwKeywords.status, ["rejected", "negative"])));
    const groups = new Map<string, typeof rows>();
    for (const r of rows) groups.set(`${r.business}:${r.lang}`, [...(groups.get(`${r.business}:${r.lang}`) ?? []), r]);
    for (const [key, list] of groups) {
      const lang = key.split(":")[1] as KwLang;
      for (let i = 0; i < list.length; i += CHUNK) {
        const part = list.slice(i, i + CHUNK);
        await pace(sleep, clock);
        const res = await planner<{ results?: { text?: string; keywordMetrics?: Record<string, unknown> }[] }>(c.ctx, "generateKeywordHistoricalMetrics", {
          keywords: part.map((k) => k.text), geoTargetConstants: [`geoTargetConstants/${PLANNER_GEO.id}`], language: `languageConstants/${PLANNER_LANG[lang].id}`, keywordPlanNetwork: "GOOGLE_SEARCH", includeAdultKeywords: false,
        });
        requests++;
        const byText = new Map((res.results ?? []).map((r) => [normalizeKeyword(String(r.text ?? "")), mapMetrics(r)]));
        const values = part.flatMap((k) => { const m = byText.get(k.normalized); return m ? [{ keywordId: k.id, month, geo: PLANNER_GEO.id, lang, avgMonthlySearches: m.avg, rangeLow: m.low, rangeHigh: m.high, monthly: m.monthly, competition: m.competition, competitionIndex: m.competitionIndex, bidLowMicros: m.bidLowMicros, bidHighMicros: m.bidHighMicros, fetchedAt: now }] : []; });
        if (values.length) {
          await db().insert(schema.kwMetricsMonthly).values(values).onConflictDoUpdate({ target: [schema.kwMetricsMonthly.keywordId, schema.kwMetricsMonthly.month, schema.kwMetricsMonthly.geo, schema.kwMetricsMonthly.lang], set: { avgMonthlySearches: sqlExcluded("avg_monthly_searches"), rangeLow: sqlExcluded("range_low"), rangeHigh: sqlExcluded("range_high"), monthly: sqlExcluded("monthly"), competition: sqlExcluded("competition"), competitionIndex: sqlExcluded("competition_index"), bidLowMicros: sqlExcluded("bid_low_micros"), bidHighMicros: sqlExcluded("bid_high_micros"), fetchedAt: sqlExcluded("fetched_at") } });
          keywords += values.length;
        }
      }
    }
    return { ok: true, keywords, requests };
  } catch (e) {
    if (e instanceof GoogleQuotaStop) return { ok: false, skipped: "ops_limit", error: e.message, keywords, requests };
    return { ok: false, error: e instanceof GoogleAdsError || e instanceof Error ? e.message.slice(0, 300) : "Ошибка Keyword Planner", keywords, requests };
  }
}

const sqlExcluded = (col: string) => sql.raw(`excluded."${col}"`);

export type Idea = PlannerMetrics & { lang: KwLang; normalized: string; known: boolean };
/** Top-of-page bids are money: a reader without money access (SMM) gets the volumes only (M1 «SMM без денег», M2 review). */
export const ideasForReader = (ideas: Idea[], money: boolean): Idea[] => (money ? ideas : ideas.map((i) => ({ ...i, bidLowMicros: null, bidHighMicros: null })));
/** The «Идеи» button: Keyword Planner ideas by seed words and/or the site URL. Nothing is stored: the owner adds the chosen ones. */
export async function fetchIdeas(business: Business, input: { lang: KwLang; seeds?: string[]; url?: string }, o: PlannerOpts = {}): Promise<{ ok: boolean; ideas: Idea[]; error?: string }> {
  const seeds = (input.seeds ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 10);
  if (!seeds.length && !input.url) return { ok: false, ideas: [], error: "Нужны слова или адрес сайта." };
  const now = o.now ?? new Date(), sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), clock = o.clock ?? Date.now;
  const c = o.ctx ?? await plannerContext(now, o.sleep).catch(() => null);
  if (!c) return { ok: false, ideas: [], error: "Keyword Planner недоступен до подключения Google Ads." };
  try {
    const v = await verifyConstants(c.ctx);
    if (!v.ok) return { ok: false, ideas: [], error: v.reason };
    await pace(sleep, clock);
    const body: Record<string, unknown> = { geoTargetConstants: [`geoTargetConstants/${PLANNER_GEO.id}`], language: `languageConstants/${PLANNER_LANG[input.lang].id}`, keywordPlanNetwork: "GOOGLE_SEARCH", pageSize: 50, includeAdultKeywords: false };
    if (seeds.length && input.url) body.keywordAndUrlSeed = { url: input.url, keywords: seeds };
    else if (seeds.length) body.keywordSeed = { keywords: seeds };
    else body.urlSeed = { url: input.url };
    const res = await planner<{ results?: { text?: string; keywordIdeaMetrics?: Record<string, unknown> }[] }>(c.ctx, "generateKeywordIdeas", body);
    const known = new Set((await db().select({ n: schema.kwKeywords.normalized }).from(schema.kwKeywords).where(and(eq(schema.kwKeywords.business, business), eq(schema.kwKeywords.lang, input.lang)))).map((r) => r.n));
    const ideas = (res.results ?? []).map((r) => { const m = mapMetrics(r); const normalized = normalizeKeyword(m.text); return { ...m, lang: input.lang, normalized, known: known.has(normalized) }; }).filter((i) => i.normalized);
    return { ok: true, ideas };
  } catch (e) {
    return { ok: false, ideas: [], error: e instanceof Error ? e.message.slice(0, 300) : "Ошибка Keyword Planner" };
  }
}
