/**
 * Search Console sync (port of Social Assist `gsc-sync.ts` / `gsc-store.ts` on drizzle + pg-boss). One property per business, never shared:
 * a property connected to HomeStory cannot be connected to Polar. The first runs read the last 16 months (newest 7-day window first, so the
 * screen fills quickly); every later run re-reads the last 8 days (Google finalises days late) and trims rows older than 16 months.
 * A run that hits its time budget saves where it stopped; the next daily/continuation run goes on. Free: no AI, no credits.
 */
import { and, eq, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, GscSite } from "@/lib/db/schema";
import { UserError } from "@/lib/crm/errors";
import { getBrand } from "@/lib/posts";
import { getScannerSettings } from "@/lib/competitors/store";
import { saConfigured } from "./google-sa";
import { GSC_ERROR_TEXT, GscError, listGscSites, queryGsc, type GscQuery, type GscSiteEntry } from "./gsc-client";
import {
  backfillWindows, GSC_MAX_QUERY_ROWS_PER_WINDOW, GSC_PAGE_SIZE, GSC_PROPERTY, horizonDay, hostOf, isoDay, parsePageRows, parseQueryRows, parseSiteRows,
  recentWindow, suggestProperties, type ApiRow, type PageDailyRow, type QueryDailyRow, type SiteDailyRow, type SyncWindow,
} from "./gsc-plan";

const BATCH = 1_000;
const chunks = <T,>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) => rows.slice(i * BATCH, (i + 1) * BATCH));
const ex = (col: string) => sql.raw(`excluded."${col}"`);

// ------------------------------------------------------------------ store

export async function upsertQueryRows(site: Pick<GscSite, "id" | "business">, rows: QueryDailyRow[]) {
  const T = schema.gscQueryDaily;
  for (const part of chunks(rows)) await db().insert(T).values(part.map((r) => ({ siteId: site.id, business: site.business, ...r })))
    .onConflictDoUpdate({ target: [T.siteId, T.date, T.rowKey], set: { clicks: ex("clicks"), impressions: ex("impressions"), ctr: ex("ctr"), position: ex("position") } });
}
export async function upsertPageRows(site: Pick<GscSite, "id" | "business">, rows: PageDailyRow[]) {
  const T = schema.gscPageDaily;
  for (const part of chunks(rows)) await db().insert(T).values(part.map((r) => ({ siteId: site.id, business: site.business, ...r })))
    .onConflictDoUpdate({ target: [T.siteId, T.date, T.rowKey], set: { clicks: ex("clicks"), impressions: ex("impressions"), ctr: ex("ctr"), position: ex("position") } });
}
export async function upsertSiteRows(site: Pick<GscSite, "id" | "business">, rows: SiteDailyRow[]) {
  const T = schema.gscSiteDaily;
  for (const part of chunks(rows)) await db().insert(T).values(part.map((r) => ({ siteId: site.id, business: site.business, ...r })))
    .onConflictDoUpdate({ target: [T.siteId, T.date], set: { clicks: ex("clicks"), impressions: ex("impressions"), ctr: ex("ctr"), position: ex("position") } });
}
/** Retention: nothing older than the 16-month horizon. */
export async function trimOldRows(siteId: string, horizon: string) {
  await db().delete(schema.gscQueryDaily).where(and(eq(schema.gscQueryDaily.siteId, siteId), lt(schema.gscQueryDaily.date, horizon)));
  await db().delete(schema.gscPageDaily).where(and(eq(schema.gscPageDaily.siteId, siteId), lt(schema.gscPageDaily.date, horizon)));
  await db().delete(schema.gscSiteDaily).where(and(eq(schema.gscSiteDaily.siteId, siteId), lt(schema.gscSiteDaily.date, horizon)));
}

// ------------------------------------------------------------------ connect

/** The business's own domains: brand site + «наши домены» of the competitors scanner. */
export async function ourDomains(business: Business): Promise<string[]> {
  const [b, s] = await Promise.all([getBrand(business), getScannerSettings(business)]);
  return [...new Set([hostOf(b.websiteUrl), ...s.ourDomains.map((d) => hostOf(d))].filter((x): x is string => Boolean(x)))];
}

