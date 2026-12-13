/**
 * Library of posts (SOCIAL-ASSIST-PORT F16): list with filters and search, favourites (per person), tags (per business, up to
 * 100), bulk organise (tag / untag / favourite / delete drafts), «лучшие» of a brand, links post ↔ assets ↔ idea.
 * Statuses are the posts' own (`posts.status`), the same words as in the calendar and «Решения».
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, not, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { LIBRARY_TAG_LIMIT } from "@/lib/db/schema/content-foundation";
import type { Session } from "@/lib/auth";
import { UserError, NotFound } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { assertContent, assertScope } from "./access";
import { normalizeTagName } from "./pure";
import { buildPercent, isDeletableStatus, slideCountOf, sortRows, type LibrarySort } from "./library-status";
import { isUrgent, shownStatus } from "./library-shown";
import { awaitingApprovalCond, openCardOfPost, openCardPostIds } from "@/lib/content/awaiting-approval";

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
  | { op: "delete" } | { op: "restore" }
  | { op: "archive" } | { op: "unarchive" };

/** A plan idea's link to a post, kept in the delete record so «Отменить» can restore it. */
type IdeaLink = { id: string; status: string; used: boolean };

/** Statuses of a delivery that mean the post is (or may be) out on a network: such a post is never deleted, only archived. */
const LIVE_DELIVERY = ["published", "unknown", "preparing", "media_ready", "submitting"] as const;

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

