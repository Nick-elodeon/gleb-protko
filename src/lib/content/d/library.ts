/**
 * Library of posts (SOCIAL-ASSIST-PORT F16): list with filters and search, favourites (per person), tags (per business, up to
 * 100), bulk organise (tag / untag / favourite / delete drafts), «лучшие» of a brand, links post ↔ assets ↔ idea.
 * Statuses are the posts' own (`posts.status`), the same words as in the calendar and «Решения».
 */
import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { LIBRARY_TAG_LIMIT } from "@/lib/db/schema/content-foundation";
import type { Session } from "@/lib/auth";
import { UserError, NotFound } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { assertContent, assertScope } from "./access";
import { normalizeTagName } from "./pure";

type Post = typeof schema.posts.$inferSelect;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BULK_LIMIT = 100;
export const DELETABLE = ["draft", "rejected", "failed"] as const;

// ------------------------------------------------------------------ tags

export async function listTags(s: Session, businesses?: Business[]) {
  const biz = (businesses ?? s.businesses).filter((b) => s.businesses.includes(b));
  if (!biz.length) return [];
  const rows = await db().select({ id: schema.libraryTags.id, business: schema.libraryTags.business, name: schema.libraryTags.name, color: schema.libraryTags.color, n: sql<number>`(select count(*)::int from post_tags pt where pt.tag_id = ${schema.libraryTags.id})` })
    .from(schema.libraryTags).where(inArray(schema.libraryTags.business, biz)).orderBy(sql`lower(${schema.libraryTags.name})`);
  return rows;
}

