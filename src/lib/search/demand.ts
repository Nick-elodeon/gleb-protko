/**
 * Search demand of a phrase in Latvia (port of Social Assist KW1 `keyword-volumes.ts` + `google-ads-keywords.ts`): Google Ads Keyword Planner
 * (`generateKeywordHistoricalMetrics`, `generateKeywordIdeas`, read only) is the primary source; Bing Webmaster impressions are an optional,
 * separate second number. Nothing is estimated: a missing number stays null and the screen says «нет данных».
 *
 * Which Google access is used, in order:
 *   1. the Google Ads cabinet bound in the panel («Реклама → Google», the owner's encrypted credential): `kw/planner.plannerContext`;
 *   2. the panel's service account from the key FILE (`GOOGLE_SERVICE_ACCOUNT_FILE`) + `GOOGLE_ADS_CUSTOMER_ID` (the SA added to that account).
 * Neither → «не подключено», the screen still works with what is cached.
 *
 * Cache `kw_demand_cache`: public market numbers only (phrase, numbers), global, 30 days (Google «no data» 7 days, Bing 14 days).
 * Caps `kw_api_usage`: calls per source and UTC day (`KEYWORD_GOOGLE_DAILY_OPS`, `KEYWORD_BING_DAILY_OPS`); a run stops at the cap, never fails.
 * Adult phrases are never asked for (Google is told `includeAdultKeywords: false`, and our own filter drops them before and after).
 */
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { DemandPoint, KwDemandRow } from "@/lib/db/schema";
import type { KwLang } from "@/lib/db/schema/kw";
import { env } from "@/lib/env";
import { GoogleOps, planner } from "@/lib/ads/providers/google-api";
import type { ProviderCtx } from "@/lib/ads/providers/types";
import { explain, GoogleAdsError, GoogleQuotaStop } from "@/lib/integrations/google/errors";
import { digits } from "@/lib/integrations/google/auth";
import { mapMetrics, plannerContext, PLANNER_GEO, PLANNER_LANG, verifyConstants } from "@/lib/kw/planner";
import { normalizeKeyword } from "@/lib/kw/normalize";
import { ADS_SCOPE, GoogleSaError, SA_ERROR_TEXT, saConfigured, saDeveloperToken, saToken } from "./google-sa";
import { BingError, bingConfigured, bingKeywordStats, bingRelated } from "./bing";

export const GEO = "LV";
const DAY = 86_400_000;
export const TTL = { ok: 30 * DAY, nodata: 7 * DAY, bing: 14 * DAY } as const;
const BATCH = 100;

// ------------------------------------------------------------------ adult / escort filter (word starts, lv / ru / en)
const ADULT_STEMS = [
  "escort", "porn", "xxx", "sex", "erotic", "erotik", "nude", "naked", "hentai", "fetish", "bdsm", "brothel", "prostitut", "callgirl", "onlyfans", "camgirl", "milf", "striptiz", "stripclub", "swinger", "hookup",
  "секс", "порно", "эскорт", "проститут", "шлюх", "интим", "эротич", "эротик", "обнажен", "стриптиз", "бордел", "индивидуалк", "путан",
  "seks", "sekss", "pornogr", "eskort", "prostitūt", "intīm", "erotisk", "striptīz",
];
export function isAdultKeyword(v: string): boolean {
  const t = v.toLowerCase();
  if (/\b(call girls?|strip club|erotic massage)\b/u.test(t)) return true;
  return t.split(/[^\p{L}\p{N}]+/u).filter(Boolean).some((w) => ADULT_STEMS.some((s) => w.startsWith(s)));
}

// ------------------------------------------------------------------ model
export type Volume = {
  keyword: string; lang: KwLang;
  google: { avgMonthly: number | null; series: DemandPoint[]; competition: string | null; competitionIndex: number | null; lowBidMicros: number | null; highBidMicros: number | null } | null;
  /** Google answered «no data» for this phrase (fresh): different from «not asked yet». */
  googleNoData: boolean;
  bing: { impressions: number } | null;
  fetchedAt: string | null;
};
export type Stop = "QUOTA" | "DAILY_CAP" | "NOT_APPROVED" | "NO_ACCESS" | "AUTH" | "UNAVAILABLE" | null;
export type GoogleAccess = "panel" | "service_account" | "none";

