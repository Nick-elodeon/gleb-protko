/**
 * Meta sync jobs (M1-2, MARKETING-PLAN B.5). One entry point per job kind; the worker (`src/worker/index.ts`) schedules them:
 *   structure   every 3 h 07:00-23:00 and at night: campaigns / ad sets / ads (status, budgets, learning, creative, fingerprint)
 *   today       hourly 07:00-23:00 cabinet time: yesterday + today (provisional: Meta recounts for up to 28 days)
 *   backfill    nightly: the last 28 days (30 on the first run) by day, level ad + aux campaign rows (reach / frequency); also re-checks the token
 *   breakdowns  nightly: 7 days of age/gender, placement, device, region
 *   activities  every 3 h: the cabinet change log into `ads_activity` [П endpoint]
 * Rules: only cabinets the owner has bound (`sync_enabled`); the token is decrypted for one run; calls go through the BUC throttle
 * (slow down at 75 %, stop at 95 %, re-queue); code 190 marks the connection `broken` and tells the owner once. Runs are idempotent:
 * the same window written twice gives the same rows; a later run overwrites the numbers Meta has recounted.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, SyncKind, SyncState } from "@/lib/db/schema";
import { readSecret, CredentialUnreadable } from "@/lib/integrations/credentials";
import { checkMetaCredential, markCredentialBroken } from "@/lib/integrations/meta/connect";
import { BucThrottle, isAuthError, ThrottleStop } from "../buc";
import { loadBindingContext } from "../binding";
import { closedPeriods } from "../binding";
import { syncEcbRates } from "../fx";
import { metaProvider, cabinetOf } from "../providers/meta";
import type { AdProvider, ProviderCtx } from "../providers/types";
import { campaignBusinessMap, dayAdd, ensureObjectsFor, localDay, localHour, pruneStats, recordUsage, upsertBreakdowns, upsertObjects, upsertStats } from "./shared";

export type SyncJob = SyncKind | "fx";
export const SYNC_JOBS: readonly SyncJob[] = ["structure", "today", "backfill", "breakdowns", "activities", "fx", "hourly"];

export type SyncOpts = {
  provider?: AdProvider; sleep?: (ms: number) => Promise<void>; now?: Date; /** ignore the hour window of `today` */ force?: boolean; days?: number;
  /** Called when the throttle stops a run: when to try again. Default: the pg-boss queue. */
  requeue?: (job: SyncJob, accountId: string, afterSec: number) => Promise<void>;
};
export type AccountResult = { account: string; job: SyncJob; ok: boolean; skipped?: string; rows?: number; removed?: number; error?: string; throttledForSec?: number };

export const BACKFILL_DAYS = 28;
export const FIRST_BACKFILL_DAYS = 30;
export const BREAKDOWN_DAYS = 7;
export const TODAY_FROM_HOUR = 7, TODAY_TO_HOUR = 23;

async function defaultRequeue(job: SyncJob, accountId: string, afterSec: number) {
  const { enqueue, Q } = await import("@/lib/queue");
  await enqueue(Q.adsSyncMeta, { job, accountId }, { startAfter: new Date(Date.now() + afterSec * 1000), singletonKey: `ads-sync:${job}:${accountId}:retry` });
}

async function patchState(a: AdAccount, job: SyncKind, v: SyncState[SyncKind], extra: Partial<typeof schema.adAccounts.$inferInsert> = {}) {
  await db().update(schema.adAccounts).set({ syncState: sql`coalesce(${schema.adAccounts.syncState}, '{}'::jsonb) || ${JSON.stringify({ [job]: v })}::jsonb`, ...extra }).where(eq(schema.adAccounts.id, a.id));
}

export async function runMetaSync(job: SyncJob, accountExternalId?: string, opts: SyncOpts = {}): Promise<AccountResult[]> {
  if (job === "fx") {
    const hist = (await db().select({ n: sql<number>`count(*)::int` }).from(schema.fxDaily))[0].n === 0;
    const r = await syncEcbRates({ hist });
    return [{ account: "ecb", job, ok: true, rows: r.rows }];
  }
  const where = [eq(schema.adAccounts.platform, "meta"), eq(schema.adAccounts.syncEnabled, true)];
  if (accountExternalId) where.push(eq(schema.adAccounts.externalId, accountExternalId));
  const accounts = await db().select().from(schema.adAccounts).where(and(...where)).orderBy(schema.adAccounts.name);
  const out: AccountResult[] = [];
  for (const a of accounts) out.push(await runAccount(job, a, opts));
  return out;
}

