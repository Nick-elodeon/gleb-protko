/**
 * Where a material is used (`material_usages`, 06 C1; M1-6). Written by `createPost` (role `source`) and when a slide background is set
 * (`slide_bg`); `published_at` when the post goes out; `uses_count` / `last_used_at` of the material are kept in the SAME transaction.
 * Backfill for posts that existed before: {@link backfillMaterialUsages} (idempotent, runs once at worker start).
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { UsageRole } from "../db/schema/pool";
import type { Tx } from "../mutate";

type Q = Tx | ReturnType<typeof db>;

/** Recount the denormalised fields of materials from their usages. */
export async function recountUsage(q: Q, materialIds: string[]): Promise<void> {
  if (!materialIds.length) return;
  await q.execute(sql`
    update material_items m set
      uses_count = coalesce(u.n, 0),
      last_used_at = u.last_at
    from (
      select m2.id, (select count(distinct coalesce(post_id::text, ad_object_id::text, id::text)) from material_usages where material_id = m2.id) as n,
             (select max(coalesce(published_at, created_at)) from material_usages where material_id = m2.id) as last_at
      from material_items m2 where m2.id in (${sql.join(materialIds.map((i) => sql`${i}::uuid`), sql`, `)})
    ) u where m.id = u.id`);
}

/** Record that a post uses these assets (only assets that are pool materials leave a trace; others are ignored). Idempotent. */
export async function recordPostUsage(q: Q, postId: string, assetIds: string[], role: UsageRole = "source", slideIndex: number | null = null): Promise<string[]> {
  const ids = [...new Set(assetIds.filter(Boolean))];
  if (!ids.length) return [];
  const mats = await q.select({ id: schema.materialItems.id, assetId: schema.materialItems.assetId }).from(schema.materialItems)
    .where(and(inArray(schema.materialItems.assetId, ids), isNull(schema.materialItems.deletedAt)));
  if (!mats.length) return [];
  await q.insert(schema.materialUsages).values(mats.map((m) => ({ materialId: m.id, assetId: m.assetId, postId, role, slideIndex }))).onConflictDoNothing();
  await recountUsage(q, mats.map((m) => m.id));
  return mats.map((m) => m.id);
}

/** A slide's background changed: the old one stops being used by that slide, the new one is recorded. */
export async function replaceSlideBackground(q: Q, postId: string, slideIndex: number, assetId: string | null): Promise<void> {
  const old = await q.select({ materialId: schema.materialUsages.materialId }).from(schema.materialUsages)
    .where(and(eq(schema.materialUsages.postId, postId), eq(schema.materialUsages.role, "slide_bg"), eq(schema.materialUsages.slideIndex, slideIndex)));
  if (old.length) {
    await q.delete(schema.materialUsages).where(and(eq(schema.materialUsages.postId, postId), eq(schema.materialUsages.role, "slide_bg"), eq(schema.materialUsages.slideIndex, slideIndex)));
    await recountUsage(q, old.map((o) => o.materialId));
  }
  if (assetId) await recordPostUsage(q, postId, [assetId], "slide_bg", slideIndex);
}

/** The post went out: its usages get `published_at` (feeds «последний раз использовано»). */
export async function markPostPublished(postId: string, at = new Date()): Promise<void> {
  const rows = await db().update(schema.materialUsages).set({ publishedAt: at })
    .where(and(eq(schema.materialUsages.postId, postId), isNull(schema.materialUsages.publishedAt))).returning({ m: schema.materialUsages.materialId });
  if (rows.length) await recountUsage(db(), [...new Set(rows.map((r) => r.m))]);
}

/** Posts made before `material_usages` existed: their source assets and frames become usages. Idempotent; returns the number of new rows. */
export async function backfillMaterialUsages(): Promise<number> {
  const posts = await db().select({ id: schema.posts.id, src: schema.posts.sourceAssetIds, frames: schema.posts.frames, status: schema.posts.status, publishedAt: schema.posts.publishedAt })
    .from(schema.posts);
  let n = 0;
  const touched = new Set<string>();
  for (const p of posts) {
    const ids = new Set<string>(p.src ?? []);
    const frameIds = new Set<string>(((p.frames ?? []) as { assetId?: string | null }[]).map((f) => f.assetId ?? "").filter(Boolean));
    const add = async (assetIds: string[], role: UsageRole) => {
      if (!assetIds.length) return;
      const mats = await db().select({ id: schema.materialItems.id, assetId: schema.materialItems.assetId }).from(schema.materialItems).where(inArray(schema.materialItems.assetId, assetIds));
      if (!mats.length) return;
      const rows = await db().insert(schema.materialUsages).values(mats.map((m) => ({ materialId: m.id, assetId: m.assetId, postId: p.id, role, publishedAt: p.status === "published" ? p.publishedAt ?? null : null })))
        .onConflictDoNothing().returning({ id: schema.materialUsages.id, m: schema.materialUsages.materialId });
      n += rows.length;
      for (const r of rows) touched.add(r.m);
    };
    await add([...ids], "source");
    await add([...frameIds].filter((x) => !ids.has(x)), "cover");
  }
  if (touched.size) await recountUsage(db(), [...touched]);
  return n;
}