export async function createTag(s: Session, business: Business, rawName: string, color?: string | null) {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const name = normalizeTagName(rawName);
  if (!name) throw new UserError("Название тега: от 1 до 40 символов.");
  const [existing] = await db().select().from(schema.libraryTags).where(and(eq(schema.libraryTags.business, business), sql`lower(${schema.libraryTags.name}) = ${name.toLowerCase()}`));
  if (existing) return { tag: existing, created: false as const };
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.libraryTags).where(eq(schema.libraryTags.business, business));
  if (n >= LIBRARY_TAG_LIMIT) throw new UserError(`Тегов уже ${LIBRARY_TAG_LIMIT}: это предел. Удалите ненужные.`, 409);
  const [tag] = await db().insert(schema.libraryTags).values({ business, name, color: color && /^#[0-9a-f]{6}$/i.test(color) ? color : null, createdBy: s.userId }).onConflictDoNothing().returning();
  if (!tag) {
    const [again] = await db().select().from(schema.libraryTags).where(and(eq(schema.libraryTags.business, business), sql`lower(${schema.libraryTags.name}) = ${name.toLowerCase()}`));
    return { tag: again, created: false as const };
  }
  return { tag, created: true as const };
}

async function tagOf(s: Session, id: string) {
  if (!UUID.test(id)) throw new NotFound("Тег не найден.");
  const [t] = await db().select().from(schema.libraryTags).where(eq(schema.libraryTags.id, id));
  if (!t || !s.businesses.includes(t.business)) throw new NotFound("Тег не найден.");
  return t;
}

export async function renameTag(s: Session, id: string, rawName: string) {
  const t = await tagOf(s, id);
  assertContent(s, "content.write", t.business);
  const name = normalizeTagName(rawName);
  if (!name) throw new UserError("Название тега: от 1 до 40 символов.");
  const [clash] = await db().select({ id: schema.libraryTags.id }).from(schema.libraryTags).where(and(eq(schema.libraryTags.business, t.business), sql`lower(${schema.libraryTags.name}) = ${name.toLowerCase()}`, sql`${schema.libraryTags.id} <> ${id}`));
  if (clash) throw new UserError("Тег с таким названием уже есть.", 409);
  const [row] = await db().update(schema.libraryTags).set({ name }).where(eq(schema.libraryTags.id, id)).returning();
  return row;
}

export async function deleteTag(s: Session, id: string) {
  const t = await tagOf(s, id);
  assertContent(s, "content.write", t.business);
  await withTx(async (tx) => {
    await tx.delete(schema.postTags).where(eq(schema.postTags.tagId, id));
    await tx.delete(schema.libraryTags).where(eq(schema.libraryTags.id, id));
  });
}

// ------------------------------------------------------------------ bulk organise

export type OrganizeOp =
  | { op: "favorite" } | { op: "unfavorite" }
  | { op: "addTag"; tagId: string } | { op: "removeTag"; tagId: string }
  | { op: "delete" };

/** Posts the person may change: in their businesses, with `content.write`. A foreign or missing id fails the whole request (no oracle). */
async function writablePosts(s: Session, ids: string[]): Promise<Post[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new UserError("Выберите хотя бы один пост.");
  if (unique.length > BULK_LIMIT) throw new UserError(`За один раз можно изменить не больше ${BULK_LIMIT} постов.`);
  if (unique.some((i) => !UUID.test(i))) throw new NotFound("Пост не найден.");
  const rows = await db().select().from(schema.posts).where(inArray(schema.posts.id, unique));
  if (rows.length !== unique.length || rows.some((p) => !s.businesses.includes(p.business))) throw new NotFound("Пост не найден.");
  for (const b of new Set(rows.map((p) => p.business))) assertContent(s, "content.write", b);
  return rows;
}

export async function organize(s: Session, postIds: string[], o: OrganizeOp): Promise<{ changed: number; skipped: number; note?: string }> {
  if (o.op === "favorite" || o.op === "unfavorite") {
    // A favourite is a personal bookmark: reading rights are enough, but the post must be one the person may see.
    const ids = [...new Set(postIds)];
    if (!ids.length || ids.some((i) => !UUID.test(i))) throw new NotFound("Пост не найден.");
    const rows = await db().select({ id: schema.posts.id, business: schema.posts.business }).from(schema.posts).where(inArray(schema.posts.id, ids));
    if (rows.length !== ids.length || rows.some((p) => !s.businesses.includes(p.business))) throw new NotFound("Пост не найден.");
    if (o.op === "favorite") await db().insert(schema.postFavorites).values(ids.map((postId) => ({ postId, userId: s.userId }))).onConflictDoNothing();
    else await db().delete(schema.postFavorites).where(and(eq(schema.postFavorites.userId, s.userId), inArray(schema.postFavorites.postId, ids)));
    return { changed: ids.length, skipped: 0 };
  }
  const posts = await writablePosts(s, postIds);
  if (o.op === "addTag" || o.op === "removeTag") {
    const tag = await tagOf(s, o.tagId);
    const ok = posts.filter((p) => p.business === tag.business), skipped = posts.length - ok.length;
    if (!ok.length) throw new UserError("Этот тег относится к другому бизнесу: к выбранным постам его добавить нельзя.", 409);
    if (o.op === "addTag") await db().insert(schema.postTags).values(ok.map((p) => ({ postId: p.id, tagId: tag.id }))).onConflictDoNothing();
    else await db().delete(schema.postTags).where(and(eq(schema.postTags.tagId, tag.id), inArray(schema.postTags.postId, ok.map((p) => p.id))));
    return { changed: ok.length, skipped, note: skipped ? "Часть постов другого бизнеса пропущена." : undefined };
  }
  // delete: drafts, rejected and failed posts that were never published
  // review-5b: a «failed» post may still be out on another network (published, or an unknown outcome to reconcile): keep it.
  const live = posts.length ? await db().selectDistinct({ postId: schema.publicationDeliveries.postId }).from(schema.publicationDeliveries)
    .where(and(inArray(schema.publicationDeliveries.postId, posts.map((p) => p.id)), inArray(schema.publicationDeliveries.status, ["published", "unknown", "preparing", "media_ready", "submitting"]))) : [];
  const out = new Set(live.map((r) => r.postId));
  const deletable = posts.filter((p) => (DELETABLE as readonly string[]).includes(p.status) && !p.igMediaIds?.length && !out.has(p.id));
  const skipped = posts.length - deletable.length;
  if (!deletable.length) throw new UserError("Удалять можно только черновики, отклонённые и неудавшиеся посты: у выбранных другой статус.", 409);
  const ids = deletable.map((p) => p.id);
  await withTx(async (tx) => {
    await tx.delete(schema.postTags).where(inArray(schema.postTags.postId, ids));
    await tx.delete(schema.postFavorites).where(inArray(schema.postFavorites.postId, ids));
    await tx.delete(schema.postEvents).where(inArray(schema.postEvents.postId, ids));
    await tx.delete(schema.postVersions).where(inArray(schema.postVersions.postId, ids));
    await tx.update(schema.contentIdeas).set({ postId: null, status: "planned", used: false, updatedAt: new Date() }).where(inArray(schema.contentIdeas.postId, ids));
    await tx.delete(schema.posts).where(inArray(schema.posts.id, ids));
    for (const p of deletable) await mutate(tx, { entityType: "post", entityId: p.id, action: "delete", actor: userActor(s.userId), changes: { status: [p.status, null] } });
  });
  return { changed: ids.length, skipped, note: skipped ? "Опубликованные, запланированные и ждущие согласования посты не удаляются." : undefined };
}

// ------------------------------------------------------------------ list

export type LibraryFilter = {
  businesses?: Business[]; statuses?: string[]; formats?: string[]; tagIds?: string[]; favorite?: boolean; q?: string; assetId?: string;
  pillar?: string; from?: Date; to?: Date; sort?: "new" | "date"; limit?: number; offset?: number;
};

export type LibraryItem = {
  post: Post; tagIds: string[]; favorite: boolean; thumbAssetId: string | null; assetCount: number; ideaTitle: string | null;
  insights: { views: number; reach: number; saves: number; shares: number } | null;
};

export async function libraryList(s: Session, f: LibraryFilter = {}): Promise<{ items: LibraryItem[]; total: number; counts: Record<string, number> }> {
  const biz = (f.businesses ?? s.businesses).filter((b) => s.businesses.includes(b));
  if (!biz.length) return { items: [], total: 0, counts: {} };
  const P = schema.posts;
  const cond = [inArray(P.business, biz)];
  if (f.statuses?.length) cond.push(inArray(P.status, f.statuses as Post["status"][]));
  if (f.formats?.length) cond.push(inArray(P.format, f.formats as Post["format"][]));
  if (f.pillar) cond.push(eq(P.pillar, f.pillar as never));
  if (f.from) cond.push(gte(P.createdAt, f.from));
  if (f.to) cond.push(lt(P.createdAt, f.to));
  if (f.q?.trim()) { const q = `%${f.q.trim().replace(/[%_\\]/g, "")}%`; cond.push(or(sql`${P.caption} ilike ${q}`, sql`${P.brief} ilike ${q}`)!); }
  if (f.assetId && UUID.test(f.assetId)) cond.push(sql`(${P.sourceAssetIds} @> ${JSON.stringify([f.assetId])}::jsonb or ${P.outputAssetIds} @> ${JSON.stringify([f.assetId])}::jsonb or ${P.coverAssetId} = ${f.assetId})`);
  if (f.tagIds?.length) cond.push(sql`exists (select 1 from post_tags pt where pt.post_id = ${P.id} and pt.tag_id in (${sql.join(f.tagIds.filter((t) => UUID.test(t)).map((t) => sql`${t}::uuid`), sql`, `)}))`);
  if (f.favorite) cond.push(sql`exists (select 1 from post_favorites pf where pf.post_id = ${P.id} and pf.user_id = ${s.userId})`);
  const where = and(...cond);
  const [{ total }] = await db().select({ total: sql<number>`count(*)::int` }).from(P).where(where);
  const countRows = await db().select({ status: P.status, n: sql<number>`count(*)::int` }).from(P).where(and(inArray(P.business, biz))).groupBy(P.status);
  const rows = await db().select().from(P).where(where)
    .orderBy(f.sort === "date" ? sql`coalesce(${P.scheduledAt}, ${P.publishedAt}, ${P.createdAt}) desc` : desc(P.createdAt)).limit(Math.min(f.limit ?? 48, 100)).offset(f.offset ?? 0);
  const ids = rows.map((r) => r.id);
  const tagRows = ids.length ? await db().select().from(schema.postTags).where(inArray(schema.postTags.postId, ids)) : [];
  const favRows = ids.length ? await db().select({ postId: schema.postFavorites.postId }).from(schema.postFavorites).where(and(eq(schema.postFavorites.userId, s.userId), inArray(schema.postFavorites.postId, ids))) : [];
  const ideaRows = ids.length ? await db().select({ postId: schema.contentIdeas.postId, title: schema.contentIdeas.title }).from(schema.contentIdeas).where(inArray(schema.contentIdeas.postId, ids)) : [];
  const insRows = ids.length ? await db().select().from(schema.mediaInsights).where(and(inArray(schema.mediaInsights.postId, ids), eq(schema.mediaInsights.channel, "instagram"))) : [];
  const thumbIds = rows.map((r) => r.coverAssetId ?? r.outputAssetIds?.[0] ?? r.sourceAssetIds?.[0]).filter((x): x is string => Boolean(x));
  const assets = thumbIds.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey, kind: schema.assets.kind, vis: schema.assets.visibility }).from(schema.assets).where(inArray(schema.assets.id, thumbIds)) : [];
  const items: LibraryItem[] = rows.map((p) => {
    const thumb = p.coverAssetId ?? p.outputAssetIds?.[0] ?? p.sourceAssetIds?.[0] ?? null;
    const a = assets.find((x) => x.id === thumb);
    const ins = insRows.find((i) => i.postId === p.id);
    return {
      post: p, tagIds: tagRows.filter((t) => t.postId === p.id).map((t) => t.tagId), favorite: favRows.some((f2) => f2.postId === p.id),
      thumbAssetId: a && a.kind === "image" && a.vis === "public" ? a.id : null, assetCount: new Set([...(p.sourceAssetIds ?? []), ...(p.outputAssetIds ?? [])]).size,
      ideaTitle: ideaRows.find((i) => i.postId === p.id)?.title ?? null,
      insights: ins ? { views: ins.views, reach: ins.reach, saves: ins.saves, shares: ins.shares } : null,
    };
  });
  return { items, total, counts: Object.fromEntries(countRows.map((c) => [c.status, c.n])) };
}

