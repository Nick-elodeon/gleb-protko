/**
 * Retention of competitor data (M5-7, `11` §7.3 п.3): ad metadata and SERP rows 12 months, thumbnails 90 days, raw provider answers (`serp/…`) 90 days,
 * Auction Insights files and rows 12 months. Unlike the personal-data retention report (a dry run), this job DELETES: it holds public market data only.
 * Platform Data of Meta must also go on Meta's request or when no longer needed: `purgeAdLibrary`.
 */
import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { deleteObject } from "@/lib/storage";

export const RETENTION = { rawDays: 90, thumbDays: 90, metadataMonths: 12 } as const;
const daysAgo = (now: Date, n: number) => new Date(now.getTime() - n * 86_400_000);
const monthsAgo = (now: Date, n: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, now.getUTCDate()));
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const drop = async (key: string | null | undefined) => { if (key) { try { await deleteObject(key); return 1; } catch { return 0; } } return 0; };

export type RetentionResult = { rawFiles: number; thumbs: number; snapshots: number; serpItems: number; adItems: number; events: number; auctionImports: number; auctionFiles: number };

export async function runCompetitorRetention(now = new Date()): Promise<RetentionResult> {
  const S = schema.serpSnapshots, I = schema.serpItems, A = schema.adLibraryItems, E = schema.competitorEvents, AI = schema.auctionInsightsImports, AR = schema.auctionInsightsRows;
  const out: RetentionResult = { rawFiles: 0, thumbs: 0, snapshots: 0, serpItems: 0, adItems: 0, events: 0, auctionImports: 0, auctionFiles: 0 };
  const y = ymd(monthsAgo(now, RETENTION.metadataMonths));

  // raw provider answers: 90 days
  for (const r of await db().select({ id: S.id, key: S.rawKey }).from(S).where(and(isNotNull(S.rawKey), lt(S.day, ymd(daysAgo(now, RETENTION.rawDays)))))) {
    out.rawFiles += await drop(r.key);
    await db().update(S).set({ rawKey: null }).where(eq(S.id, r.id));
  }
  // thumbnails: 90 days (the expiry is set when stored)
  for (const r of await db().select({ id: A.id, key: A.mediaKey }).from(A).where(and(isNotNull(A.mediaKey), lt(A.mediaExpiresAt, now)))) {
    out.thumbs += await drop(r.key);
    await db().update(A).set({ mediaKey: null, mediaExpiresAt: null }).where(eq(A.id, r.id));
  }
  // metadata: 12 months
  const old = await db().select({ id: S.id, key: S.rawKey }).from(S).where(lt(S.day, y));
  if (old.length) {
    for (const o of old) out.rawFiles += await drop(o.key);
    const ids = old.map((o) => o.id);
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      out.serpItems += (await db().delete(I).where(inArray(I.snapshotId, part)).returning({ id: I.id })).length;
      out.snapshots += (await db().delete(S).where(inArray(S.id, part)).returning({ id: S.id })).length;
    }
  }
  const ads = await db().select({ id: A.id, key: A.mediaKey }).from(A).where(lt(A.lastSeen, y));
  for (const a of ads) out.thumbs += await drop(a.key);
  if (ads.length) out.adItems += (await db().delete(A).where(inArray(A.id, ads.map((a) => a.id))).returning({ id: A.id })).length;
  out.events += (await db().delete(E).where(lt(E.day, y)).returning({ id: E.id })).length;
  const imps = await db().select({ id: AI.id, key: AI.fileKey }).from(AI).where(lt(AI.periodTo, y));
  for (const im of imps) out.auctionFiles += await drop(im.key);
  if (imps.length) {
    await db().delete(AR).where(inArray(AR.importId, imps.map((i) => i.id)));
    out.auctionImports += (await db().delete(AI).where(inArray(AI.id, imps.map((i) => i.id))).returning({ id: AI.id })).length;
  }
  return out;
}

/** «Platform Data» of Meta on request (or when a competitor is removed): the stored ads and their thumbnails go, with an audit line. */
export async function purgeAdLibrary(business: Business, o: { competitorId?: string; actor: Actor }): Promise<number> {
  const A = schema.adLibraryItems;
  const rows = await db().select({ id: A.id, key: A.mediaKey }).from(A).where(and(eq(A.business, business), eq(A.platform, "meta"), o.competitorId ? eq(A.competitorId, o.competitorId) : sql`true`));
  for (const r of rows) await drop(r.key);
  if (rows.length) await withTx(async (tx) => {
    await tx.delete(A).where(inArray(A.id, rows.map((r) => r.id)));
    await mutate(tx, { entityType: "ad_library_purge", entityId: o.competitorId ?? business, action: "delete", actor: o.actor, changes: { items: [rows.length, 0], business: [business, null] } });
  });
  return rows.length;
}