export type Discovery = { configured: boolean; error: GscError["code"] | null; sites: (GscSiteEntry & { suggested: boolean; takenBy: Business | null })[] };
/** Properties the service account sees, the ones that match this business's domains first. Never connects anything by itself. */
export async function discoverSites(business: Business): Promise<Discovery> {
  if (!(await saConfigured())) return { configured: false, error: "NOT_CONFIGURED", sites: [] };
  let sites: GscSiteEntry[];
  try { sites = await listGscSites(); } catch (e) { return { configured: true, error: e instanceof GscError ? e.code : "UNAVAILABLE", sites: [] }; }
  const domains = await ourDomains(business);
  const suggested = new Set(domains.flatMap((d) => suggestProperties(sites, d)));
  const taken = new Map((await db().select({ p: schema.gscSites.property, b: schema.gscSites.business }).from(schema.gscSites)).map((r) => [r.p, r.b]));
  return { configured: true, error: null, sites: sites.map((s) => ({ ...s, suggested: suggested.has(s.siteUrl), takenBy: taken.get(s.siteUrl) ?? null })).sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.siteUrl.localeCompare(b.siteUrl)) };
}

/** Connect a property to ONE business. Refuses a property of the other brand and one the service account cannot read. */
export async function connectSite(business: Business, property: string, userId: string | null, o: { verify?: boolean } = {}): Promise<GscSite> {
  const p = property.trim();
  if (!GSC_PROPERTY.test(p)) throw new UserError("Адрес ресурса: «sc-domain:homestory.lv» или «https://homestory.lv/».");
  const [other] = await db().select().from(schema.gscSites).where(and(eq(schema.gscSites.property, p), ne(schema.gscSites.business, business)));
  if (other) throw new UserError("Этот сайт уже подключён к другому предприятию. Данные брендов не смешиваем.");
  if (o.verify !== false) {
    let visible: GscSiteEntry[];
    try { visible = await listGscSites(); } catch (e) { throw new UserError(e instanceof GscError ? GSC_ERROR_TEXT[e.code] : "Search Console не ответил."); }
    if (!visible.some((s) => s.siteUrl === p)) throw new UserError("Сервисный аккаунт не видит этот ресурс в Search Console: добавьте его адрес в «Пользователи и разрешения».");
  }
  const [row] = await db().insert(schema.gscSites).values({ business, property: p, createdBy: userId }).onConflictDoUpdate({ target: [schema.gscSites.business, schema.gscSites.property], set: { status: "active", errorCode: null } }).returning();
  return row;
}

export async function disconnectSite(business: Business, id: string): Promise<boolean> {
  const r = await db().update(schema.gscSites).set({ status: "paused" }).where(and(eq(schema.gscSites.id, id), eq(schema.gscSites.business, business))).returning({ id: schema.gscSites.id });
  return r.length > 0;
}

export async function sitesOf(business: Business): Promise<GscSite[]> {
  return db().select().from(schema.gscSites).where(and(eq(schema.gscSites.business, business), ne(schema.gscSites.status, "paused"))).orderBy(schema.gscSites.createdAt);
}

// ------------------------------------------------------------------ sync

export type SyncDeps = {
  query: (property: string, q: GscQuery) => Promise<ApiRow[]>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** After this much time no new backfill window starts (the next run continues). */
  budgetMs: number;
  /** Pause between calls: far below 1,200 queries/minute/site. */
  pauseMs: number;
};
export const defaultSyncDeps = (): SyncDeps => ({ query: (p, q) => queryGsc(p, q), now: () => new Date(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), budgetMs: 8 * 60_000, pauseMs: 150 });

/** Permanent problems: the owner has to act; the site is shown as «нужна проверка доступа» and skipped by the daily job. */
const PERMANENT = new Set(["NO_ACCESS", "SITE_NOT_FOUND", "AUTH_FAILED", "KEY_INVALID", "NOT_CONFIGURED", "API_DISABLED"]);

export type SyncResult = { ok: boolean; siteId: string; windows: number; rows: { site: number; page: number; query: number }; truncated: boolean; backfillDone: boolean; lastDataDate: string | null; error?: string };