export async function organize(s: Session, postIds: string[], o: OrganizeOp): Promise<{ changed: number; skipped: number; note?: string; changedIds?: string[] }> {
  if (o.op === "favorite" || o.op === "unfavorite") {
    // A favourite is a personal bookmark: reading rights are enough, but the post must be one the person may see.
    const ids = [...new Set(postIds)];
    if (!ids.length || ids.some((i) => !UUID.test(i))) throw new NotFound("Пост не найден.");
    const rows = await db().select({ id: schema.posts.id, business: schema.posts.business }).from(schema.posts).where(inArray(schema.posts.id, ids));
    if (rows.length !== ids.length || rows.some((p) => !s.businesses.includes(p.business))) throw new NotFound("Пост не найден.");
    // only what really changes is reported: «Отменить» must not touch what was already so before
    const have = new Set((await db().select({ postId: schema.postFavorites.postId }).from(schema.postFavorites).where(and(eq(schema.postFavorites.userId, s.userId), inArray(schema.postFavorites.postId, ids)))).map((r) => r.postId));
    const changedIds = o.op === "favorite" ? ids.filter((i) => !have.has(i)) : ids.filter((i) => have.has(i));
    if (o.op === "favorite") { if (changedIds.length) await db().insert(schema.postFavorites).values(changedIds.map((postId) => ({ postId, userId: s.userId }))).onConflictDoNothing(); }
    else if (changedIds.length) await db().delete(schema.postFavorites).where(and(eq(schema.postFavorites.userId, s.userId), inArray(schema.postFavorites.postId, changedIds)));
    return { changed: changedIds.length, skipped: 0, changedIds };
  }
  const posts = await writablePosts(s, postIds);
  if (o.op === "addTag" || o.op === "removeTag") {
    const tag = await tagOf(s, o.tagId);
    const ok = posts.filter((p) => p.business === tag.business), skipped = posts.length - ok.length;
    if (!ok.length) throw new UserError("Этот тег относится к другому бизнесу: к выбранным постам его добавить нельзя.", 409);
    const have = new Set((await db().select({ postId: schema.postTags.postId }).from(schema.postTags).where(and(eq(schema.postTags.tagId, tag.id), inArray(schema.postTags.postId, ok.map((p) => p.id))))).map((r) => r.postId));
    const changedIds = o.op === "addTag" ? ok.map((p) => p.id).filter((i) => !have.has(i)) : ok.map((p) => p.id).filter((i) => have.has(i));
    if (o.op === "addTag") { if (changedIds.length) await db().insert(schema.postTags).values(changedIds.map((postId) => ({ postId, tagId: tag.id }))).onConflictDoNothing(); }
    else if (changedIds.length) await db().delete(schema.postTags).where(and(eq(schema.postTags.tagId, tag.id), inArray(schema.postTags.postId, changedIds)));
    return { changed: changedIds.length, skipped, changedIds, note: skipped ? "Часть постов другого бизнеса пропущена." : undefined };
  }
  // «В архив» (owner 13.12): any post, published too — it only leaves the Library list; «Вернуть из архива» brings it back.
  if (o.op === "archive" || o.op === "unarchive") {
    const ids = posts.filter((p) => !p.deletedAt && (o.op === "archive" ? !p.archivedAt : !!p.archivedAt)).map((p) => p.id);
    const at = o.op === "archive" ? new Date() : null;
    if (ids.length) await withTx(async (tx) => {
      await tx.update(schema.posts).set({ archivedAt: at }).where(inArray(schema.posts.id, ids));
      for (const id of ids) await mutate(tx, { entityType: "post", entityId: id, actor: userActor(s.userId), changes: { archivedAt: [o.op === "archive" ? null : "set", at ? at.toISOString() : null] } });
    });
    return { changed: ids.length, skipped: posts.length - ids.length, changedIds: ids };
  }
  // «Отменить» of a delete: the soft-deleted post comes back as it was (tags, favourites and versions were never touched);
  // the plan idea it was made from is linked again — from the link kept in the delete record — unless it was realised anew meanwhile.
  if (o.op === "restore") {
    const ids = posts.filter((p) => p.deletedAt).map((p) => p.id);
    const AL = schema.auditLog, I = schema.contentIdeas;
    if (ids.length) await withTx(async (tx) => {
      await tx.update(schema.posts).set({ deletedAt: null }).where(inArray(schema.posts.id, ids));
      for (const id of ids) {
        const [rec] = await tx.select({ changes: AL.changes }).from(AL).where(and(eq(AL.entityType, "post"), eq(AL.entityId, id), eq(AL.action, "delete"))).orderBy(desc(AL.createdAt)).limit(1);
        const links = ((rec?.changes as Record<string, [unknown, unknown]> | undefined)?.ideas?.[0] ?? []) as IdeaLink[];
        const relinked: string[] = [];
        for (const l of Array.isArray(links) ? links : []) {
          const [back] = await tx.update(I).set({ postId: id, status: l.status as never, used: l.used, updatedAt: new Date() }).where(and(eq(I.id, l.id), isNull(I.postId))).returning({ id: I.id });
          if (back) relinked.push(back.id);
        }
        await mutate(tx, { entityType: "post", entityId: id, actor: userActor(s.userId), changes: { deletedAt: ["set", null], ...(relinked.length ? { ideas: [null, relinked] } : {}) } });
      }
    });
    return { changed: ids.length, skipped: posts.length - ids.length, changedIds: ids };
  }
  // delete (soft, owner 13.12): drafts, rejected and failed posts that were never published; hidden from the Library, «Отменить» restores.
  // review-5b: a «failed» post may still be out on another network (published, or an unknown outcome to reconcile): keep it.
  // The materials (pool files, assets) are never touched.
  const live = posts.length ? await db().selectDistinct({ postId: schema.publicationDeliveries.postId }).from(schema.publicationDeliveries)
    .where(and(inArray(schema.publicationDeliveries.postId, posts.map((p) => p.id)), inArray(schema.publicationDeliveries.status, [...LIVE_DELIVERY]))) : [];
  const out = new Set(live.map((r) => r.postId));
  const deletable = posts.filter((p) => !p.deletedAt && (DELETABLE as readonly string[]).includes(p.status) && !p.igMediaIds?.length && !out.has(p.id));
  const skipped = posts.length - deletable.length;
  if (!deletable.length) throw new UserError("Удалять можно только черновики, отклонённые и неудавшиеся посты: у выбранных другой статус.", 409);
  const ids = deletable.map((p) => p.id);
  const at = new Date();
  const I = schema.contentIdeas;
  await withTx(async (tx) => {
    await tx.update(schema.posts).set({ deletedAt: at }).where(inArray(schema.posts.id, ids));
    // the plan idea goes back to «В плане» with «Реализовать»; its previous link is kept in the delete record for «Отменить»
    const ideas = await tx.select({ id: I.id, postId: I.postId, status: I.status, used: I.used }).from(I).where(inArray(I.postId, ids));
    if (ideas.length) await tx.update(I).set({ postId: null, status: "planned", used: false, updatedAt: at }).where(inArray(I.id, ideas.map((i) => i.id)));
    for (const p of deletable) {
      const mine: IdeaLink[] = ideas.filter((i) => i.postId === p.id).map((i) => ({ id: i.id, status: i.status, used: i.used }));
      await mutate(tx, { entityType: "post", entityId: p.id, action: "delete", actor: userActor(s.userId),
        changes: { status: [p.status, p.status], deletedAt: [null, at.toISOString()], ...(mine.length ? { ideas: [mine, null] } : {}) } });
    }
  });
  // a deleted post is never published: any queued publish job of it is cancelled (the publisher also skips deleted posts)
  const { cancelPublishJobs } = await import("@/lib/content/publish/deliveries");
  for (const id of ids) await cancelPublishJobs(id).catch(() => undefined);
  return { changed: ids.length, skipped, changedIds: ids, note: skipped ? "Опубликованные, запланированные и ждущие одобрения посты не удаляются." : undefined };
}