/** Key of the public file of an asset (for `<img src="/api/files/…">`). */
export async function thumbKeys(ids: string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const rows = await db().select({ id: schema.assets.id, key: schema.assets.storageKey }).from(schema.assets).where(and(inArray(schema.assets.id, ids), eq(schema.assets.visibility, "public")));
  return Object.fromEntries(rows.map((r) => [r.id, r.key]));
}

// ------------------------------------------------------------------ the best

export type BestPost = { id: string; business: Business; format: Post["format"]; brief: string; caption: string; score: number | null; reason: string; thumbAssetId: string | null };

/**
 * «Лучшие» of a brand: published posts ranked by saves, shares and comments per reach (reach ≥ 50, otherwise the number is noise);
 * without insights — the approved/published ones, newest first. The brief is what «Повторить удачное» starts a new draft from.
 */
export async function bestPosts(s: Session, business: Business, limit = 6): Promise<BestPost[]> {
  assertScope(s, business);
  const P = schema.posts;
  const rows = await db().select({ p: P, i: schema.mediaInsights }).from(P).leftJoin(schema.mediaInsights, and(eq(schema.mediaInsights.postId, P.id), eq(schema.mediaInsights.channel, "instagram")))
    .where(and(eq(P.business, business), inArray(P.status, ["approved", "scheduled", "publishing", "published"]))).orderBy(desc(P.updatedAt)).limit(120);
  const seen = new Set<string>();
  const scored = rows.map(({ p, i }) => {
    const reach = i?.reach ?? 0;
    const score = i && reach >= 50 ? Math.round(((i.saves * 3 + i.shares * 3 + i.comments * 2 + i.likes) / reach) * 1000) / 10 : null;
    return { p, score, reach, i };
  }).filter((r) => (r.p.brief ?? "").trim().length >= 5 && !seen.has(r.p.brief.trim()) && seen.add(r.p.brief.trim()));
  scored.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.p.updatedAt.getTime() - a.p.updatedAt.getTime());
  return scored.slice(0, limit).map(({ p, score, i }) => ({
    id: p.id, business: p.business, format: p.format, brief: p.brief.trim().slice(0, 600), caption: p.caption.slice(0, 160), score,
    reason: score !== null ? `Сохранения, репосты и комментарии: ${score} на 100 охвата` : i ? "Мало охвата для оценки" : "Утверждён или опубликован",
    thumbAssetId: p.coverAssetId ?? p.outputAssetIds?.[0] ?? null,
  }));
}