export async function syncSite(siteId: string, d: SyncDeps = defaultSyncDeps()): Promise<SyncResult> {
  const [site] = await db().select().from(schema.gscSites).where(eq(schema.gscSites.id, siteId));
  const empty = { siteId, windows: 0, rows: { site: 0, page: 0, query: 0 }, truncated: false, backfillDone: false, lastDataDate: null };
  if (!site) return { ok: false, ...empty, error: "SITE_NOT_FOUND" };
  const startedAt = d.now();
  await db().update(schema.gscSites).set({ lastAttemptAt: startedAt }).where(eq(schema.gscSites.id, site.id));
  const totals = { site: 0, page: 0, query: 0 };
  let truncated = false, windows = 0, newest = site.lastDataDate ?? "";
  try {
    const today = isoDay(startedAt), horizon = horizonDay(today);
    const paged = async (w: SyncWindow, dimensions: GscQuery["dimensions"], onRows: (r: ApiRow[]) => Promise<void>, maxRows: number) => {
      let fetched = 0;
      for (let startRow = 0; ; startRow += GSC_PAGE_SIZE) {
        const rows = await d.query(site.property, { ...w, dimensions, rowLimit: GSC_PAGE_SIZE, startRow });
        await d.sleep(d.pauseMs);
        fetched += rows.length;
        if (rows.length) await onRows(rows);
        if (rows.length < GSC_PAGE_SIZE) return;
        if (fetched >= maxRows) { truncated = true; return; }
      }
    };
    const syncWindow = async (w: SyncWindow) => {
      await paged(w, ["date"], async (rows) => { const p = parseSiteRows(rows); await upsertSiteRows(site, p); totals.site += p.length; for (const r of p) if (r.impressions > 0 && r.date > newest) newest = r.date; }, GSC_PAGE_SIZE);
      await paged(w, ["date", "page"], async (rows) => { const p = parsePageRows(rows); await upsertPageRows(site, p); totals.page += p.length; }, GSC_MAX_QUERY_ROWS_PER_WINDOW);
      await paged(w, ["date", "query", "page"], async (rows) => { const p = parseQueryRows(rows); await upsertQueryRows(site, p); totals.query += p.length; }, GSC_MAX_QUERY_ROWS_PER_WINDOW);
      windows++;
    };
    const recent = recentWindow(today);
    await syncWindow(recent);
    let from = site.backfilledFrom ?? recent.startDate, done = site.backfillDone;
    if (!done) {
      for (const w of backfillWindows(from, horizon)) {
        if (d.now().getTime() - startedAt.getTime() > d.budgetMs) break;
        await syncWindow(w);
        from = w.startDate;
        await db().update(schema.gscSites).set({ backfilledFrom: from }).where(eq(schema.gscSites.id, site.id));
      }
      done = from <= horizon;
    }
    await trimOldRows(site.id, horizon);
    await db().update(schema.gscSites).set({ status: "active", errorCode: null, lastSyncAt: d.now(), backfillDone: done, backfilledFrom: from, ...(newest ? { lastDataDate: newest } : {}) }).where(eq(schema.gscSites.id, site.id));
    return { ok: true, siteId, windows, rows: totals, truncated, backfillDone: done, lastDataDate: newest || null };
  } catch (e) {
    const code = e instanceof GscError ? e.code : "SYNC_FAILED";
    await db().update(schema.gscSites).set({ errorCode: code, ...(PERMANENT.has(code) ? { status: "error" as const } : {}) }).where(eq(schema.gscSites.id, site.id));
    return { ok: false, siteId, windows, rows: totals, truncated, backfillDone: site.backfillDone, lastDataDate: newest || null, error: code };
  }
}

export const DAILY_AFTER_MS = 22 * 60 * 60_000;
const RETRY_AFTER_MS = 55 * 60_000;

/** The worker job: every active site that is due (not synced for 22 h, or its backfill is unfinished), failures retried hourly at most. */
export async function runDueSyncs(o: { now?: Date; deps?: SyncDeps } = {}): Promise<{ skipped?: string; results: SyncResult[] }> {
  if (!(await saConfigured())) return { skipped: "NOT_CONFIGURED", results: [] };
  const now = o.now ?? new Date();
  const sites = await db().select().from(schema.gscSites).where(eq(schema.gscSites.status, "active"));
  const results: SyncResult[] = [];
  for (const s of sites) {
    const sinceAttempt = s.lastAttemptAt ? now.getTime() - s.lastAttemptAt.getTime() : Infinity;
    const stale = !s.lastSyncAt || now.getTime() - s.lastSyncAt.getTime() >= DAILY_AFTER_MS;
    if (!(stale || !s.backfillDone)) continue;
    if (s.errorCode && sinceAttempt < RETRY_AFTER_MS) continue;
    results.push(await syncSite(s.id, o.deps));
  }
  return { results };
}