// ------------------------------------------------------------------ list

export type LibraryFilter = {
  businesses?: Business[]; statuses?: string[]; formats?: string[]; tagIds?: string[]; favorite?: boolean; q?: string; assetId?: string;
  pillar?: string; from?: Date; to?: Date; sort?: LibrarySort; limit?: number; offset?: number;
  /** true = only the archived posts («Архив»); otherwise the archived ones are hidden. Deleted posts are never listed. */
  archived?: boolean;
};

/** The video behind a Reels card: the rendered MP4 (post output or the linked montage export) and the montage project. */
export type LibraryVideo = { assetId: string | null; fileKey: string | null; durationSec: number | null; projectId: string | null };

export type LibraryItem = {
  post: Post; tagIds: string[]; favorite: boolean; thumbAssetId: string | null; assetCount: number; ideaTitle: string | null;
  insights: { views: number; reach: number; saves: number; shares: number } | null;
  /** What the card shows: the post's status corrected by its deliveries (the queue's own rule). */
  shown: string; deletable: boolean; hasOutput: boolean; progress: number | null;
  archived: boolean; video: LibraryVideo | null;
};

const D = () => schema.publicationDeliveries;
const dlCols = () => ({ postId: D().postId, channel: D().channel, status: D().status, scheduledAt: D().scheduledAt, createdAt: D().createdAt });
type DlRow = { postId: string; channel: string; status: string; scheduledAt: Date | null; createdAt: Date };
const groupDl = (rows: DlRow[]) => { const m = new Map<string, DlRow[]>(); for (const r of rows) (m.get(r.postId) ?? m.set(r.postId, []).get(r.postId)!).push(r); return m; };
const hasOut = (p: { out?: string[] | null; outputAssetIds?: string[] | null }) => ((p.out ?? p.outputAssetIds)?.length ?? 0) > 0;

/** Deliveries of the given posts (a page: at most 100 ids). */
async function deliveriesOf(postIds: string[]) {
  return postIds.length ? groupDl(await db().select(dlCols()).from(D()).where(and(inArray(D().postId, postIds), sql`${D().status} <> 'cancelled'`))) : new Map<string, DlRow[]>();
}

/** One word of the query must occur in the title (caption / cover headline), the request or the business: every word, as in SA `matchesQuery`. */
function wordCond(word: string) {
  const P = schema.posts;
  const q = `%${word.replace(/[%_\\]/g, "")}%`;
  return or(sql`${P.caption} ilike ${q}`, sql`${P.brief} ilike ${q}`, sql`(${P.composition}->'slides'->0->'copy'->>'headline') ilike ${q}`, sql`${P.business}::text ilike ${q}`)!;
}

