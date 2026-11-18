/**
 * Google Ads sync jobs (M2-2, MARKETING-PLAN C.4). READ ONLY. One entry point per job; the worker (`src/worker/index.ts`) schedules them:
 *   structure       every 6 h: campaigns (+ budget), ad groups, ads, keywords with Quality Score and ad-group negatives, asset groups of PMax
 *   today           hourly 07-23 (cabinet time): yesterday + today by campaign, ad group, ad, keyword (provisional: Google recounts)
 *   backfill        nightly: 28 days (30 on the first run) of every level + device / hour / geo + campaign and shared-list negatives
 *   search_terms    nightly: 30 days of `search_term_view` and (for PMax) `campaign_search_term_view`; terms older than 90 days are deleted
 *   change_event    every 3 h: the cabinet change log (30 days, 3 minutes late) into `ads_activity`
 *   recommendations daily: Google's recommendations with our verdict, Auto-Apply status (A7), a health check of the credential
 * The budget of operations (C.4): every `searchStream` = 1 operation, counted in `ads_api_usage` per Pacific day (Google's quota day).
 * From 70 % of the daily limit the sync slows down, from 90 % it stops (in M2 there are no protection jobs or actions to keep alive),
 * at 100 % nothing runs. Only cabinets the owner bound (`sync_enabled`). The key is decrypted for one run and never logged.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, SyncKind, SyncState } from "@/lib/db/schema";
import { readSecret, CredentialUnreadable } from "@/lib/integrations/credentials";
import { accessToken, parseGoogleSecret, GoogleSecretInvalid } from "@/lib/integrations/google/auth";
import { GoogleAdsError, GoogleQuotaStop, isAuthFailure, isProductionAccessError } from "@/lib/integrations/google/errors";
import { loadBindingContext, closedPeriods } from "../binding";
import { opsLimitFor, GoogleOps } from "../providers/google-api";
import { googleProvider, googleCabinet, type GoogleAdsProvider } from "../providers/google";
import type { ProviderCtx, ProviderStat } from "../providers/types";
import { autoApplyWarning } from "../google-recommendations";
import { dayAdd, localDay, localHour, recordUsage, upsertObjects } from "./shared";
import { openMonths, type AccountResult } from "./run";
import { campaignBusinessIds, ensureGoogleObjects, pruneGoogleStats, pruneSearchTerms, replaceNegatives, upsertGoogleBreakdowns, upsertGoogleStats, upsertKeywordQuality, upsertRecommendations, upsertSearchTerms } from "./google-store";


export type GoogleJob = Extract<SyncKind, "structure" | "today" | "backfill" | "search_terms" | "change_event" | "recommendations" | "hourly">;
export const GOOGLE_SYNC_JOBS: readonly GoogleJob[] = ["structure", "today", "backfill", "search_terms", "change_event", "recommendations", "hourly"];
export const GOOGLE_BACKFILL_DAYS = 28, GOOGLE_FIRST_BACKFILL_DAYS = 30, SEARCH_TERM_DAYS = 30;
export const TODAY_FROM_HOUR = 7, TODAY_TO_HOUR = 23;
/** Operations one run of a job costs per account (= number of `searchStream` / list calls); the budget check uses them. */
export const JOB_OPS: Record<GoogleJob, number> = { structure: 5, today: 4, backfill: 12, search_terms: 2, change_event: 1, recommendations: 3, hourly: 1 };
export const SLOW_PCT = 70, STOP_PCT = 90;

export type GoogleSyncOpts = { provider?: GoogleAdsProvider; sleep?: (ms: number) => Promise<void>; now?: Date; force?: boolean; days?: number; noAi?: boolean };

/** Pacific day: the Google Ads API quota resets at midnight Pacific. */
export const quotaDay = (now: Date) => localDay("America/Los_Angeles", now);

export type OpsState = { used: number; limit: number; pct: number; level: "ok" | "slow" | "essential" | "stop"; day: string; tier: string };
export function opsLevel(used: number, limit: number): OpsState["level"] {
  const pct = limit > 0 ? (used / limit) * 100 : 100;
  return pct >= 100 ? "stop" : pct >= STOP_PCT ? "essential" : pct >= SLOW_PCT ? "slow" : "ok";
}

/** Operations spent today (all Google accounts of the project) against the limit of the declared tier. */
export async function googleOpsState(now = new Date()): Promise<OpsState> {
  const day = quotaDay(now);
  const [u] = await db().select({ n: sql<number>`coalesce(sum(${schema.adsApiUsage.ops}), 0)::int` }).from(schema.adsApiUsage).where(and(eq(schema.adsApiUsage.platform, "google"), eq(schema.adsApiUsage.date, day)));
  const [c] = await db().select({ meta: schema.integrationCredentials.meta }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "google_ads"), eq(schema.integrationCredentials.status, "active"))).limit(1);
  const tier = String((c?.meta as { tier?: string } | undefined)?.tier ?? "explorer");
  const limit = opsLimitFor(tier), used = u?.n ?? 0;
  return { used, limit, pct: Math.round((used / limit) * 1000) / 10, level: opsLevel(used, limit), day, tier };
}