export const STOP_TEXT: Record<Exclude<Stop, null>, string> = {
  QUOTA: "Google просит подождать: лимит запросов исчерпан. Цифры дозагрузятся позже.",
  DAILY_CAP: "Дневной предел запросов панели исчерпан. Остальное дозагрузится завтра.",
  NOT_APPROVED: "Cloud-проект пока на уровне Test: подайте заявку на уровень Explorer в «Google Ads API».",
  NO_ACCESS: "У ключа нет доступа к аккаунту Google Ads: добавьте e-mail сервисного аккаунта в аккаунт с ролью «Только чтение».",
  AUTH: "Google не принял ключ доступа. Проверьте подключение Google.",
  UNAVAILABLE: "Google Ads сейчас не ответил. Повторите позже.",
};

const idOf = (k: string, lang: string) => `${lang}|${k}`;
const series = (monthly: { month: string; searches: number | null }[]): DemandPoint[] => monthly.flatMap((m) => { const [y, mm] = m.month.split("-").map(Number); return y && mm && m.searches != null ? [{ y, m: mm, s: m.searches }] : []; });

function toVolume(keyword: string, lang: KwLang, g: KwDemandRow | undefined, b: KwDemandRow | undefined): Volume {
  return {
    keyword, lang,
    google: g && g.status === "ok" ? { avgMonthly: g.avgMonthly, series: g.series ?? [], competition: g.competition, competitionIndex: g.competitionIndex, lowBidMicros: g.lowBidMicros, highBidMicros: g.highBidMicros } : null,
    googleNoData: g?.status === "nodata",
    bing: b && b.status === "ok" && b.impressions != null ? { impressions: b.impressions } : null,
    fetchedAt: (g ?? b)?.fetchedAt.toISOString() ?? null,
  };
}

export type Item = { keyword: string; lang: KwLang };

/** Cached numbers only (no network). Expired rows count as missing. */
export async function readCached(items: Item[], now = new Date()) {
  const uniq = [...new Map(items.map((i) => { const k = normalizeKeyword(i.keyword); return [idOf(k, i.lang), { keyword: k, lang: i.lang }]; })).values()].filter((i) => i.keyword).slice(0, 500);
  const volumes = new Map<string, Volume>(), knownGoogle = new Set<string>(), knownBing = new Set<string>();
  if (!uniq.length) return { volumes, knownGoogle, knownBing };
  const C = schema.kwDemandCache;
  const rows = await db().select().from(C).where(and(eq(C.geo, GEO), gt(C.expiresAt, now), inArray(C.keyword, [...new Set(uniq.map((i) => i.keyword))])));
  const g = new Map<string, KwDemandRow>(), b = new Map<string, KwDemandRow>();
  for (const r of rows) if (r.source === "google") g.set(idOf(r.keyword, r.lang), r); else b.set(r.keyword, r);
  for (const i of uniq) {
    const id = idOf(i.keyword, i.lang), gr = g.get(id), br = b.get(i.keyword);
    if (gr) knownGoogle.add(id);
    if (br) knownBing.add(id);
    volumes.set(id, toVolume(i.keyword, i.lang, gr, br));
  }
  return { volumes, knownGoogle, knownBing };
}
export const volumeKey = (keyword: string, lang: string) => idOf(normalizeKeyword(keyword), lang);

/** Spend `ops` of today's cap for a source; false (nothing spent) when it would pass the cap. */
export async function allow(source: "google" | "bing", ops: number, now = new Date()): Promise<boolean> {
  const limit = source === "google" ? env().KEYWORD_GOOGLE_DAILY_OPS : env().KEYWORD_BING_DAILY_OPS;
  const day = now.toISOString().slice(0, 10);
  const r = await db().execute(sql`
    insert into kw_api_usage (source, day, ops) values (${source}, ${day}::date, ${ops}) on conflict (source, day) do update set ops = kw_api_usage.ops + ${ops}
    where kw_api_usage.ops + ${ops} <= ${limit} returning ops`) as unknown as { ops: number }[];
  return r.length > 0 && r[0].ops <= limit;
}
export async function usageToday(source: "google" | "bing", now = new Date()): Promise<number> {
  const [r] = await db().select({ ops: schema.kwApiUsage.ops }).from(schema.kwApiUsage).where(and(eq(schema.kwApiUsage.source, source), eq(schema.kwApiUsage.day, now.toISOString().slice(0, 10))));
  return r?.ops ?? 0;
}