/**
 * Round 3: a post that waits for approval (awaiting-approval.ts) is a to-do: it stays in the main list even when archived, so «Посты» shows
 * every post the calendar, the Queue and «Ждут меня» count — never fewer.
 */
const archivedScope = (archived: boolean) => {
  const P = schema.posts;
  return archived ? and(isNotNull(P.archivedAt), not(awaitingApprovalCond()))! : or(isNull(P.archivedAt), awaitingApprovalCond())!;
};

function filterCond(s: Session, f: LibraryFilter, biz: Business[]) {
  const P = schema.posts;
  const cond = [inArray(P.business, biz), isNull(P.deletedAt), archivedScope(!!f.archived)];
  if (f.formats?.length) cond.push(inArray(P.format, f.formats as Post["format"][]));
  if (f.pillar) cond.push(eq(P.pillar, f.pillar as never));
  if (f.from) cond.push(gte(P.createdAt, f.from));
  if (f.to) cond.push(lt(P.createdAt, f.to));
  for (const w of (f.q ?? "").split(/\s+/).filter(Boolean).slice(0, 8)) cond.push(wordCond(w));
  if (f.assetId && UUID.test(f.assetId)) cond.push(sql`(${P.sourceAssetIds} @> ${JSON.stringify([f.assetId])}::jsonb or ${P.outputAssetIds} @> ${JSON.stringify([f.assetId])}::jsonb or ${P.coverAssetId} = ${f.assetId})`);
  if (f.tagIds?.length) cond.push(sql`exists (select 1 from post_tags pt where pt.post_id = ${P.id} and pt.tag_id in (${sql.join(f.tagIds.filter((t) => UUID.test(t)).map((t) => sql`${t}::uuid`), sql`, `)}))`);
  if (f.favorite) cond.push(sql`exists (select 1 from post_favorites pf where pf.post_id = ${P.id} and pf.user_id = ${s.userId})`);
  return and(...cond)!;
}

/** The status a card works with: «ready» + an open approval card = «pending_approval» (one definition, awaiting-approval.ts). */
const withCard = (status: string, cardOpen: boolean) => (status === "ready" && cardOpen ? "pending_approval" : status);
/** What a card shows: a post that waits for approval says so whatever its deliveries say (one number on every screen). */
const shownOf = (status: string, has: boolean, dels: Parameters<typeof shownStatus>[2]) => (status === "pending_approval" ? status : shownStatus(status, has, dels));

/** Status chips over the whole scope: grouped in SQL, then corrected only for the posts that have deliveries. */
const sortShown = (status: string, has: boolean, dels: Parameters<typeof shownStatus>[2]) => status !== "pending_approval" && isUrgent(status, dels) ? "scheduled_due" : shownOf(status, has, dels);