async function runAccount(job: SyncKind, a: AdAccount, opts: SyncOpts): Promise<AccountResult> {
  const now = opts.now ?? new Date();
  const res = (r: Partial<AccountResult>): AccountResult => ({ account: a.externalId, job, ok: true, ...r });
  if (!a.credentialId) return res({ ok: false, skipped: "no_credential" });
  const [cred] = await db().select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.id, a.credentialId));
  if (!cred || cred.status !== "active") return res({ ok: false, skipped: "credential_not_active" });
  if (job === "today" && !opts.force) {
    const h = localHour(a.timezone, now);
    if (h < TODAY_FROM_HOUR || h > TODAY_TO_HOUR) return res({ skipped: "night" });
  }
  let token: string;
  try { token = await readSecret(a.credentialId); } catch (e) {
    const msg = e instanceof CredentialUnreadable ? e.message : "Подключение нельзя прочитать.";
    await patchState(a, job, { at: now.toISOString(), ok: false, error: msg }, { lastError: msg });
    return res({ ok: false, error: msg });
  }
  const provider = opts.provider ?? metaProvider;
  const thr = new BucThrottle({ sleep: opts.sleep });
  const ctx: ProviderCtx = { token, account: cabinetOf(a), throttle: thr };
  try {
    const r = await runKind(job, a, ctx, provider, now, opts);
    await patchState(a, job, { at: now.toISOString(), ok: true, rows: r.rows }, { syncedAt: now, lastError: null });
    return res(r);
  } catch (e) {
    if (e instanceof ThrottleStop) {
      const msg = e.message;
      await patchState(a, job, { at: now.toISOString(), ok: false, error: msg });
      await (opts.requeue ?? defaultRequeue)(job, a.externalId, e.retryAfterSec).catch(() => undefined);
      return res({ ok: false, error: msg, throttledForSec: e.retryAfterSec });
    }
    if (isAuthError(e)) {
      await markCredentialBroken(a.credentialId);
      await patchState(a, job, { at: now.toISOString(), ok: false, error: "Токен Meta недействителен" }, { lastError: "Токен Meta недействителен" });
      return res({ ok: false, error: "Токен Meta недействителен: подключение помечено как требующее переподключения." });
    }
    const msg = e instanceof Error ? e.message.slice(0, 300) : "Ошибка синхронизации";
    await patchState(a, job, { at: now.toISOString(), ok: false, error: msg }, { lastError: msg });
    return res({ ok: false, error: msg });
  } finally {
    await recordUsage(a, { ops: thr.ops, errors: thr.errors, maxPct: thr.maxPct }, localDay(a.timezone, now));
  }
}

/** Rows of months that are not closed (`month_closes.status = closed`, period `YYYY-MM`). */
export const openMonths = <T extends { date: string }>(rows: T[], closed: readonly string[]): T[] =>
  closed.length ? rows.filter((r) => !closed.includes(String(r.date).slice(0, 7))) : rows;