async function saveGoogle(entries: { keyword: string; m: ReturnType<typeof mapMetrics> | null }[], lang: KwLang, now: Date) {
  const C = schema.kwDemandCache;
  const values = entries.map((e) => ({ keyword: normalizeKeyword(e.keyword), m: e.m })).filter((e) => e.keyword).map(({ keyword, m }) => {
    const ok = !!m && (m.avg != null || m.monthly.some((x) => x.searches != null) || m.competition != null);
    return { keyword, geo: GEO, lang, source: "google" as const, status: ok ? "ok" as const : "nodata" as const, avgMonthly: ok ? m!.avg : null, series: ok ? series(m!.monthly) : [], competition: ok ? m!.competition : null, competitionIndex: ok ? m!.competitionIndex : null, lowBidMicros: ok ? m!.bidLowMicros : null, highBidMicros: ok ? m!.bidHighMicros : null, impressions: null, fetchedAt: now, expiresAt: new Date(now.getTime() + (ok ? TTL.ok : TTL.nodata)) };
  });
  const uniq = [...new Map(values.map((v) => [v.keyword, v])).values()];
  if (!uniq.length) return;
  const ex = (c: string) => sql.raw(`excluded."${c}"`);
  await db().insert(C).values(uniq).onConflictDoUpdate({ target: [C.keyword, C.geo, C.lang, C.source], set: { status: ex("status"), avgMonthly: ex("avg_monthly"), series: ex("series"), competition: ex("competition"), competitionIndex: ex("competition_index"), lowBidMicros: ex("low_bid_micros"), highBidMicros: ex("high_bid_micros"), fetchedAt: ex("fetched_at"), expiresAt: ex("expires_at") } });
}
async function saveBing(keyword: string, impressions: number | null, now: Date) {
  const k = normalizeKeyword(keyword); if (!k) return;
  const C = schema.kwDemandCache;
  const v = { keyword: k, geo: GEO, lang: "any", source: "bing" as const, status: impressions != null ? "ok" as const : "nodata" as const, impressions, fetchedAt: now, expiresAt: new Date(now.getTime() + (impressions != null ? TTL.bing : TTL.nodata)) };
  await db().insert(C).values(v).onConflictDoUpdate({ target: [C.keyword, C.geo, C.lang, C.source], set: { status: v.status, impressions: v.impressions, fetchedAt: v.fetchedAt, expiresAt: v.expiresAt } });
}

// ------------------------------------------------------------------ Google access

export type DemandCtx = { ctx: ProviderCtx; via: Exclude<GoogleAccess, "none"> };
export type ContextResolver = () => Promise<DemandCtx | null>;

/** Service-account path: the key file + the Google Ads account id from env. */
export async function serviceAccountContext(): Promise<DemandCtx | null> {
  const customer = digits(env().GOOGLE_ADS_CUSTOMER_ID ?? "");
  if (customer.length < 6 || !(await saConfigured())) return null;
  const token = await saToken(ADS_SCOPE);
  const login = digits(env().GOOGLE_ADS_LOGIN_CUSTOMER_ID ?? "") || null;
  return { via: "service_account", ctx: { token, account: { externalId: customer, currency: "EUR", timezone: "Europe/Riga" }, throttle: new GoogleOps(), google: { loginCustomerId: login, developerToken: await saDeveloperToken() } } };
}
export const defaultResolver: ContextResolver = async () => {
  const p = await plannerContext().catch(() => null);
  if (p) return { ctx: p.ctx, via: "panel" };
  return serviceAccountContext();
};

/** Which access would be used (no network call). */
export async function googleAccess(): Promise<GoogleAccess> {
  const [a] = await db().select({ id: schema.adAccounts.id }).from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "google"), eq(schema.adAccounts.syncEnabled, true))).limit(1);
  if (a) return "panel";
  return digits(env().GOOGLE_ADS_CUSTOMER_ID ?? "").length >= 6 && (await saConfigured()) ? "service_account" : "none";
}