async function statusCounts(biz: Business[], archived = false): Promise<Record<string, number>> {
  const P = schema.posts;
  const scope = and(inArray(P.business, biz), isNull(P.deletedAt), archivedScope(archived));
  const rows = await db().select({ status: P.status, has: sql<boolean>`jsonb_array_length(${P.outputAssetIds}) > 0`, n: sql<number>`count(*)::int` }).from(P).where(scope).groupBy(P.status, sql`jsonb_array_length(${P.outputAssetIds}) > 0`);
  const counts: Record<string, number> = {};
  for (const r of rows) { const k = shownStatus(r.status, r.has); counts[k] = (counts[k] ?? 0) + r.n; }
  // «Ждёт одобрения» (awaiting-approval.ts): a «ready» post whose approval card is open waits for approval, not «Готов»
  const [{ n: carded }] = await db().select({ n: sql<number>`count(*)::int` }).from(P).where(and(scope, eq(P.status, "ready"), openCardOfPost()));
  if (carded) { counts.ready = (counts.ready ?? carded) - carded; if (!counts.ready) delete counts.ready; counts.pending_approval = (counts.pending_approval ?? 0) + carded; }
  const withDl = await db().select({ id: P.id, status: P.status, out: P.outputAssetIds }).from(P)
    .where(and(scope, inArray(P.id, db().select({ id: D().postId }).from(D()).where(sql`${D().status} <> 'cancelled'`))));
  const dl = new Map<string, Awaited<ReturnType<typeof deliveriesOf>> extends Map<string, infer V> ? V : never>();
  for (let i = 0; i < withDl.length; i += 2000) for (const [k, v] of await deliveriesOf(withDl.slice(i, i + 2000).map((r) => r.id))) dl.set(k, v);
  const dlCards = await openCardPostIds(withDl.filter((r) => r.status === "ready").map((r) => r.id));
  for (const r0 of withDl) {
    const r = { ...r0, status: withCard(r0.status, dlCards.has(r0.id)) };
    const before = shownStatus(r.status, hasOut(r)), after = shownOf(r.status, hasOut(r), dl.get(r.id) ?? []);
    if (before !== after) { counts[before] = (counts[before] ?? 1) - 1; counts[after] = (counts[after] ?? 0) + 1; }
  }
  return counts;
}

/**
 * The list. Order, search words, filters and the page are done in SQL; the shown status (which needs deliveries) is computed for the page only.
 * Only a status filter or the «attention» order must know the shown status of every matching post, and then just the matching ones are read.
 */
