/**
 * Meta Marketing API adapter (M1-2, MARKETING-PLAN B.4 / B.5, 02-meta-ads §2). `metaProvider` is READ ONLY. The only write calls live in
 * `metaMutator` (M3-2, B.6: `status` PAUSED/ACTIVE and the daily budget of a campaign / ad set), called solely by the actions executor.
 * All traffic goes through `metaCallFull` (src/lib/integrations/http.ts): the token travels in the request as Meta requires, every
 * error is scrubbed (`redact`) and the response headers feed the BUC throttle. Version from `META_GRAPH_VERSION` (graphBase).
 * Fields marked [П] are not confirmed on a live cabinet yet (video hook / hold names, ranking fields, the activities endpoint).
 */
import { createHash } from "node:crypto";
import { graphBase, metaCallFull } from "@/lib/integrations/http";
import { env } from "@/lib/env";
import { metaBudgetInfo } from "../budget";
import { isAuthError, isTooMuchData } from "../buc";
import type { BreakdownDimension } from "@/lib/db/schema";
import type { AdProvider, CabinetRef, ProviderAccount, ProviderActivity, ProviderBreakdown, ProviderCtx, ProviderHourly, ProviderObject, ProviderStat, Throttle, TokenInfo } from "./types";
import { MutationOutcomeUnknown, MutationRejected, type AdMutator, type MutationOp, type MutationTarget, type ObjectSnapshot } from "./types";
import type { BucThrottle } from "../buc";
import { isRateLimitError, ThrottleStop } from "../buc";
import { MetaApiError, MetaNetworkError } from "@/lib/integrations/http";

const base = () => graphBase("facebook");
const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

/** Currencies in which Meta reports amounts in whole units (budgets) instead of 1/100. */
const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "PYG", "UGX", "XAF", "XOF", "RWF", "KMF", "GNF", "BIF", "DJF", "VUV"]);
export const isZeroDecimal = (currency: string) => ZERO_DECIMAL.has(currency.toUpperCase());
/** Amount string of Insights («12.34», in currency units) → 1/100 of the unit. */
export const toCents = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const int = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : 0; };

type Actions = { action_type: string; value: string }[] | undefined;
const LEAD_TYPES = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "onsite_web_lead"];
const MSG_TYPES = ["onsite_conversion.messaging_conversation_started_7d"];
const PURCHASE_TYPES = ["purchase", "offsite_conversion.fb_pixel_purchase", "omni_purchase"];
/** The same lead is reported under several action types: the max, never the sum. */
export const maxOf = (a: Actions, types: string[]) => Math.max(0, ...(a ?? []).filter((x) => types.includes(x.action_type)).map((x) => Number(x.value) || 0));
const first = (a: Actions) => (a && a.length ? int(a[0].value) : null);

type InsightRow = {
  ad_id?: string; ad_name?: string; adset_id?: string; adset_name?: string; campaign_id: string; campaign_name?: string; account_currency?: string;
  date_start: string; spend?: string; impressions?: string; reach?: string; frequency?: string; clicks?: string; inline_link_clicks?: string;
  actions?: Actions; action_values?: Actions; video_play_actions?: Actions; video_thruplay_watched_actions?: Actions;
  video_p25_watched_actions?: Actions; video_p50_watched_actions?: Actions; video_p75_watched_actions?: Actions; video_p100_watched_actions?: Actions;
  quality_ranking?: string; engagement_rate_ranking?: string; conversion_rate_ranking?: string;
  age?: string; gender?: string; publisher_platform?: string; platform_position?: string; device_platform?: string; region?: string;
};
type Page<T> = { data?: T[]; paging?: { cursors?: { after?: string }; next?: string } };

const clean = (r?: string) => (r && r !== "UNKNOWN" ? r.toLowerCase() : null);