const verified = new Map<string, number>();
function stopOf(e: unknown): { stop: Exclude<Stop, null>; message: string } {
  if (e instanceof GoogleQuotaStop) return { stop: "QUOTA", message: STOP_TEXT.QUOTA };
  if (e instanceof GoogleSaError) return { stop: e.code === "TOKEN_REJECTED" ? "AUTH" : "UNAVAILABLE", message: SA_ERROR_TEXT[e.code] };
  if (e instanceof GoogleAdsError) {
    const c = e.code ?? "";
    if (/NOT_APPROVED|ACTION_NOT_PERMITTED|DEVELOPER_TOKEN/.test(c)) return { stop: "NOT_APPROVED", message: explain(c, e.status) };
    if (/PERMISSION|USER_PERMISSION_DENIED|CUSTOMER_NOT/.test(c) || e.status === 403) return { stop: "NO_ACCESS", message: explain(c, e.status) };
    if (e.status === 401) return { stop: "AUTH", message: explain(c, e.status) };
    if (e.status === 429 || /RESOURCE/.test(c)) return { stop: "QUOTA", message: STOP_TEXT.QUOTA };
    return { stop: "UNAVAILABLE", message: e.message.slice(0, 300) };
  }
  return { stop: "UNAVAILABLE", message: STOP_TEXT.UNAVAILABLE };
}

async function ensureVerified(c: DemandCtx, now: Date): Promise<{ ok: true } | { ok: false; reason: string }> {
  const key = `${c.via}:${c.ctx.account.externalId}`;
  if ((verified.get(key) ?? 0) > now.getTime()) return { ok: true };
  const v = await verifyConstants(c.ctx);
  if (v.ok) verified.set(key, now.getTime() + DAY);
  return v;
}
/** Tests only. */
export const resetVerified = () => verified.clear();

export type DemandDeps = { now?: Date; resolve?: ContextResolver; sleep?: (ms: number) => Promise<void>; bingMax?: number; useBing?: boolean };
export type RefreshResult = { volumes: Map<string, Volume>; stopped: Stop; message: string | null; access: GoogleAccess; bing: boolean; asked: number };

/** Fetch what is missing from the cache (never adult phrases) and return everything known. Never throws on a source failure. */
export async function refreshVolumes(items: Item[], d: DemandDeps = {}): Promise<RefreshResult> {
  const now = d.now ?? new Date();
  const safe = items.filter((i) => normalizeKeyword(i.keyword) && !isAdultKeyword(i.keyword));
  const cached = await readCached(safe, now);
  let stopped: Stop = null, message: string | null = null, access: GoogleAccess = "none", asked = 0;
  const missing = new Map<KwLang, string[]>();
  for (const i of safe) { const k = normalizeKeyword(i.keyword); if (!cached.knownGoogle.has(idOf(k, i.lang))) { const l = missing.get(i.lang) ?? []; if (!l.includes(k)) l.push(k); missing.set(i.lang, l); } }
  if (missing.size) {
    let c: DemandCtx | null = null;
    try { c = await (d.resolve ?? defaultResolver)(); } catch (e) { const s = stopOf(e); stopped = s.stop; message = s.message; }
    if (c) {
      access = c.via;
      try {
        const v = await ensureVerified(c, now);
        if (!v.ok) { stopped = "UNAVAILABLE"; message = v.reason; }
        else outer: for (const [lang, list] of missing) for (let at = 0; at < list.length; at += BATCH) {
          if (!(await allow("google", 1, now))) { stopped = "DAILY_CAP"; message = STOP_TEXT.DAILY_CAP; break outer; }
          const part = list.slice(at, at + BATCH);
          const res = await planner<{ results?: { text?: string; keywordMetrics?: Record<string, unknown> }[] }>(c.ctx, "generateKeywordHistoricalMetrics", {
            keywords: part, geoTargetConstants: [`geoTargetConstants/${PLANNER_GEO.id}`], language: `languageConstants/${PLANNER_LANG[lang].id}`, keywordPlanNetwork: "GOOGLE_SEARCH", includeAdultKeywords: false,
          });
          asked++;
          const by = new Map((res.results ?? []).map((r) => [normalizeKeyword(String(r.text ?? "")), mapMetrics(r)]));
          await saveGoogle(part.map((k) => ({ keyword: k, m: by.get(k) ?? null })), lang, now);
        }
      } catch (e) { const s = stopOf(e); stopped = s.stop; message = s.message; }
    } else if (!stopped) access = await googleAccess();
  } else access = await googleAccess();

  const bing = bingConfigured();
  if (d.useBing !== false && bing) {
    const todo = [...new Map(safe.filter((i) => !cached.knownBing.has(idOf(normalizeKeyword(i.keyword), i.lang))).map((i) => [normalizeKeyword(i.keyword), i.keyword])).keys()].slice(0, d.bingMax ?? 20);
    for (const k of todo) {
      if (!(await allow("bing", 1, now))) { stopped ??= "DAILY_CAP"; message ??= STOP_TEXT.DAILY_CAP; break; }
      try { await saveBing(k, await bingKeywordStats(k, { now, sleep: d.sleep }), now); }
      catch (e) { if (e instanceof BingError && e.code === "QUOTA") { stopped ??= "QUOTA"; } break; }
    }
  }
  const after = await readCached(safe, now);
  return { volumes: after.volumes, stopped, message, access, bing, asked };
}

