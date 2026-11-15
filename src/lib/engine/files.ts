/**
 * Sweeper of deleted files (ROADMAP 2A). An attachment deleted more than 30 days ago can no longer be restored
 * (src/lib/activity/files.ts); when no live attachment uses its private asset any more, the bytes (and the thumbnail) are removed
 * from storage and the asset is marked deleted with an audit row. Public (Instagram) assets and assets still attached elsewhere
 * are never touched. Idempotent: a deleted asset is skipped on the next sweep; a storage error leaves it for the next one.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { deleteObject } from "../storage";
import { mutate, withTx, SYSTEM } from "../mutate";

export const FILE_RETENTION_DAYS = 30;

export async function sweepDeletedFiles(now = new Date(), limit = 200): Promise<number> {
  const A = schema.attachments, S = schema.assets;
  const cutoff = new Date(now.getTime() - FILE_RETENTION_DAYS * 86_400_000);
  const candidates = await db().selectDistinct({ id: S.id, key: S.storageKey, thumb: S.thumbKey }).from(A)
    .innerJoin(S, eq(S.id, A.assetId))
    .where(and(lt(A.deletedAt, cutoff), isNull(S.deletedAt), eq(S.visibility, "private"),
      sql`not exists (select 1 from attachments a2 where a2.asset_id = ${S.id} and (a2.deleted_at is null or a2.deleted_at >= ${cutoff.toISOString()}::timestamptz))`))
    .limit(limit);
  let n = 0;
  for (const c of candidates) {
    try {
      await deleteObject(c.key);
      if (c.thumb) await deleteObject(c.thumb);
    } catch (e) {
      console.error("[engine] file sweeper", c.id, (e as Error).message);
      continue;
    }
    await withTx(async (tx) => {
      const [row] = await tx.update(S).set({ deletedAt: now }).where(and(eq(S.id, c.id), isNull(S.deletedAt))).returning({ id: S.id });
      if (row) await mutate(tx, { entityType: "asset", entityId: c.id, action: "delete", actor: SYSTEM, changes: { deletedAt: [null, now.toISOString()], storage: ["stored", "removed"] } });
    });
    n++;
  }
  return n;
}