export function mapInsight(r: InsightRow, level: "ad" | "campaign", cur: string): ProviderStat {
  const actions: Record<string, number> = {};
  for (const a of r.actions ?? []) actions[a.action_type] = Number(a.value) || 0;
  const video3s = actions.video_view ?? first(r.video_play_actions); // [П] «3-second video views» = action `video_view`
  const value = Math.max(0, ...(r.action_values ?? []).filter((x) => PURCHASE_TYPES.includes(x.action_type)).map((x) => Number(x.value) || 0));
  return {
    level, objectExternalId: level === "ad" ? String(r.ad_id) : r.campaign_id, campaignExternalId: r.campaign_id, adsetExternalId: r.adset_id ?? null,
    names: { campaign: r.campaign_name, adset: r.adset_name, ad: r.ad_name },
    date: r.date_start, currency: (r.account_currency ?? cur).toUpperCase(),
    spendCents: toCents(r.spend), impressions: int(r.impressions), reach: r.reach != null ? int(r.reach) : null, frequency: r.frequency != null ? Number(r.frequency) : null,
    clicks: int(r.clicks), linkClicks: int(r.inline_link_clicks),
    leads: maxOf(r.actions, LEAD_TYPES), messages: maxOf(r.actions, MSG_TYPES), purchases: maxOf(r.actions, PURCHASE_TYPES), purchaseValueCents: Math.round(value * 100),
    video3s, videoThruplay: first(r.video_thruplay_watched_actions), videoP25: first(r.video_p25_watched_actions), videoP50: first(r.video_p50_watched_actions),
    videoP75: first(r.video_p75_watched_actions), videoP100: first(r.video_p100_watched_actions),
    qualityRanking: clean(r.quality_ranking), engagementRanking: clean(r.engagement_rate_ranking), conversionRanking: clean(r.conversion_rate_ranking),
    actions,
  };
}

async function get<T>(thr: Throttle, token: string, path: string, params: Record<string, string | number | undefined>): Promise<T> {
  return thr.run(() => metaCallFull<T>(base(), "GET", path, params, token));
}

/** All pages of a list by the `after` cursor (the `next` URL carries the token: never followed). */
async function all<T>(thr: Throttle, token: string, path: string, params: Record<string, string | number | undefined>, max = 50): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  for (let i = 0; i < max; i++) {
    const p = await get<Page<T>>(thr, token, path, { ...params, ...(after ? { after } : {}) });
    out.push(...(p.data ?? []));
    after = p.paging?.next ? p.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out;
}

const STATUS: Record<number, ProviderAccount["status"]> = { 1: "active", 2: "disabled", 3: "unsettled", 7: "pending", 8: "pending", 9: "unsettled", 100: "closed", 101: "closed", 201: "active", 202: "closed" };

const AD_FIELDS = "ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,account_currency,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values,video_play_actions,video_thruplay_watched_actions,video_p25_watched_actions,video_p50_watched_actions,video_p75_watched_actions,video_p100_watched_actions";
const RANK_FIELDS = "quality_ranking,engagement_rate_ranking,conversion_rate_ranking"; // [П]
const CAMPAIGN_FIELDS = "campaign_id,campaign_name,account_currency,spend,impressions,reach,frequency";
const OBJECT_STATUSES = JSON.stringify(["ACTIVE", "PAUSED", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]);