export type IdeasResult = { ideas: Volume[]; stopped: Stop; message: string | null; access: GoogleAccess; bing: boolean };
/** «Подобрать запросы»: Keyword Planner ideas for up to 10 seeds (one call), adult phrases removed; the numbers land in the cache too. */
export async function keywordIdeas(seeds: string[], lang: KwLang, d: DemandDeps & { limit?: number } = {}): Promise<IdeasResult> {
  const now = d.now ?? new Date();
  const clean = [...new Set(seeds.map(normalizeKeyword).filter((s) => s && !isAdultKeyword(s)))].slice(0, 10);
  const found = new Set<string>();
  let stopped: Stop = null, message: string | null = null, access: GoogleAccess = "none";
  if (!clean.length) return { ideas: [], stopped, message: "Нужно хотя бы одно слово.", access: await googleAccess(), bing: bingConfigured() };
  let c: DemandCtx | null = null;
  try { c = await (d.resolve ?? defaultResolver)(); } catch (e) { const s = stopOf(e); stopped = s.stop; message = s.message; }
  if (c) {
    access = c.via;
    try {
      const v = await ensureVerified(c, now);
      if (!v.ok) { stopped = "UNAVAILABLE"; message = v.reason; }
      else if (!(await allow("google", 1, now))) { stopped = "DAILY_CAP"; message = STOP_TEXT.DAILY_CAP; }
      else {
        const res = await planner<{ results?: { text?: string; keywordIdeaMetrics?: Record<string, unknown> }[] }>(c.ctx, "generateKeywordIdeas", {
          geoTargetConstants: [`geoTargetConstants/${PLANNER_GEO.id}`], language: `languageConstants/${PLANNER_LANG[lang].id}`, keywordPlanNetwork: "GOOGLE_SEARCH", includeAdultKeywords: false, pageSize: 100, keywordSeed: { keywords: clean },
        });
        const ideas = (res.results ?? []).map((r) => ({ keyword: String(r.text ?? ""), m: mapMetrics(r) })).filter((x) => normalizeKeyword(x.keyword) && !isAdultKeyword(x.keyword));
        await saveGoogle(ideas, lang, now);
        for (const i of ideas) found.add(normalizeKeyword(i.keyword));
      }
    } catch (e) { const s = stopOf(e); stopped = s.stop; message = s.message; }
  } else if (!stopped) access = await googleAccess();
  const bing = bingConfigured();
  if (bing && d.useBing !== false && (await allow("bing", 1, now))) {
    try { for (const r of (await bingRelated(clean[0], { now, sleep: d.sleep })).filter((x) => !isAdultKeyword(x.keyword)).slice(0, 30)) { await saveBing(r.keyword, r.impressions, now); found.add(normalizeKeyword(r.keyword)); } }
    catch { /* Bing is optional */ }
  }
  const all = await readCached([...found].map((keyword) => ({ keyword, lang })), now);
  const ideas = [...all.volumes.values()].filter((v) => v.google || v.bing).sort(byDemand).slice(0, d.limit ?? 60);
  return { ideas, stopped, message, access, bing };
}

export const byDemand = (a: Volume, b: Volume) => (b.google?.avgMonthly ?? -1) - (a.google?.avgMonthly ?? -1) || (b.bing?.impressions ?? -1) - (a.bing?.impressions ?? -1) || a.keyword.localeCompare(b.keyword);

/** «0–10» niche numbers: Google returns ranges for small volumes; shown as a range, never as an exact number. */
export function demandLabel(v: Volume["google"]): string {
  if (!v || v.avgMonthly == null) return "нет данных";
  if (v.avgMonthly <= 10) return "0–10";
  return String(v.avgMonthly);
}
