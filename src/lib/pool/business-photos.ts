import { and, desc, eq, isNull, like, notInArray, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { libraryMaterial } from "./published-import";

/**
 * `at` — the day the photo is listed under: the capture date, else the upload date. Round 7: «Новый пост» said 23 photos for «10 декабря»
 * (upload date) while «Фото и видео» said 13 (capture date, its default «По дате съёмки») — both now group by the same date (`photoDateOf`).
 */
export type MaterialPhoto = { assetId: string; thumb: string; src: string; createdAt: string; at?: string; capturedAt?: string | null; description: string | null; name?: string };

/** The date a photo is grouped and sorted by everywhere a photo is picked — the same as the default of «Фото и видео» (pool/query.ts `dateOf`). */
export const photoDateOf = (m: { capturedAt?: Date | null; createdAt: Date }): Date => m.capturedAt ?? m.createdAt;
export type MaterialPhotoRow = { m: typeof schema.materialItems.$inferSelect; a: typeof schema.assets.$inferSelect };

/** Photos of the library of ONE business plus «Общее» (never the other brand's), newest first by `photoDateOf` (capture date, else upload). The one query of the realise screen and the slide photo picker. */
export async function businessPhotoRows(business: string, limit = 600): Promise<MaterialPhotoRow[]> {
  const M = schema.materialItems, A = schema.assets;
  return db().select({ m: M, a: A }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(isNull(M.deletedAt), isNull(A.deletedAt), libraryMaterial(), like(A.storageKey, "pool/%"), notInArray(M.state, ["trashed", "archived"]), eq(A.kind, "image"), or(isNull(M.business), eq(M.business, business as never))))
    .orderBy(desc(sql`coalesce(${M.capturedAt}, ${M.createdAt})`), desc(M.id)).limit(limit);
}

export const toMaterialPhoto = ({ m, a }: MaterialPhotoRow): MaterialPhoto => ({
  assetId: a.id, thumb: `/api/pool/${m.id}/thumb`, src: `/api/pool/${m.id}/preview`, createdAt: m.createdAt.toISOString(),
  at: photoDateOf(m).toISOString(), capturedAt: m.capturedAt?.toISOString() ?? null, description: a.description ?? m.description ?? null, name: m.title || a.originalName || undefined,
});