/** Pure: may this job run now? (the owner's «Обновить сейчас» is `force`: it skips the slowdown but never the hard limit). */
export function gateDecision(o: { job: GoogleJob; used: number; limit: number; localHour: number; force?: boolean }): { run: boolean; reason?: string } {
  if (o.used + JOB_OPS[o.job] > o.limit) return { run: false, reason: "ops_limit" };
  if (o.force) return { run: true };
  const lvl = opsLevel(o.used, o.limit);
  if (lvl === "essential" || lvl === "stop") return { run: false, reason: "ops_90" };
  if (lvl === "slow") {
    if (o.job === "today" && o.localHour % 2 !== 0) return { run: false, reason: "ops_70" };
    if (o.job === "change_event" && o.localHour % 6 !== 0) return { run: false, reason: "ops_70" };
  }
  return { run: true };
}

async function patchState(a: AdAccount, job: SyncKind, v: SyncState[SyncKind], extra: Partial<typeof schema.adAccounts.$inferInsert> = {}) {
  await db().update(schema.adAccounts).set({ syncState: sql`coalesce(${schema.adAccounts.syncState}, '{}'::jsonb) || ${JSON.stringify({ [job]: v })}::jsonb`, ...extra }).where(eq(schema.adAccounts.id, a.id));
}

export async function runGoogleSync(job: GoogleJob, accountExternalId?: string, opts: GoogleSyncOpts = {}): Promise<AccountResult[]> {
  const where = [eq(schema.adAccounts.platform, "google"), eq(schema.adAccounts.syncEnabled, true)];
  if (accountExternalId) where.push(eq(schema.adAccounts.externalId, accountExternalId));
  const accounts = await db().select().from(schema.adAccounts).where(and(...where)).orderBy(schema.adAccounts.name);
  const out: AccountResult[] = [];
  for (const a of accounts) out.push(await runAccount(job, a, opts));
  return out;
}

async function runAccount(job: GoogleJob, a: AdAccount, opts: GoogleSyncOpts): Promise<AccountResult> {
  const now = opts.now ?? new Date();
  const res = (r: Partial<AccountResult>): AccountResult => ({ account: a.externalId, job: job as AccountResult["job"], ok: true, ...r });
  // a cabinet fed by the Google Ads Script (`google-script/ingest.ts`) has no credential and nothing to pull: not an error
  if ((a.meta as { mode?: string } | null)?.mode === "script" && !a.credentialId) return res({ skipped: "script_mode" });
  if (!a.credentialId) return res({ ok: false, skipped: "no_credential" });
  const [cred] = await db().select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.id, a.credentialId));
  if (!cred || cred.status !== "active") return res({ ok: false, skipped: "credential_not_active" });
  const hour = localHour(a.timezone, now);
  if (job === "today" && !opts.force && (hour < TODAY_FROM_HOUR || hour > TODAY_TO_HOUR)) return res({ skipped: "night" });
  const st = await googleOpsState(now);
  const gate = gateDecision({ job, used: st.used, limit: st.limit, localHour: hour, force: opts.force });
  if (!gate.run) return res({ skipped: gate.reason });

  let secret: ReturnType<typeof parseGoogleSecret>, token: string;
  try {
    secret = parseGoogleSecret(await readSecret(a.credentialId));
    token = await accessToken(secret, { now: now.getTime() });
  } catch (e) {
    const msg = e instanceof CredentialUnreadable || e instanceof GoogleSecretInvalid ? e.message : e instanceof Error ? e.message.slice(0, 300) : "Подключение нельзя прочитать.";
    await patchState(a, job, { at: now.toISOString(), ok: false, error: msg }, { lastError: msg });
    if (isAuthFailure(e)) await markGoogleBroken(a.credentialId, msg);
    return res({ ok: false, error: msg });
  }
  const ops = new GoogleOps({ limit: st.limit, usedToday: st.used, sleep: opts.sleep });
  const ctx: ProviderCtx = { token, account: googleCabinet(a), throttle: ops, google: { loginCustomerId: a.loginCustomerId, developerToken: secret.developerToken } };
  try {
    const r = await runKind(job, a, ctx, opts.provider ?? googleProvider, now, opts);
    await patchState(a, job, { at: now.toISOString(), ok: true, rows: r.rows }, { syncedAt: now, lastError: null });
    return res(r);
  } catch (e) {
    if (e instanceof GoogleQuotaStop) {
      await patchState(a, job, { at: now.toISOString(), ok: false, error: e.message });
      return res({ ok: false, error: e.message, skipped: "ops_limit" });
    }
    if (isAuthFailure(e)) {
      const msg = e instanceof Error ? e.message : "Доступ Google недействителен.";
      await markGoogleBroken(a.credentialId, msg);
      await patchState(a, job, { at: now.toISOString(), ok: false, error: msg }, { lastError: msg });
      return res({ ok: false, error: msg });
    }
    const msg = e instanceof Error ? e.message.slice(0, 300) : "Ошибка синхронизации";
    await patchState(a, job, { at: now.toISOString(), ok: false, error: msg }, { lastError: msg, ...(isProductionAccessError(e) ? { accessLevel: "test" } : {}) });
    if (isProductionAccessError(e)) await (await import("@/lib/marketing/notify/send")).sendConnectionFailure({ business: null, platform: "Google", problem: "token_broken" }).catch(() => undefined);
    return res({ ok: false, error: msg });
  } finally {
    await recordUsage({ externalId: a.externalId, platform: "google" }, { ops: ops.ops, errors: ops.errors, maxPct: ops.maxPct }, quotaDay(now));
  }
}