export async function libraryList(s: Session, f: LibraryFilter = {}): Promise<{ items: LibraryItem[]; total: number; counts: Record<string, number> }> {
  const biz = (f.businesses ?? s.businesses).filter((b) => s.businesses.includes(b));
  if (!biz.length) return { items: [], total: 0, counts: {} };
  const P = schema.posts;
  const where = filterCond(s, f, biz);
  const sort = f.sort ?? "new";
  const offset = f.offset ?? 0, limit = Math.min(f.limit ?? 48, 100);
  const counts = await statusCounts(biz, !!f.archived);
  let pageIds: string[], total: number;
  let preDl: Map<string, DlRow[]> | null = null;
  if (f.statuses?.length || sort === "attention") {
    const light0 = await db().select({ id: P.id, status: P.status, out: P.outputAssetIds, createdAt: P.createdAt, updatedAt: P.updatedAt, scheduledAt: P.scheduledAt, publishedAt: P.publishedAt }).from(P).where(where);
    const lightCards = await openCardPostIds(light0.filter((r) => r.status === "ready").map((r) => r.id));
    const light = light0.map((r) => ({ ...r, status: withCard(r.status, lightCards.has(r.id)) }));
    preDl = groupDl(await db().select(dlCols()).from(D()).where(and(inArray(D().postId, db().select({ id: P.id }).from(P).where(where)), sql`${D().status} <> 'cancelled'`)));
    const wanted = f.statuses?.length ? new Set(f.statuses) : null;
    const rows = sortRows(light.map((r) => ({ ...r, shown: sortShown(r.status, hasOut(r), preDl!.get(r.id) ?? []), real: shownOf(r.status, hasOut(r), preDl!.get(r.id) ?? []), at: (r.updatedAt ?? r.createdAt).getTime(), scheduleAt: (r.scheduledAt ?? r.publishedAt ?? r.createdAt).getTime() })).filter((r) => !wanted || wanted.has(r.real)), sort);
    total = rows.length; pageIds = rows.slice(offset, offset + limit).map((r) => r.id);
  } else {
    const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(P).where(where);
    const order = sort === "old" ? [sql`${P.updatedAt} asc`, P.id] : sort === "date" ? [sql`coalesce(${P.scheduledAt}, ${P.publishedAt}, ${P.createdAt}) desc`, P.id] : [desc(P.updatedAt), P.id];
    pageIds = (await db().select({ id: P.id }).from(P).where(where).orderBy(...order).limit(limit).offset(offset)).map((r) => r.id);
    total = n;
  }
  const full = pageIds.length ? await db().select().from(P).where(inArray(P.id, pageIds)) : [];
  const byId = new Map(full.map((p) => [p.id, p]));
  const pageRows = pageIds.map((id) => byId.get(id)).filter((p): p is Post => !!p);
  const ids = pageRows.map((r) => r.id);
  const dl = await deliveriesOf(ids);
  const cards = await openCardPostIds(pageRows.filter((p) => p.status === "ready").map((p) => p.id));
  const tagRows = ids.length ? await db().select().from(schema.postTags).where(inArray(schema.postTags.postId, ids)) : [];
  const favRows = ids.length ? await db().select({ postId: schema.postFavorites.postId }).from(schema.postFavorites).where(and(eq(schema.postFavorites.userId, s.userId), inArray(schema.postFavorites.postId, ids))) : [];
  const ideaRows = ids.length ? await db().select({ postId: schema.contentIdeas.postId, title: schema.contentIdeas.title }).from(schema.contentIdeas).where(inArray(schema.contentIdeas.postId, ids)) : [];
  const insRows = ids.length ? await db().select().from(schema.mediaInsights).where(and(inArray(schema.mediaInsights.postId, ids), eq(schema.mediaInsights.channel, "instagram"))) : [];
  const thumbIds = pageRows.map((r) => r.coverAssetId ?? r.outputAssetIds?.[0] ?? r.sourceAssetIds?.[0]).filter((x): x is string => Boolean(x));
  const assets = thumbIds.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey, kind: schema.assets.kind, vis: schema.assets.visibility }).from(schema.assets).where(inArray(schema.assets.id, thumbIds)) : [];
  const progress = await buildProgress(pageRows.filter((p) => p.status === "generating").map((p) => p.id));
  const videos = await reelVideos(pageRows.filter((p) => p.format === "reel"));
  const items: LibraryItem[] = pageRows.map((p) => {
    const thumb = p.coverAssetId ?? p.outputAssetIds?.[0] ?? p.sourceAssetIds?.[0] ?? null;
    const a = assets.find((x) => x.id === thumb);
    const ins = insRows.find((i) => i.postId === p.id);
    const mine = dl.get(p.id) ?? [];
    return {
      post: p, tagIds: tagRows.filter((t) => t.postId === p.id).map((t) => t.tagId), favorite: favRows.some((f2) => f2.postId === p.id),
      thumbAssetId: a && a.kind === "image" && a.vis === "public" ? a.id : null, assetCount: slideCountOf(p),
      ideaTitle: ideaRows.find((i) => i.postId === p.id)?.title ?? null,
      insights: ins ? { views: ins.views, reach: ins.reach, saves: ins.saves, shares: ins.shares } : null,
      shown: shownOf(withCard(p.status, cards.has(p.id)), hasOut(p), mine), hasOutput: hasOut(p), progress: progress.get(p.id) ?? null,
      // the same rule the bulk delete applies on the server: a draft/rejected/failed post that is not out on a network
      deletable: isDeletableStatus(p.status) && !p.igMediaIds?.length && !mine.some((d) => (LIVE_DELIVERY as readonly string[]).includes(d.status)),
      archived: !!p.archivedAt, video: videos.get(p.id) ?? null,
    };
  });
  return { items, total, counts };
}