const half = (from: string, to: string): [[string, string], [string, string]] | null => {
  const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`);
  if (b <= a) return null;
  const mid = Math.floor((a + b) / 2 / 86_400_000) * 86_400_000;
  const d = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return [[from, d(mid)], [d(mid + 86_400_000), to]];
};

/** The one fingerprint per level (structure sync and the re-read before an action must agree, or every action is «Устарело»). */
export const campaignFingerprint = (c: { status?: string; bid_strategy?: string }, dailyCents: number | null, lifetimeCents: number | null) => sha([c.status, dailyCents, lifetimeCents, c.bid_strategy]);
export const adsetFingerprint = (s: { status?: string; bid_strategy?: string; bid_amount?: number; optimization_goal?: string; targeting?: unknown }, dailyCents: number | null, lifetimeCents: number | null) =>
  sha([s.status, dailyCents, lifetimeCents, s.bid_strategy, s.bid_amount, s.optimization_goal, sha(s.targeting ?? null)]);
export const adFingerprint = (d: { status?: string; creative?: { id?: string } }) => sha([d.status, d.creative?.id]);

export const metaProvider: AdProvider = {
  platform: "meta",

  async inspectToken(token, thr): Promise<TokenInfo> {
    try {
      // Meta only lets the app itself (or its owner/developer) inspect a token: use the app token when the app is configured,
      // otherwise fall back to the token under inspection (works for developers of the app).
      const e = env();
      const inspector = e.META_APP_ID && e.META_APP_SECRET ? `${e.META_APP_ID}|${e.META_APP_SECRET}` : token;
      const r = await get<{ data?: { is_valid?: boolean; scopes?: string[]; expires_at?: number; data_access_expires_at?: number; app_id?: string; type?: string; user_id?: string } }>(thr, inspector, "debug_token", { input_token: token });
      const d = r.data ?? {};
      return {
        valid: d.is_valid === true, scopes: d.scopes ?? [], appId: d.app_id, type: d.type, issuedFor: d.user_id,
        // expires_at = 0 → the token does not expire (system user token «никогда»)
        expiresAt: d.expires_at ? new Date(d.expires_at * 1000) : null,
        dataAccessExpiresAt: d.data_access_expires_at ? new Date(d.data_access_expires_at * 1000) : null,
      };
    } catch (e) {
      if (isAuthError(e)) return { valid: false, scopes: [], expiresAt: null, error: "Токен недействителен или отозван." };
      throw e;
    }
  },

  async listAccounts(token, thr): Promise<ProviderAccount[]> {
    const rows = await all<{ id: string; account_id?: string; name?: string; currency?: string; timezone_name?: string; account_status?: number; business?: { id?: string; name?: string } }>(
      thr, token, "me/adaccounts", { fields: "id,account_id,name,currency,timezone_name,account_status,business{id,name}", limit: 100 });
    return rows.map((r) => ({
      externalId: r.id.startsWith("act_") ? r.id : `act_${r.account_id ?? r.id}`, name: r.name ?? r.id, currency: (r.currency ?? "EUR").toUpperCase(), timezone: r.timezone_name || "Europe/Riga",
      status: STATUS[r.account_status ?? 1] ?? "active", accessLevel: null,
      meta: { businessId: r.business?.id ?? null, businessName: r.business?.name ?? null },
    }));
  },

  async fetchStructure(ctx: ProviderCtx): Promise<ProviderObject[]> {
    const { token, account: a, throttle: thr } = ctx;
    const zd = isZeroDecimal(a.currency);
    const f = { limit: 200, effective_status: OBJECT_STATUSES };
    const [camps, sets, ads] = await Promise.all([
      all<{ id: string; name?: string; status?: string; effective_status?: string; objective?: string; daily_budget?: string; lifetime_budget?: string; bid_strategy?: string; start_time?: string; stop_time?: string; special_ad_categories?: string[] }>(
        thr, token, `${a.externalId}/campaigns`, { ...f, fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,bid_strategy,start_time,stop_time,special_ad_categories" }),
      all<{ id: string; name?: string; campaign_id: string; status?: string; effective_status?: string; daily_budget?: string; lifetime_budget?: string; bid_strategy?: string; bid_amount?: number; optimization_goal?: string; learning_stage_info?: { status?: string }; targeting?: unknown; end_time?: string }>(
        thr, token, `${a.externalId}/adsets`, { ...f, fields: "id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,bid_strategy,bid_amount,optimization_goal,learning_stage_info,targeting,end_time" }),
      all<{ id: string; name?: string; adset_id: string; campaign_id: string; status?: string; effective_status?: string; creative?: { id?: string; name?: string; thumbnail_url?: string; object_type?: string; title?: string; body?: string; video_id?: string; image_url?: string }; ad_review_feedback?: unknown }>(
        thr, token, `${a.externalId}/ads`, { ...f, fields: "id,name,adset_id,campaign_id,status,effective_status,creative{id,name,thumbnail_url,object_type,title,body,video_id,image_url},ad_review_feedback" }),
    ]);
    const out: ProviderObject[] = [];
    for (const c of camps) {
      const b = metaBudgetInfo("campaign", c, zd);
      out.push({
        level: "campaign", externalId: c.id, parentExternalId: null, campaignExternalId: c.id, name: c.name ?? "", status: c.status ?? null, effectiveStatus: c.effective_status ?? null,
        objective: c.objective ?? null, bidStrategy: c.bid_strategy ?? null, budgetDailyCents: b.dailyCents, budgetLifetimeCents: b.lifetimeCents,
        // a campaign without its own budget (ABO): the budgets live on its ad sets
        budgetResource: b.resource === "none" ? "adset" : "campaign", learningState: null, creative: null,
        fingerprint: campaignFingerprint(c, b.dailyCents, b.lifetimeCents),
        flags: { startTime: c.start_time ?? null, stopTime: c.stop_time ?? null, specialAdCategories: c.special_ad_categories ?? [] },
      });
    }
    for (const s of sets) {
      const b = metaBudgetInfo("adset", s, zd);
      const ls = s.learning_stage_info?.status;
      out.push({
        level: "adset", externalId: s.id, parentExternalId: s.campaign_id, campaignExternalId: s.campaign_id, name: s.name ?? "", status: s.status ?? null, effectiveStatus: s.effective_status ?? null,
        objective: s.optimization_goal ?? null, bidStrategy: s.bid_strategy ?? null, budgetDailyCents: b.dailyCents, budgetLifetimeCents: b.lifetimeCents, budgetResource: b.resource,
        learningState: ls === "LEARNING" ? "learning" : ls === "SUCCESS" ? "success" : ls === "FAIL" ? "limited" : ls ? ls.toLowerCase() : null, creative: null,
        fingerprint: adsetFingerprint(s, b.dailyCents, b.lifetimeCents),
        flags: { endTime: s.end_time ?? null },
      });
    }
    for (const d of ads) {
      const c = d.creative;
      const format = c?.video_id || c?.object_type === "VIDEO" ? "video" : c?.image_url || c?.object_type === "PHOTO" ? "image" : c ? "other" : undefined;
      out.push({
        level: "ad", externalId: d.id, parentExternalId: d.adset_id, campaignExternalId: d.campaign_id, name: d.name ?? "", status: d.status ?? null, effectiveStatus: d.effective_status ?? null,
        objective: null, bidStrategy: null, budgetDailyCents: null, budgetLifetimeCents: null, budgetResource: "none", learningState: null,
        // the text of a creative is UNTRUSTED: kept short, shown as text only
        creative: c ? { id: c.id, name: c.name, thumbnailUrl: c.thumbnail_url, format, title: c.title?.slice(0, 200), body: c.body?.slice(0, 500), videoId: c.video_id } : null,
        fingerprint: adFingerprint(d),
        flags: d.ad_review_feedback ? { reviewFeedback: d.ad_review_feedback } : {},
      });
    }
    return out;
  },

  async fetchInsights(ctx: ProviderCtx, q): Promise<ProviderStat[]> {
    const { token, account: a, throttle: thr } = ctx;
    const level: "ad" | "campaign" = q.level === "ad" ? "ad" : "campaign";
    let ranking = level === "ad";
    const run = async (from: string, to: string): Promise<ProviderStat[]> => {
      const params = (withRank: boolean) => ({
        level, time_increment: 1, time_range: JSON.stringify({ since: from, until: to }), limit: 500,
        fields: (level === "ad" ? AD_FIELDS : CAMPAIGN_FIELDS) + (withRank ? `,${RANK_FIELDS}` : ""),
      });
      try {
        const rows = await all<InsightRow>(thr, token, `${a.externalId}/insights`, params(ranking));
        return rows.map((r) => mapInsight(r, level, a.currency));
      } catch (e) {
        if (isTooMuchData(e)) { const h = half(from, to); if (h) return [...(await run(...h[0])), ...(await run(...h[1]))]; }
        // a ranking field the cabinet does not know [П]: ask again without the three of them and remember it for this run
        if (ranking && (e as { code?: number }).code === 100 && /ranking/i.test((e as Error).message)) { ranking = false; return run(from, to); }
        throw e;
      }
    };
    return run(q.from, q.to);
  },

  async fetchBreakdowns(ctx: ProviderCtx, q): Promise<ProviderBreakdown[]> {
    if (q.dimension === "dow" || q.dimension === "hour" || q.dimension === "geo") return []; // day of week comes from the daily rows; hour / geo are Google dimensions
    const spec: Record<Exclude<BreakdownDimension, "dow" | "hour" | "geo">, { breakdowns: string; value: (r: InsightRow) => string }> = {
      age_gender: { breakdowns: "age,gender", value: (r) => `${r.age ?? "?"}|${r.gender ?? "?"}` },
      placement: { breakdowns: "publisher_platform,platform_position", value: (r) => `${r.publisher_platform ?? "?"}|${r.platform_position ?? "?"}` },
      device: { breakdowns: "device_platform", value: (r) => r.device_platform ?? "?" },
      region: { breakdowns: "region", value: (r) => r.region ?? "?" },
    };
    const s = spec[q.dimension];
    const { token, account: a, throttle: thr } = ctx;
    const run = async (from: string, to: string): Promise<InsightRow[]> => {
      try {
        return await all<InsightRow>(thr, token, `${a.externalId}/insights`, {
          level: "campaign", time_increment: 1, time_range: JSON.stringify({ since: from, until: to }), limit: 500, breakdowns: s.breakdowns,
          fields: "campaign_id,account_currency,spend,impressions,reach,clicks,actions",
        });
      } catch (e) {
        if (isTooMuchData(e)) { const h = half(from, to); if (h) return [...(await run(...h[0])), ...(await run(...h[1]))]; }
        throw e;
      }
    };
    return (await run(q.from, q.to)).map((r) => ({
      objectExternalId: r.campaign_id, campaignExternalId: r.campaign_id, date: r.date_start, dimension: q.dimension, value: s.value(r), currency: (r.account_currency ?? a.currency).toUpperCase(),
      spendCents: toCents(r.spend), impressions: int(r.impressions), reach: r.reach != null ? int(r.reach) : null, clicks: int(r.clicks), leads: maxOf(r.actions, LEAD_TYPES) + maxOf(r.actions, MSG_TYPES),
    }));
  },

  /** M4-1: campaign × hour in the time zone of the cabinet (`hourly_stats_aggregated_by_advertiser_time_zone` = «13:00:00 - 13:59:59») [П]. */
  async fetchHourly(ctx: ProviderCtx, q): Promise<ProviderHourly[]> {
    const { token, account: a, throttle: thr } = ctx;
    const rows = await all<InsightRow & { hourly_stats_aggregated_by_advertiser_time_zone?: string }>(thr, token, `${a.externalId}/insights`, {
      level: "campaign", time_increment: 1, time_range: JSON.stringify({ since: q.from, until: q.to }), limit: 500,
      breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone", fields: "campaign_id,account_currency,spend,impressions,clicks",
    });
    return rows.flatMap((r) => {
      const h = Number(String(r.hourly_stats_aggregated_by_advertiser_time_zone ?? "").slice(0, 2));
      if (!Number.isInteger(h) || h < 0 || h > 23 || !r.campaign_id) return [];
      return [{ campaignExternalId: r.campaign_id, date: r.date_start, hour: h, currency: (r.account_currency ?? a.currency).toUpperCase(), spendCents: toCents(r.spend), impressions: int(r.impressions), clicks: int(r.clicks), conversions: null, invalidClicks: null }];
    });
  },

  async fetchActivities(ctx: ProviderCtx, q): Promise<ProviderActivity[]> {
    const { token, account: a, throttle: thr } = ctx;
    // [П] endpoint `act_<id>/activities` — shape checked on a live cabinet before M3
    const rows = await all<{ event_time: string; event_type: string; object_id?: string; object_name?: string; object_type?: string; extra_data?: string; translated_event_type?: string; actor_name?: string }>(
      thr, token, `${a.externalId}/activities`, { since: Math.floor(q.since.getTime() / 1000), limit: 100, fields: "event_time,event_type,object_id,object_name,object_type,extra_data,translated_event_type,actor_name" }, 20);
    return rows.map((r) => ({
      externalId: `${r.event_time}:${r.event_type}:${r.object_id ?? ""}`, category: activityCategory(r.event_type), eventType: r.event_type, objectType: r.object_type ?? null,
      objectId: r.object_id ?? null, objectName: r.object_name ?? null, occurredAt: new Date(r.event_time),
      data: { actor: r.actor_name ?? null, label: r.translated_event_type ?? null, extra: r.extra_data ?? null, source: "meta" },
    }));
  },
};

export function activityCategory(t: string): string {
  const s = t.toLowerCase();
  if (s.includes("budget") || s.includes("spend_limit")) return "budget";
  if (s.includes("creative")) return "creative";
  if (s.includes("target") || s.includes("audience")) return "audience";
  if (s.includes("placement")) return "placement";
  if (s.includes("bid")) return "bid";
  if (s.includes("schedule") || s.includes("start_time") || s.includes("end_time")) return "schedule";
  if (s.includes("status") || s.includes("pause") || s.includes("delete") || s.includes("create_ad") || s.includes("create_campaign")) return "status";
  return "other";
}

export const cabinetOf = (a: { externalId: string; currency: string; timezone: string }): CabinetRef => ({ externalId: a.externalId, currency: a.currency, timezone: a.timezone });

// ------------------------------------------------------------------ M3-2: writes (status, daily budget). Never retried here.

const READ_FIELDS: Record<"campaign" | "adset" | "ad", string> = {
  campaign: "id,status,daily_budget,lifetime_budget,bid_strategy",
  adset: "id,status,daily_budget,lifetime_budget,bid_strategy,bid_amount,optimization_goal,targeting",
  ad: "id,status,creative{id}",
};

/** Amount in 1/100 → the minor units Meta expects for budgets (whole units for zero-decimal currencies). */
export const toMetaBudget = (cents: number, currency: string) => String(isZeroDecimal(currency) ? Math.round(cents / 100) : Math.round(cents));

/** Map a write error: an answer from Meta = refused (nothing changed); no answer / 5xx / transient = unknown. */
export function classifyWriteError(e: unknown): Error {
  if (e instanceof MetaNetworkError) return new MutationOutcomeUnknown("Meta не ответила вовремя: изменение могло примениться. Проверьте объект в кабинете.");
  if (e instanceof MetaApiError) {
    if (isRateLimitError(e)) return new MutationRejected("Meta: лимит запросов, изменение не применено. Подготовьте заново позже.", e.code, true);
    if (e.transient || e.status >= 500) return new MutationOutcomeUnknown("Meta ответила временной ошибкой: изменение могло примениться. Проверьте объект в кабинете.");
    return new MutationRejected(`Meta отклонила изменение: ${e.message.slice(0, 200)}`, e.code);
  }
  return new MutationOutcomeUnknown("Неожиданный сбой при отправке: результат неизвестен.");
}

export const metaMutator: AdMutator = {
  platform: "meta",

  async readObject(ctx: ProviderCtx, target: MutationTarget): Promise<ObjectSnapshot | null> {
    const level = target.level === "campaign" || target.level === "adset" || target.level === "ad" ? target.level : null;
    if (!level) throw new MutationRejected(`Meta: уровень «${target.level}» не поддерживается.`);
    const zd = isZeroDecimal(ctx.account.currency);
    let r: Record<string, unknown> & { id?: string; status?: string };
    try {
      r = await get<typeof r>(ctx.throttle, ctx.token, target.externalId, { fields: READ_FIELDS[level] });
    } catch (e) {
      if (e instanceof MetaApiError && e.code === 100 && (e.subcode === 33 || /does not exist|Unsupported get request/i.test(e.message))) return null;
      throw e;
    }
    if (!r || !r.id) return null;
    if (level === "ad") {
      return { level, externalId: target.externalId, status: r.status ?? null, budgetDailyCents: null, budgetLifetimeCents: null, budgetResource: "none", fingerprint: adFingerprint(r as never) };
    }
    const b = metaBudgetInfo(level, r as never, zd);
    const fp = level === "campaign" ? campaignFingerprint(r as never, b.dailyCents, b.lifetimeCents) : adsetFingerprint(r as never, b.dailyCents, b.lifetimeCents);
    return {
      level, externalId: target.externalId, status: r.status ?? null, budgetDailyCents: b.dailyCents, budgetLifetimeCents: b.lifetimeCents,
      budgetResource: level === "campaign" ? (b.resource === "none" ? "adset" : "campaign") : b.resource, fingerprint: fp,
    };
  },

  async mutate(ctx: ProviderCtx, target: MutationTarget, op: MutationOp, opts): Promise<{ requestId: string | null; validateOnly: boolean }> {
    if (!["campaign", "adset", "ad"].includes(target.level)) throw new MutationRejected(`Meta: уровень «${target.level}» не поддерживается.`);
    const params: Record<string, string | undefined> = {};
    if (op.op === "status") {
      if (op.status !== "PAUSED" && op.status !== "ACTIVE") throw new MutationRejected("Meta: статус только PAUSED или ACTIVE.");
      params.status = op.status;
    } else if (op.op === "budget") {
      if (target.level === "ad") throw new MutationRejected("У объявления нет своего бюджета.");
      if (!Number.isInteger(op.dailyCents) || op.dailyCents <= 0) throw new MutationRejected("Бюджет должен быть больше нуля.");
      params.daily_budget = toMetaBudget(op.dailyCents, opts.currency ?? ctx.account.currency);
    } else {
      throw new MutationRejected("Meta: такого изменения через API мы не делаем.");
    }
    if (opts.validateOnly) params.execution_options = JSON.stringify(["validate_only"]);
    let res: { data: { success?: boolean }; headers: Headers };
    // ONE call, no backoff loop (BucThrottle.run would repeat a write after a 429 / 5xx).
    try {
      res = await metaCallFull<{ success?: boolean }>(base(), "POST", target.externalId, params, ctx.token);
    } catch (e) {
      throw classifyWriteError(e);
    }
    // load accounting only; a «stop» signal after a successful write must not turn it into a failure
    try { await (ctx.throttle as Partial<Pick<BucThrottle, "afterCall">>).afterCall?.(res.headers); } catch (e) { if (!(e instanceof ThrottleStop)) throw e; }
    if (res.data && res.data.success === false) throw new MutationRejected("Meta не подтвердила изменение (success=false).");
    return { requestId: res.headers.get("x-fb-trace-id") ?? res.headers.get("x-fb-request-id") ?? null, validateOnly: !!opts.validateOnly };
  },
};