async function runKind(job: SyncKind, a: AdAccount, ctx: ProviderCtx, provider: AdProvider, now: Date, opts: SyncOpts): Promise<Partial<AccountResult>> {
  const bc = await loadBindingContext();
  const today = localDay(a.timezone, now);
  switch (job) {
    case "structure": {
      const objs = await provider.fetchStructure(ctx);
      const r = await upsertObjects(a, objs, bc);
      return { rows: r.upserted, removed: r.removed };
    }
    case "today": {
      const from = dayAdd(today, -1);
      const stats = [...(await provider.fetchInsights(ctx, { from, to: today, level: "ad" })), ...(await provider.fetchInsights(ctx, { from, to: today, level: "campaign" }))];
      await ensureObjectsFor(a, stats, bc);
      const biz = await campaignBusinessMap(a, bc, stats.map((s) => ({ id: s.campaignExternalId, name: s.names?.campaign })));
      return { rows: await upsertStats(a, openMonths(stats, await closedPeriods()), biz, now) };
    }
    case "backfill": {
      const first = !a.syncState?.backfill;
      const days = opts.days ?? (first ? FIRST_BACKFILL_DAYS : BACKFILL_DAYS);
      const from = dayAdd(today, -(days - 1));
      const ad = await provider.fetchInsights(ctx, { from, to: today, level: "ad" });
      const camp = await provider.fetchInsights(ctx, { from, to: today, level: "campaign" });
      const stats = [...ad, ...camp];
      await ensureObjectsFor(a, stats, bc);
      const biz = await campaignBusinessMap(a, bc, stats.map((s) => ({ id: s.campaignExternalId, name: s.names?.campaign })));
      const closed = await closedPeriods();
      // M1 review: a closed month (month.close) is frozen: the 28-day recount never rewrites or adds its numbers
      const rows = await upsertStats(a, openMonths(stats, closed), biz, now);
      const removed = await pruneStats(a, from, today, stats, closed);
      if (a.credentialId) await checkMetaCredential(a.credentialId, { provider, throttle: ctx.throttle as BucThrottle, now }).catch((e) => { if (e instanceof ThrottleStop) throw e; });
      return { rows, removed };
    }
    case "breakdowns": {
      const from = dayAdd(today, -(BREAKDOWN_DAYS - 1));
      const all = [];
      for (const dimension of ["age_gender", "placement", "device", "region"] as const) all.push(...(await provider.fetchBreakdowns(ctx, { from, to: today, dimension })));
      const biz = await campaignBusinessMap(a, bc, all.map((r) => ({ id: r.campaignExternalId })));
      return { rows: await upsertBreakdowns(a, openMonths(all, await closedPeriods()), biz, now) };
    }
    case "activities": {
      const [last] = await db().select({ at: schema.adsActivity.occurredAt }).from(schema.adsActivity)
        .where(and(eq(schema.adsActivity.accountId, a.externalId), eq(schema.adsActivity.platform, "meta"))).orderBy(desc(schema.adsActivity.occurredAt)).limit(1);
      const since = last ? new Date(last.at.getTime() - 3_600_000) : new Date(now.getTime() - 30 * 86_400_000);
      const acts = await provider.fetchActivities(ctx, { since });
      const ids = [...new Set(acts.flatMap((x) => (x.objectId ? [x.objectId] : [])))];
      const bizOf = new Map<string, "polar" | "homestory" | null>();
      if (ids.length) for (const o of await db().select({ id: schema.adsObjects.externalId, b: schema.adsObjects.business }).from(schema.adsObjects).where(sql`${schema.adsObjects.externalId} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)) bizOf.set(o.id, o.b);
      let n = 0;
      for (const x of acts) {
        const r = await db().insert(schema.adsActivity).values({
          business: x.objectId ? bizOf.get(x.objectId) ?? null : null, accountId: a.externalId, platform: "meta", externalId: x.externalId, category: x.category, eventType: x.eventType,
          objectType: x.objectType, objectId: x.objectId, objectName: x.objectName, data: x.data, occurredAt: x.occurredAt,
        }).onConflictDoNothing().returning({ id: schema.adsActivity.id });
        n += r.length;
      }
      return { rows: n };
    }
    case "hourly": {
      // M4-1: only while the budget protection is on (`ads.protection`); yesterday + today by hour of the cabinet
      const { hourlyEnabled, storeHourly } = await import("../protect/hourly");
      if (!(await hourlyEnabled())) return { skipped: "protection_off" };
      if (!provider.fetchHourly) return { skipped: "no_hourly" };
      const rows = await provider.fetchHourly(ctx, { from: dayAdd(today, -1), to: today });
      const biz = await campaignBusinessMap(a, bc, rows.map((r) => ({ id: r.campaignExternalId })));
      return { rows: await storeHourly(a, rows, biz, now) };
    }
    default:
      return { skipped: "not_a_meta_job" };
  }
}