/** Reels cards: the video file (first video output, else the linked montage export) and the project to open in «Монтаж». */
async function reelVideos(posts: Post[]): Promise<Map<string, LibraryVideo>> {
  const out = new Map<string, LibraryVideo>();
  if (!posts.length) return out;
  const V = schema.videoProjects, A = schema.assets;
  const projects = await db().select({ id: V.id, postId: V.postId, exportAssetId: V.exportAssetId, durationSec: V.durationSec, updatedAt: V.updatedAt }).from(V)
    .where(and(inArray(V.postId, posts.map((p) => p.id)), isNull(V.deletedAt))).orderBy(desc(V.updatedAt));
  const assetIds = [...new Set([...posts.flatMap((p) => p.outputAssetIds ?? []), ...projects.map((p) => p.exportAssetId).filter((x): x is string => !!x)])];
  const assets = assetIds.length ? await db().select({ id: A.id, kind: A.kind, key: A.storageKey, vis: A.visibility, dur: A.durationSec }).from(A).where(and(inArray(A.id, assetIds), isNull(A.deletedAt))) : [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  for (const p of posts) {
    const proj = projects.find((x) => x.postId === p.id) ?? null;
    const a = (p.outputAssetIds ?? []).map((id) => byId.get(id)).find((x) => x?.kind === "video") ?? (proj?.exportAssetId ? byId.get(proj.exportAssetId) : undefined) ?? null;
    if (!a && !proj) continue;
    out.set(p.id, { assetId: a?.id ?? null, fileKey: a && a.vis === "public" ? a.key : null, durationSec: a?.dur ?? proj?.durationSec ?? null, projectId: proj?.id ?? null });
  }
  return out;
}

/** How far each building carousel is: the phases its events have reached (null = no event yet). */
export async function buildProgress(postIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!postIds.length) return out;
  const E = schema.postEvents;
  const rows = await db().select({ postId: E.postId, type: E.type }).from(E).where(and(inArray(E.postId, postIds), sql`${E.type} like 'carousel.%'`));
  const reached = new Map<string, string[]>();
  for (const r of rows) reached.set(r.postId, [...(reached.get(r.postId) ?? []), r.type.slice(9)]);
  for (const id of postIds) out.set(id, buildPercent(reached.get(id) ?? []));
  return out;
}

/** Live state of the cards that were building, for the page's poll. A post that is gone (deleted, not visible) is simply absent. */
export async function libraryProgress(s: Session, ids: string[]): Promise<Record<string, { status: string; shown: string; hasOutput: boolean; percent: number | null }>> {
  const unique = [...new Set(ids)].filter((i) => UUID.test(i)).slice(0, 100);
  if (!unique.length) return {};
  const P = schema.posts;
  const rows = await db().select({ id: P.id, status: P.status, business: P.business, out: P.outputAssetIds }).from(P).where(and(inArray(P.id, unique), isNull(P.deletedAt)));
  const mine = rows.filter((r) => s.businesses.includes(r.business));
  const dl = await deliveriesOf(mine.map((r) => r.id));
  const pr = await buildProgress(mine.filter((r) => r.status === "generating").map((r) => r.id));
  const cards = await openCardPostIds(mine.filter((r) => r.status === "ready").map((r) => r.id));
  return Object.fromEntries(mine.map((r) => [r.id, { status: r.status, shown: shownStatus(withCard(r.status, cards.has(r.id)), hasOut(r), dl.get(r.id) ?? []), hasOutput: hasOut(r), percent: pr.get(r.id) ?? null }]));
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
    .where(and(eq(P.business, business), inArray(P.status, ["approved", "scheduled", "publishing", "published"]), isNull(P.deletedAt), isNull(P.archivedAt))).orderBy(desc(P.updatedAt)).limit(120);
  const seen = new Set<string>();
  const scored = rows.map(({ p, i }) => {
    const reach = i?.reach ?? 0;
    const score = i && reach >= 50 ? Math.round(((i.saves * 3 + i.shares * 3 + i.comments * 2 + i.likes) / reach) * 1000) / 10 : null;
    return { p, score, reach, i };
  }).filter((r) => (r.p.brief ?? "").trim().length >= 5 && !seen.has(r.p.brief.trim()) && seen.add(r.p.brief.trim()));
  scored.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.p.updatedAt.getTime() - a.p.updatedAt.getTime());
  return scored.slice(0, limit).map(({ p, score, i }) => ({
    id: p.id, business: p.business, format: p.format, brief: p.brief.trim().slice(0, 600), caption: p.caption.slice(0, 160), score,
    reason: score !== null ? `Сохранения, репосты и комментарии: ${score} на 100 охвата` : i ? "Мало охвата для оценки" : "Одобрен или опубликован",
    thumbAssetId: p.coverAssetId ?? p.outputAssetIds?.[0] ?? null,
  }));
}
