import { and, desc, eq, isNull, like, notInArray, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { libraryMaterial } from "./published-import";

export type MaterialPhoto = { assetId: string; thumb: string; src: string; createdAt: string; description: string | null; name?: string };
export type MaterialPhotoRow = { m: typeof schema.materialItems.$inferSelect; a: typeof schema.assets.$inferSelect };

/** Photos of the library of ONE business plus «Общее» (never the other brand's), newest first. The one query of the realise screen and the slide photo picker. */
export async function businessPhotoRows(business: string, limit = 600): Promise<MaterialPhotoRow[]> {
  const M = schema.materialItems, A = schema.assets;
  return db().select({ m: M, a: A }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(isNull(M.deletedAt), isNull(A.deletedAt), libraryMaterial(), like(A.storageKey, "pool/%"), notInArray(M.state, ["trashed", "archived"]), eq(A.kind, "image"), or(isNull(M.business), eq(M.business, business as never))))
    .orderBy(desc(M.createdAt)).limit(limit);
}

export const toMaterialPhoto = ({ m, a }: MaterialPhotoRow): MaterialPhoto => ({ assetId: a.id, thumb: `/api/pool/${m.id}/thumb`, src: `/api/pool/${m.id}/preview`, createdAt: m.createdAt.toISOString(), description: a.description ?? m.description ?? null, name: m.title || a.originalName || undefined });
