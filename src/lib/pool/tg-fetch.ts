/**
 * The Telegram intake worker (M1-6 + M1-7): one `material_source_files` row = one file. Claim → dedupe by `file_unique_id` → stream the file to a
 * local temp path (cloud API ≤ 20 MB, own Bot API server ≤ 2 GB) → `ingestMaterial` → delete the original on the Bot API server ONLY after the
 * storage write is verified (size + SHA-256, 13). A failure is told to the chat with the way out (HEIC, size) — never silent.
 */
import { and, eq, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { MaterialAuthorKind, MaterialRights } from "../db/schema/pool";
import { enqueue, Q } from "../queue";
import * as tgm from "../telegram";
import { fetchTelegramFile } from "../telegram";
import { ingestMaterial, findDuplicate } from "./ingest";
import { HeicUnsupportedError } from "./heic";
import { MediaMismatchError } from "./sniff";
import { batchKeyboard, BATCH_PROMPT, batchProgress, claimSummary, summaryText } from "./collections";

export type TgFileMeta = {
  caption?: string | null; date?: number | null; userId?: string | null; business?: Business | null;
  rights?: MaterialRights; authorKind?: MaterialAuthorKind; authorLabel?: string | null; mime?: string; name?: string; asDocumentHint?: boolean;
};

const MAX_ATTEMPTS = 3;
const QUIET_MS = 4000;
/** A fetch of 2 GB over the internal network takes minutes, not an hour. */
export const STALE_FETCH_MS = 60 * 60_000;
const S = () => schema.materialSourceFiles;

async function notify(chatId: string | null, html: string) {
  if (!chatId) return;
  await tgm.sendText(chatId, html).catch((e) => console.error("[tg-fetch] notify", (e as Error).message));
}

export async function finishBatch(collectionId: string | null, chatId: string | null) {
  if (!collectionId) return;
  const p = await batchProgress(collectionId);
  if (p.pending > 0 || p.total === 0) return;
  // The rest of an album may still be on its way (parallel deliveries): wait until the batch has been quiet for a few seconds.
  const [c] = await db().select({ at: schema.materialCollections.lastItemAt }).from(schema.materialCollections).where(eq(schema.materialCollections.id, collectionId));
  if (c && Date.now() - c.at.getTime() < QUIET_MS) {
    await enqueue(Q.tgFetch, { collectionId }, { startAfter: new Date(Date.now() + QUIET_MS) }).catch(() => undefined);
    return;
  }
  if (!(await claimSummary(collectionId))) return;
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(S()).where(and(eq(S().collectionId, collectionId), eq(S().compressed, true), eq(S().state, "live")));
  const hint = n > 0 ? "\nСовет: чтобы сохранить исходное качество, отправляйте фото «как файл»." : "";
  // the team group: the brand line under the batch is enough; a summary only when something was not saved (no chat noise)
  if (chatId?.startsWith("-") && p.failed + p.skipped === 0) return;
  await notify(chatId, `${summaryText(p)}${hint}`);
}

/** Returns what happened; throws only when the job should be retried by the queue. */
export async function processSourceFile(id: string): Promise<"live" | "duplicate" | "failed" | "skipped" | "retry" | "noop"> {
  // A row in «fetching» is taken over only when its worker is surely gone (no heartbeat for STALE_FETCH_MS): two workers never
  // ingest the same file at once (M1 review: the inline path and a queue retry could both run).
  const [row] = await db().update(S()).set({ state: "fetching", attempts: sql`${S().attempts} + 1`, lastSeenAt: new Date() })
    .where(and(eq(S().id, id), or(eq(S().state, "queued"), and(eq(S().state, "fetching"), lt(S().lastSeenAt, new Date(Date.now() - STALE_FETCH_MS)))))).returning();
  if (!row) return "noop";
  const meta = row.meta as TgFileMeta;
  const mark = async (state: "failed" | "skipped" | "duplicate", reason: string | null, materialId?: string) => {
    await db().update(S()).set({ state, skipReason: reason, ...(materialId ? { materialId } : {}), lastSeenAt: new Date() }).where(eq(S().id, id));
    // A refusal is told at once, with the way out (HEIC, size): the summary of the batch comes later and only counts.
    if (reason && state !== "duplicate") await notify(row.chatId, `⚠️ ${tgm.escapeHtml(row.name ?? "Файл")}: ${tgm.escapeHtml(reason)}`);
  };
  try {
    const dup = await findDuplicate(row.externalId);
    // a duplicate of a material whose original was lost is downloaded all the same: ingest puts its bytes back (owner 12.12, «пришлите заново»)
    if (dup && !(await (await import("./originals")).needsRestore(dup.materialId).catch(() => false))) { await mark("duplicate", null, dup.materialId); await finishBatch(row.collectionId, row.chatId); return "duplicate"; }
    if (!row.fileId) { await mark("failed", "Нет file_id"); return "failed"; }
    if ((row.size ?? 0) > tgm.maxDownloadBytes()) {
      const why = tgm.localApi() ? "Файл больше 2 ГБ: Telegram не отдаёт такие файлы." : "Файл больше 20 МБ: Telegram не отдаёт такие файлы боту. Отправьте его позже, когда подключён собственный Bot API сервер (до 2 ГБ), или сожмите видео.";
      await mark("skipped", why); await finishBatch(row.collectionId, row.chatId); return "skipped";
    }
    const coll = row.collectionId ? (await db().select().from(schema.materialCollections).where(eq(schema.materialCollections.id, row.collectionId)))[0] : null;
    const people = coll?.pendingPeople === "none" ? "none" : coll?.pendingPeople === "present" || coll?.pendingPeople === "ok" ? "present" : null;
    const business = coll && coll.pendingBusiness ? (coll.pendingBusiness === "none" ? null : (coll.pendingBusiness as Business)) : (coll?.business ?? meta.business ?? null);
    const f = await fetchTelegramFile(row.fileId, { maxBytes: tgm.maxDownloadBytes() });
    try {
      const r = await ingestMaterial({
        externalId: row.externalId, sourceFileId: row.id, filePath: f.path, sha256: f.sha256, size: f.size,
        mime: meta.mime ?? row.mime ?? "application/octet-stream", name: meta.name ?? row.name ?? "file", business, userId: meta.userId ?? null,
        capturedAtFallback: meta.date ? new Date(meta.date * 1000) : null, note: meta.caption ?? null,
        rights: meta.rights ?? "own", authorKind: meta.authorKind ?? "owner", authorLabel: meta.authorLabel ?? null,
        peopleState: people, collectionId: row.collectionId,
      });
      if (r.status === "duplicate") {
        await mark("duplicate", null, r.materialId);
        await f.release(); // the bytes are already in the pool: the copy on the Bot API volume is not needed (the volume must not grow)
      } else {
        await enqueue(Q.ingestAsset, { assetId: r.assetId }).catch(() => undefined);
        if (r.verified) await f.release(); // the original on the Bot API server goes only after a confirmed write
        await appendPendingAsset(row.chatId, r.assetId);
      }
      await finishBatch(row.collectionId, row.chatId);
      return r.status === "duplicate" ? "duplicate" : "live";
    } finally {
      await f.cleanup();
    }
  } catch (e) {
    if (e instanceof HeicUnsupportedError || e instanceof MediaMismatchError) {
      await mark("failed", e.userMessage);
      await finishBatch(row.collectionId, row.chatId);
      return "failed";
    }
    const msg = (e as Error).message;
    if (row.attempts >= MAX_ATTEMPTS) {
      await mark("failed", `Не удалось сохранить файл: ${msg}`);
      await finishBatch(row.collectionId, row.chatId);
      return "failed";
    }
    await db().update(S()).set({ state: "queued" }).where(eq(S().id, id));
    throw e;
  }
}

/** The old studio flow keeps working: fresh materials become the pending assets of the chat (format keyboard of the studio). */
async function appendPendingAsset(chatId: string | null, assetId: string) {
  if (!chatId) return;
  const t = schema.telegramSessions;
  await db().update(t).set({ pendingAssetIds: sql`${t.pendingAssetIds} || ${JSON.stringify([assetId])}::jsonb`, updatedAt: new Date() }).where(eq(t.chatId, chatId));
}

export async function runTgFetchJob(d: { sourceFileId?: string; collectionId?: string }) {
  if (d.sourceFileId) return processSourceFile(d.sourceFileId);
  if (d.collectionId) {
    const [c] = await db().select({ chatId: schema.materialCollections.chatId }).from(schema.materialCollections).where(eq(schema.materialCollections.id, d.collectionId));
    await finishBatch(d.collectionId, c?.chatId ?? null);
  }
}
export { batchKeyboard, BATCH_PROMPT };

/**
 * Files that failed earlier (HEIC the server could not open, a fetch that gave up) go back to the queue: same row, attempts from zero,
 * the reason cleared. Only rows that still have a Telegram `file_id`. Returns how many were queued.
 */
export async function retryFailedSources(opts: { before?: Date; chatId?: string } = {}): Promise<number> {
  const conds = [eq(S().state, "failed"), sql`${S().fileId} is not null`];
  if (opts.before) conds.push(lt(S().lastSeenAt, opts.before));
  if (opts.chatId) conds.push(eq(S().chatId, opts.chatId));
  const rows = await db().update(S()).set({ state: "queued", attempts: 0, skipReason: null, lastSeenAt: new Date() }).where(and(...conds)).returning({ id: S().id });
  for (const r of rows) await enqueue(Q.tgFetch, { sourceFileId: r.id }).catch(() => undefined);
  return rows.length;
}

const RETRY_ONCE_KEY = "pool.retry_failed_heic_2026_12_05";
/** Once per install: the files that failed before the HEIC fix are fetched again (the settings row remembers it ran). */
export async function retryFailedOnce(): Promise<number> {
  const t = schema.settings;
  const done = await db().insert(t).values({ key: RETRY_ONCE_KEY, business: null, value: { at: new Date().toISOString() } }).onConflictDoNothing().returning({ id: t.id });
  if (!done.length) return 0;
  return retryFailedSources({ before: new Date() });
}
