/**
 * «Видео → ролик» из бота (03-spec §7.5 П5): пачка с видео, тишина 10 минут после последнего файла (её отмечает задача `pool`
 * воркера) → предложение `video.publish` (агент `video_edl`) в очереди монтажа (`video-editor/auto.ts`).
 *
 * Здесь только предложение: гейт пула (живое видео, без «особых данных» и возможных детей), чьё видео, пределы редактора (60 с, 100 МБ),
 * правила владельца, уровень функции, запись в `ai_proposals` с ключом `pool-video:<пачка>:<файл>`, чтобы одну пачку не предлагать дважды.
 * Сам монтаж, рендер и карточка «Опубликовать ролик?» — позже, в задаче `montage`. Ничего не публикуется без «Да».
 * Данные людей и здоровье сюда не попадают: в факты предложения идут только числа и id.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { proposeAction, lessonsFor } from "@/lib/ai/loop";
import { instagramState } from "@/lib/content/photo-post";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { t } from "@/i18n";
import { defaultBusinessFor } from "./collections";

const C = schema.materialCollections, I = schema.materialCollectionItems, M = schema.materialItems;

/** Не больше стольких роликов из одной пачки: остальные остаются в материалах для ручного монтажа. */
export const VIDEO_BATCH_MAX = 3;

export type PoolVideoResult = { proposalId: string | null; created: number; skipped: string | null };

/** Видео пачки, которые можно монтировать сами (порядок как в пачке). */
export async function poolVideosOf(collectionId: string): Promise<{ assetId: string; bytes: number; seconds: number | null; businesses: Business[] }[]> {
  const rows = await db().select({ m: M, a: schema.assets }).from(I).innerJoin(M, eq(M.id, I.materialId)).innerJoin(schema.assets, eq(schema.assets.id, M.assetId))
    .where(and(eq(I.collectionId, collectionId), isNull(M.deletedAt), isNull(schema.assets.deletedAt), eq(M.kind, "video")))
    .orderBy(asc(I.position), asc(I.createdAt));
  return rows
    .filter(({ m }) => (m.state === "inbox" || m.state === "ready") && m.ingestState === "done" && m.sourceState === "live" && !m.sensitive && !m.minorsPossible)
    .map(({ m, a }) => ({ assetId: a.id, bytes: a.bytes, seconds: a.durationSec ?? null, businesses: m.business ? [m.business] : [] }));
}

export async function proposeVideoFromPool(collectionId: string): Promise<PoolVideoResult> {
  const [c] = await db().select().from(C).where(eq(C.id, collectionId));
  if (!c) return { proposalId: null, created: 0, skipped: t("media.video.skipNone") };
  const videos = await poolVideosOf(collectionId);
  if (!videos.length) return { proposalId: null, created: 0, skipped: t("media.video.skipNone") };
  const businesses = [...new Set(videos.flatMap((v) => v.businesses))];
  // Чьё видео: ответ в боте → бизнес пачки; иначе единственный бизнес файлов; иначе настройка «по умолчанию». Не угадываем.
  const business: Business | null = c.business ?? (businesses.length === 1 ? businesses[0]! : null) ?? (await defaultBusinessFor(null));
  if (!business) return { proposalId: null, created: 0, skipped: t("media.video.skipWho") };

  const ig = await instagramState(business);
  const rules = (await lessonsFor("video_edl", business, "video.publish").catch(() => [])).map((r) => r.id);
  let first: string | null = null, created = 0, skipped: string | null = null;
  for (const v of videos.slice(0, VIDEO_BATCH_MAX)) {
    if (v.bytes > VIDEO_LIMITS.maxBytes) { skipped = t("media.video.skipTooBig", { max: Math.round(VIDEO_LIMITS.maxBytes / 1024 / 1024) }); continue; }
    if (v.seconds !== null && v.seconds > VIDEO_LIMITS.maxTotalSeconds + 0.05) { skipped = t("media.video.skipTooLong", { max: VIDEO_LIMITS.maxTotalSeconds }); continue; }
    const r = await proposeAction({
      agentKey: "video_edl", fn: "video.publish", business, subject: { type: "material_collection", id: collectionId }, source: "ai",
      facts: { videos: 1, seconds: v.seconds ? Math.round(v.seconds) : null, bytes: v.bytes, format: "reel", instagram: ig.connected, handle: ig.handle, origin: "bot" },
      payload: { kind: "video_from_pool", collectionId, assetId: v.assetId, origin: "bot", state: "queued" },
      why: t("media.video.why"), rulesApplied: rules, risk: "low", reversible: false, dedupeKey: `pool-video:${collectionId}:${v.assetId}`,
    });
    // Контур выключен (`ai.loop`): у этой очереди нет места для состояния, поэтому ролик не собираем и честно говорим об этом.
    if (!r.proposal) { skipped = r.reason; continue; }
    if (!r.created) { skipped = t("media.video.skipAlready"); continue; }
    // Правило владельца, выключенная функция, тень: предложение записано как отменённое или тень, ролика нет.
    if (r.status !== "pending") { skipped = r.reason ?? null; continue; }
    created++;
    first ??= r.proposal.id;
  }
  return { proposalId: first, created, skipped: created ? null : skipped };
}
