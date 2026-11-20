/**
 * `pool-propose` (03-spec §10.3 П8, D16): фото в бот → тишина 10 минут после последнего файла → пост из этих фото.
 * Воркер принадлежит П5, сборку поста делает П8: `registerPoolProposer(proposePostFromPool)` из `src/lib/pool/propose.ts`.
 * Здесь — выбор пачек, которые пора предлагать, и отметка «взято» (`material_collections.proposed_at`), чтобы пачка
 * не ушла дважды при параллельных запусках. Без зарегистрированного обработчика задача ничего не делает.
 */
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "../../db";

export type PoolProposer = (collectionId: string) => Promise<{ postId?: string | null; proposalId?: string | null } | void>;

const g = globalThis as unknown as { __gpPoolProposer?: PoolProposer | null };
export function registerPoolProposer(fn: PoolProposer | null) { g.__gpPoolProposer = fn; }

/** Тишина после последнего файла пачки, минуты. */
export const POOL_QUIET_MIN = 10;

export async function runPoolPropose(now = new Date()): Promise<{ taken: number; done: number; skipped: string | null }> {
  const handler = g.__gpPoolProposer;
  if (!handler) return { taken: 0, done: 0, skipped: "обработчик П8 не подключён" };
  const MC = schema.materialCollections;
  const due = await db().update(MC).set({ proposedAt: now })
    .where(and(isNull(MC.proposedAt), eq(MC.kind, "auto_batch"), lte(MC.lastItemAt, new Date(now.getTime() - POOL_QUIET_MIN * 60_000)),
      sql`${MC.createdAt} > ${new Date(now.getTime() - 2 * 86_400_000).toISOString()}::timestamptz`))
    .returning({ id: MC.id });
  let done = 0;
  for (const c of due) {
    try {
      const r = await handler(c.id);
      if (r && (r.postId || r.proposalId)) await db().update(MC).set({ postId: r.postId ?? null, proposalId: r.proposalId ?? null }).where(eq(MC.id, c.id));
      done++;
    } catch (e) {
      console.error("[pool-propose]", c.id, (e as Error).message);
    }
  }
  return { taken: due.length, done, skipped: null };
}