/** The key was refused (revoked, expired, wrong): the connection is `broken`, the owner is told once. */
export async function markGoogleBroken(credentialId: string, reason: string): Promise<void> {
  await db().update(schema.integrationCredentials).set({ status: "broken", health: "broken", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, credentialId));
  await db().update(schema.adAccounts).set({ lastError: reason.slice(0, 300) }).where(eq(schema.adAccounts.credentialId, credentialId));
  await (await import("@/lib/marketing/notify/send")).sendConnectionFailure({ business: null, platform: "Google", problem: "token_broken" }).catch(() => undefined);
}

async function runKind(job: GoogleJob, a: AdAccount, ctx: ProviderCtx, provider: GoogleAdsProvider, now: Date, opts: GoogleSyncOpts): Promise<Partial<AccountResult>> {
  const bc = await loadBindingContext();
  const today = localDay(a.timezone, now);
  const closed = await closedPeriods();
  switch (job) {
    case "structure": {
      const full = await provider.fetchStructureFull(ctx);
      const r = await upsertObjects(a, full.objects, bc);
      const names = new Map(full.objects.filter((o) => o.level === "campaign").map((o) => [o.externalId, o.name]));
      const biz = await campaignBusinessIds(a, full.objects.map((o) => o.campaignExternalId), bc, names);
      await upsertKeywordQuality(a, full.quality, biz, today, now);
      await replaceNegatives(a, ["ad_group"], full.adGroupNegatives, biz, now);
      return { rows: r.upserted, removed: r.removed };
    }
    case "today": {
      const from = dayAdd(today, -1);
      const stats: ProviderStat[] = [];
      for (const level of ["campaign", "ad_group", "ad", "keyword"] as const) stats.push(...(await provider.fetchInsights(ctx, { from, to: today, level })));
      await ensureGoogleObjects(a, stats, bc);
      const biz = await campaignBusinessIds(a, [...new Set(stats.map((s) => s.campaignExternalId))], bc, namesOf(stats));
      return { rows: await upsertGoogleStats(a, openMonths(stats, closed), biz, now) };
    }
    case "backfill": {
      const first = !a.syncState?.backfill;
      const days = opts.days ?? (first ? GOOGLE_FIRST_BACKFILL_DAYS : GOOGLE_BACKFILL_DAYS);
      const from = dayAdd(today, -(days - 1));
      const stats: ProviderStat[] = [];
      const byLevel = new Map<ProviderStat["level"], ProviderStat[]>();
      for (const level of ["campaign", "ad_group", "ad", "keyword", "asset_group"] as const) { const x = await provider.fetchInsights(ctx, { from, to: today, level }); byLevel.set(level, x); stats.push(...x); }
      await ensureGoogleObjects(a, stats, bc);
      const biz = await campaignBusinessIds(a, [...new Set(stats.map((s) => s.campaignExternalId))], bc, namesOf(stats));
      // a closed month (month.close) is frozen: the recount never rewrites or adds its numbers
      let rows = await upsertGoogleStats(a, openMonths(stats, closed), biz, now);
      let removed = 0;
      for (const [level, x] of byLevel) removed += await pruneGoogleStats(a, level, from, today, x, closed);
      const bd = [];
      for (const dimension of ["device", "hour", "geo"] as const) bd.push(...(await provider.fetchBreakdowns(ctx, { from, to: today, dimension })));
      rows += await upsertGoogleBreakdowns(a, openMonths(bd, closed), biz, now);
      const negs = await provider.fetchNegatives(ctx);
      await replaceNegatives(a, ["campaign", "shared_set"], negs, biz, now);
      return { rows, removed };
    }
    case "search_terms": {
      const terms = await provider.fetchSearchTerms(ctx, { from: dayAdd(today, -(SEARCH_TERM_DAYS - 1)), to: today });
      const biz = await campaignBusinessIds(a, [...new Set(terms.map((t) => t.campaignExternalId))], bc);
      const rows = await upsertSearchTerms(a, openMonths(terms, closed), biz, now);
      const removed = await pruneSearchTerms(a, today);
      // new days of a term the human already labelled carry his label (human > dictionary > AI on every row)
      await (await import("../search-terms")).inheritHumanLabels();
      // the dictionary first, then (if the AI gateway is on) the validated classifier; a failure here never fails the sync
      try {
        const { classifyPending } = await import("../search-terms");
        for (const b of ["polar", "homestory"] as const) await classifyPending(b, { today, useAi: !opts.noAi });
      } catch { /* labels are a convenience: the table has the manual label */ }
      return { rows, removed };
    }
    case "change_event": {
      const [last] = await db().select({ at: schema.adsActivity.occurredAt }).from(schema.adsActivity)
        .where(and(eq(schema.adsActivity.accountId, a.externalId), eq(schema.adsActivity.platform, "google"))).orderBy(desc(schema.adsActivity.occurredAt)).limit(1);
      const since = last ? new Date(Math.max(last.at.getTime() - 3_600_000, now.getTime() - 29 * 86_400_000)) : new Date(now.getTime() - 29 * 86_400_000);
      const acts = await provider.fetchActivities(ctx, { since });
      const camps = await db().select({ id: schema.adsObjects.externalId, b: schema.adsObjects.business, c: schema.adsObjects.campaignExternalId }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.accountId, a.externalId)));
      const bizOf = new Map(camps.map((o) => [o.id, o.b]));
      let n = 0;
      for (const x of acts) {
        const r = await db().insert(schema.adsActivity).values({
          business: x.objectId ? bizOf.get(x.objectId) ?? null : null, accountId: a.externalId, platform: "google", externalId: x.externalId, category: x.category, eventType: x.eventType,
          objectType: x.objectType, objectId: x.objectId, objectName: x.objectName, data: x.data, occurredAt: x.occurredAt,
        }).onConflictDoNothing().returning({ id: schema.adsActivity.id });
        n += r.length;
      }
      return { rows: n };
    }
    case "recommendations": {
      const recs = await provider.fetchRecommendations(ctx);
      const auto = await provider.fetchAutoApply(ctx);
      const biz = await campaignBusinessIds(a, [...new Set(recs.map((r) => r.campaignExternalId).filter(Boolean))], bc);
      const from = dayAdd(today, -29);
      const [c] = await db().select({ n: sql<number>`coalesce(sum(${schema.adsStatsDaily.conversions}), 0)::float` }).from(schema.adsStatsDaily)
        .where(and(eq(schema.adsStatsDaily.platform, "google"), eq(schema.adsStatsDaily.accountId, a.externalId), eq(schema.adsStatsDaily.level, "campaign"), sql`${schema.adsStatsDaily.date} >= ${from}`));
      const rows = await upsertRecommendations(a, recs, biz, { conversions30d: Math.round(c?.n ?? 0), now });
      const w = autoApplyWarning(auto);
      await db().update(schema.adAccounts).set({ meta: sql`coalesce(${schema.adAccounts.meta}, '{}'::jsonb) || ${JSON.stringify({ autoApply: { on: w.on, types: w.types, checkedAt: now.toISOString() } })}::jsonb` }).where(eq(schema.adAccounts.id, a.id));
      // health of the connection: the API still answers (1 operation)
      const info = await provider.inspectToken(ctx.token, ctx.throttle, ctx.google);
      if (!info.valid) throw new GoogleAdsError(info.error ?? "Доступ Google недействителен.", "UNAUTHENTICATED", 401);
      await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: now, updatedAt: now }).where(eq(schema.integrationCredentials.id, a.credentialId!));
      return { rows };
    }
    case "hourly": {
      // M4-1: only while the budget protection is on; 1 operation (yesterday + today by `segments.hour`)
      const { hourlyEnabled, storeHourly } = await import("../protect/hourly");
      if (!(await hourlyEnabled())) return { skipped: "protection_off" };
      if (!provider.fetchHourly) return { skipped: "no_hourly" };
      const rows = await provider.fetchHourly(ctx, { from: dayAdd(today, -1), to: today });
      const biz = await campaignBusinessIds(a, [...new Set(rows.map((r) => r.campaignExternalId))], bc);
      return { rows: await storeHourly(a, rows, biz, now) };
    }
  }
}

const namesOf = (stats: ProviderStat[]) => new Map(stats.filter((s) => s.names?.campaign).map((s) => [s.campaignExternalId, s.names!.campaign!]));
