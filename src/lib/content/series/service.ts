/**
 * Series of posts (stage 2 «Повторять» / «Несколько дат», owner 13.12: «каждый пост нужно по отдельности смочь посмотреть, поправить»).
 * Every occurrence is its own post: a copy of the source post with its current version, scheduled at its day and time. Posts exist for the next
 * 60 days; the daily job `extendAllSeries` makes the next ones. Approving the series approves each made occurrence through `approvePost`
 * (rights, materials, stop-checks, lint — the same gates; the send-time re-check runs per delivery). An occurrence whose content was changed
 * waits for its own approval. Published (or publishing) occurrences are never touched by delete / retime.
 */
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Post } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { assertBiz } from "@/lib/auth/biz-guard";
import { UserError } from "@/lib/crm/errors";
import { approvePost, unschedulePost, reschedulePost, logEvent, RESCHEDULE_MIN_MS } from "@/lib/posts";
import { SCHEDULE_MIN_LEAD_MIN } from "@/lib/content/schedule-min";
import { postFingerprint } from "@/lib/approvals/registry";
import { ensurePostApproval } from "@/lib/approvals/posts";
import { cancelQueued, cancelPublishJobs } from "@/lib/content/publish/deliveries";
import {
  addDaysYmd, expandSeries, instantToWall, seriesProblem, wallToInstant, SERIES_TZ, SERIES_WINDOW_DAYS, type Occurrence, type SeriesProblem, type SeriesSpec,
} from "./rule";

export type SeriesRow = typeof schema.postSeries.$inferSelect;
export type SeriesScope = "one" | "following" | "all";

const PROBLEM_TEXT: Record<SeriesProblem, string> = {
  noDates: "Выберите хотя бы одну дату.",
  badDate: "Дата указана неверно.",
  badTime: "Время указано неверно.",
  untilBeforeStart: "«До» должно быть не раньше первой даты.",
  tooLong: "Повторять можно не дольше 6 месяцев.",
  tooMany: "Не больше 200 публикаций в одной серии.",
  noWeekdays: "Выберите дни недели.",
  badInterval: "Повторять можно каждую или каждую вторую неделю (день).",
};

export const specOfRow = (row: SeriesRow): SeriesSpec => row.mode === "dates"
  ? { mode: "dates", dates: row.dates, time: row.time, times: row.times, exdates: row.exdates }
  : { mode: "rule", rule: { freq: row.freq ?? "weekly", interval: row.interval, byWeekday: row.byWeekday, time: row.time, startDate: row.startDate, untilDate: row.untilDate }, exdates: row.exdates };

const LOCKED = ["publishing", "published"];
const LIVE_DELIVERY = ["published", "unknown", "preparing", "media_ready", "submitting"];

/**
 * A copy of a post at another moment (calendar «Копировать», series occurrences): the same content and current version, its own id, history,
 * approval and deliveries. Nothing about the original's publication is copied. Status: «Готов» with a render, else «Черновик».
 */
export async function copyPostRow(p: Post, at: Date, extra: { userId?: string | null; seriesId?: string | null; seriesDate?: string | null } = {}): Promise<string> {
  const [ver] = p.currentVersion ? await db().select().from(schema.postVersions).where(and(eq(schema.postVersions.postId, p.id), eq(schema.postVersions.version, p.currentVersion))) : [];
  const status = ["approved", "scheduled", "publishing", "published", "partial", "pending_approval", "ready", "failed"].includes(p.status) ? (p.outputAssetIds.length ? "ready" : "draft") : p.status === "generating" ? "draft" : p.status;
  const {
    id: _id, createdAt: _c, updatedAt: _u, publishedAt: _p, igMediaIds: _ig, igPermalink: _pl, telegramMessageId: _tm, approvedBy: _a, launchKey: _l, archivedAt: _ar, deletedAt: _d,
    ideaId: _i, error: _e, attempts: _at, seriesId: _s, seriesDate: _sd, ...rest
  } = p;
  void _id; void _c; void _u; void _p; void _ig; void _pl; void _tm; void _a; void _l; void _ar; void _d; void _i; void _e; void _at; void _s; void _sd;
  const [copy] = await db().insert(schema.posts).values({
    ...rest, status: status as never, scheduledAt: at, createdBy: extra.userId ?? p.createdBy, updatedAt: new Date(),
    seriesId: extra.seriesId ?? null, seriesDate: extra.seriesDate ?? null,
  } as never).onConflictDoNothing().returning({ id: schema.posts.id });
  if (!copy) return "";
  if (ver) {
    const { id: _vid, postId: _vp, createdAt: _vc, ...v } = ver;
    void _vid; void _vp; void _vc;
    await db().insert(schema.postVersions).values({ ...v, postId: copy.id } as never);
  }
  return copy.id;
}

async function userName(id: string | null): Promise<string> {
  if (!id) return "Серия";
  const [u] = await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, id));
  return u?.name || "Серия";
}

export type SeriesInput = {
  spec: SeriesSpec;
  channels?: string[];
  format?: "feed" | "story";
  /** «Одобрить и запланировать»: needs the approver's right; otherwise the posts are made and wait for approval. */
  approve: boolean;
  /** Story with a sticker (owner 13.12): set on the source before it is copied; null removes it. */
  storySticker?: { link?: string; note?: string } | null;
};
export type SeriesResult = { seriesId: string; total: number; created: number; approved: number; later: number; failed: { date: string; reason: string }[] };

const approverCheck = (s: Session, p: Post) => assertCan(s, "approval.decide", { type: "post", business: p.business, authorId: s.role === "owner" ? null : p.createdBy }, "Одобрять может владелец или руководитель с правом одобрения.");

/** «Когда выйдет → Повторять / Несколько дат»: the source post becomes the first occurrence; the others are made for the next 60 days. */
export async function createSeries(s: Session, postId: string, input: SeriesInput, now = new Date()): Promise<SeriesResult> {
  const [src0] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!src0 || src0.deletedAt) throw new UserError("Пост не найден.", 409);
  assertBiz(s, src0.business);
  assertCan(s, "content.write", { type: "post", business: src0.business }, "Нет права планировать посты.");
  if (input.approve) approverCheck(s, src0);
  if (src0.seriesId) throw new UserError("Этот пост уже часть серии. Измените серию из календаря («⋯ → Перенести / Удалить»).", 409);
  if (LOCKED.includes(src0.status)) throw new UserError("Пост уже вышел или выходит: повторить можно его копию.", 409);
  const problem = seriesProblem(input.spec);
  if (problem) throw new UserError(PROBLEM_TEXT[problem], 400);
  const all = expandSeries(input.spec);
  if (!all.length) throw new UserError(PROBLEM_TEXT.noDates, 400);
  const first = all[0];
  const firstAt = wallToInstant(first.date, first.time);
  if (firstAt.getTime() < now.getTime() + RESCHEDULE_MIN_MS) throw new UserError(`Первая публикация должна быть минимум через ${SCHEDULE_MIN_LEAD_MIN} минут от сейчас.`, 400);
  if (input.storySticker !== undefined) {
    if (input.storySticker && src0.format !== "story" && input.format !== "story") throw new UserError("Стикер бывает только у сторис.", 400);
    await db().update(schema.posts).set({ storySticker: input.storySticker, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  }
  if (["approved", "scheduled"].includes(src0.status)) await unschedulePost(postId, s.name || "web");

  const spec = input.spec;
  const last = all[all.length - 1];
  const [row] = await db().insert(schema.postSeries).values({
    business: src0.business, sourcePostId: postId, mode: spec.mode,
    freq: spec.mode === "rule" ? spec.rule.freq : null, interval: spec.mode === "rule" ? spec.rule.interval : 1, byWeekday: spec.mode === "rule" ? spec.rule.byWeekday : [],
    time: spec.mode === "rule" ? spec.rule.time : spec.time, tz: SERIES_TZ,
    startDate: spec.mode === "rule" ? spec.rule.startDate : first.date, untilDate: spec.mode === "rule" ? spec.rule.untilDate : last.date,
    dates: spec.mode === "dates" ? all.map((o) => o.date) : [], times: spec.mode === "dates" ? spec.times ?? {} : {}, exdates: spec.exdates ?? [],
    channels: input.channels ?? [], format: input.format ?? null, createdBy: s.userId,
  }).returning();
  await db().update(schema.posts).set({ seriesId: row.id, seriesDate: first.date, scheduledAt: firstAt, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  const actor = s.name || "web";
  if (input.approve) {
    try {
      await approvePost(postId, firstAt, actor, { channels: input.channels, format: input.format, userId: s.userId });
    } catch (e) {
      await db().update(schema.posts).set({ seriesId: null, seriesDate: null }).where(eq(schema.posts.id, postId));
      await db().delete(schema.postSeries).where(eq(schema.postSeries.id, row.id));
      throw e;
    }
    const [src] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    await db().update(schema.postSeries).set({ approvedBy: s.userId, approvedAt: new Date(), approvedHash: postFingerprint(src) }).where(eq(schema.postSeries.id, row.id));
  }
  await logEvent(postId, "series", `Серия ${row.id.slice(0, 8)}: ${all.length} публикац.`, actor);
  const made = await materializeSeries(row.id, now);
  return { seriesId: row.id, total: all.length, created: made.created + 1, approved: made.approved + (input.approve ? 1 : 0), later: made.later, failed: made.failed };
}

/** Makes the posts of the days within the window that do not exist yet (deleted ones count as existing: a removed day never comes back). */
export async function materializeSeries(seriesId: string, now = new Date()): Promise<{ created: number; approved: number; later: number; failed: { date: string; reason: string }[] }> {
  const [row] = await db().select().from(schema.postSeries).where(eq(schema.postSeries.id, seriesId));
  const out = { created: 0, approved: 0, later: 0, failed: [] as { date: string; reason: string }[] };
  if (!row || row.deletedAt || row.paused) return out;
  const [src] = await db().select().from(schema.posts).where(eq(schema.posts.id, row.sourcePostId));
  if (!src) return out;
  const have = new Set((await db().select({ d: schema.posts.seriesDate }).from(schema.posts).where(eq(schema.posts.seriesId, seriesId))).map((r) => r.d));
  const windowEnd = now.getTime() + SERIES_WINDOW_DAYS * 86_400_000;
  const earliest = now.getTime() + RESCHEDULE_MIN_MS;
  const actor = await userName(row.approvedBy);
  const srcHash = postFingerprint(src);
  for (const o of expandSeries(specOfRow(row))) {
    if (have.has(o.date)) continue;
    const at = wallToInstant(o.date, o.time, row.tz);
    if (at.getTime() < earliest) continue;
    if (at.getTime() > windowEnd) { out.later++; continue; }
    const id = await copyPostRow(src, at, { userId: row.createdBy, seriesId, seriesDate: o.date });
    if (!id) continue;
    out.created++;
    await logEvent(id, "series", `Серия ${seriesId.slice(0, 8)} · ${o.date} ${o.time}`, actor);
    if (row.approvedBy && row.approvedHash && row.approvedHash === srcHash) {
      try {
        await approvePost(id, at, actor, { channels: row.channels.length ? row.channels : undefined, format: row.format ?? undefined, userId: row.approvedBy });
        out.approved++;
      } catch (e) {
        out.failed.push({ date: o.date, reason: (e as Error).message.slice(0, 200) });
        await ensurePostApproval(id);
      }
    } else {
      const [p] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, id));
      if (p?.status === "ready") await ensurePostApproval(id);
    }
  }
  return out;
}

/** The daily job: every live series makes its next posts. */
export async function extendAllSeries(now = new Date()): Promise<{ series: number; created: number; approved: number; failed: number }> {
  const rows = await db().select({ id: schema.postSeries.id }).from(schema.postSeries).where(and(isNull(schema.postSeries.deletedAt), eq(schema.postSeries.paused, false), gte(schema.postSeries.untilDate, instantToWall(now).date)));
  const sum = { series: rows.length, created: 0, approved: 0, failed: 0 };
  for (const r of rows) {
    try {
      const m = await materializeSeries(r.id, now);
      sum.created += m.created; sum.approved += m.approved; sum.failed += m.failed.length;
    } catch (e) { console.error("[series] extend", r.id, e); }
  }
  return sum;
}

// ------------------------------------------------------------------ reading, scopes

export type SeriesItem = { id: string; date: string; at: string | null; status: string; locked: boolean; deleted: boolean };
export type SeriesInfo = {
  series: { id: string; mode: "rule" | "dates"; freq: string | null; interval: number; byWeekday: number[]; time: string; startDate: string; untilDate: string; approved: boolean };
  date: string; items: SeriesItem[];
  /** How many posts each choice changes: made posts that may change + days not made yet (they will not be made). */
  counts: Record<SeriesScope, number>;
};

/** The post and its series; the business is checked first, so a person of another business learns nothing about the post (403). */
async function seriesOfPost(s: Session, postId: string) {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new UserError("Пост не найден.", 409);
  assertBiz(s, post.business);
  if (!post.seriesId) throw new UserError("Этот пост не часть серии.", 409);
  const [row] = await db().select().from(schema.postSeries).where(eq(schema.postSeries.id, post.seriesId));
  if (!row) throw new UserError("Серия не найдена.", 409);
  return { post, row };
}

async function seriesPosts(seriesId: string) {
  return db().select().from(schema.posts).where(eq(schema.posts.seriesId, seriesId)).orderBy(asc(schema.posts.seriesDate));
}

async function liveDeliveryPosts(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await db().selectDistinct({ postId: schema.publicationDeliveries.postId }).from(schema.publicationDeliveries)
    .where(and(inArray(schema.publicationDeliveries.postId, ids), inArray(schema.publicationDeliveries.status, LIVE_DELIVERY as never)));
  return new Set(rows.map((r) => r.postId));
}

/** Made posts that a choice changes (published / publishing / out somewhere are never in the list). */
async function targetsOf(post: Post, row: SeriesRow, scope: SeriesScope): Promise<Post[]> {
  const list = (await seriesPosts(row.id)).filter((p) => !p.deletedAt && (scope === "all" || (scope === "one" ? p.id === post.id : (p.seriesDate ?? "") >= (post.seriesDate ?? ""))));
  const out = await liveDeliveryPosts(list.map((p) => p.id));
  return list.filter((p) => !LOCKED.includes(p.status) && !p.igMediaIds.length && !out.has(p.id));
}

/** Days of the series not made yet that a choice would cancel. */
async function futureDays(post: Post, row: SeriesRow, scope: SeriesScope): Promise<Occurrence[]> {
  if (scope === "one" || row.deletedAt) return [];
  const have = new Set((await seriesPosts(row.id)).map((p) => p.seriesDate));
  return expandSeries(specOfRow(row)).filter((o) => !have.has(o.date) && (scope === "all" || o.date >= (post.seriesDate ?? "")));
}

export async function seriesInfo(s: Session, postId: string): Promise<SeriesInfo> {
  const { post, row } = await seriesOfPost(s, postId);
  assertBiz(s, post.business);
  const posts = await seriesPosts(row.id);
  const out = await liveDeliveryPosts(posts.map((p) => p.id));
  const counts = {} as Record<SeriesScope, number>;
  for (const scope of ["one", "following", "all"] as const) counts[scope] = (await targetsOf(post, row, scope)).length + (await futureDays(post, row, scope)).length;
  return {
    series: { id: row.id, mode: row.mode, freq: row.freq, interval: row.interval, byWeekday: row.byWeekday, time: row.time, startDate: row.startDate, untilDate: row.untilDate, approved: !!row.approvedBy },
    date: post.seriesDate ?? "",
    items: posts.map((p) => ({ id: p.id, date: p.seriesDate ?? "", at: p.scheduledAt?.toISOString() ?? null, status: p.status, locked: LOCKED.includes(p.status) || out.has(p.id), deleted: !!p.deletedAt })),
    counts,
  };
}

/** «Удалить → Только эту / Эту и следующие / Всю серию»: soft delete (the Library «Отменить» restores a post as a draft); published ones stay. */
export async function deleteInSeries(s: Session, postId: string, scope: SeriesScope): Promise<{ removed: number; kept: number }> {
  const { post, row } = await seriesOfPost(s, postId);
  assertBiz(s, post.business);
  assertCan(s, "content.write", { type: "post", business: post.business }, "Нет права удалять посты.");
  const targets = await targetsOf(post, row, scope);
  const all = (await seriesPosts(row.id)).filter((p) => !p.deletedAt && (scope === "all" || (scope === "one" ? p.id === post.id : (p.seriesDate ?? "") >= (post.seriesDate ?? ""))));
  if (!targets.length && scope === "one") throw new UserError("Этот пост уже вышел или выходит: удалить его нельзя.", 409);
  for (const p of targets) {
    if (["approved", "scheduled"].includes(p.status)) { await cancelQueued(p.id, "Удалён из серии"); await cancelPublishJobs(p.id); }
    if (p.status !== "draft") await db().update(schema.posts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, p.id), sql`${schema.posts.status} not in ('publishing','published')`));
  }
  const ids = targets.map((p) => p.id);
  if (ids.length) {
    await db().update(schema.approvals).set({ status: "superseded", closedReason: "Пост удалён из серии", decidedAt: new Date(), decidedVia: "system" })
      .where(and(eq(schema.approvals.kind, "post.publish"), eq(schema.approvals.status, "pending"), inArray(schema.approvals.entityId, ids)));
    const { organize } = await import("@/lib/content/d/library");
    await organize(s, ids, { op: "delete" });
  }
  // the series itself: a removed day is never made again; «эту и следующие» ends the series the day before; «всю» ends it
  const date = post.seriesDate ?? row.startDate;
  const patch: Partial<SeriesRow> = { updatedAt: new Date() };
  if (scope === "one") patch.exdates = [...new Set([...row.exdates, date])];
  else if (scope === "all" || date <= row.startDate) patch.deletedAt = new Date();
  else { patch.untilDate = addDaysYmd(date, -1); if (row.mode === "dates") patch.dates = row.dates.filter((d) => d < date); }
  await db().update(schema.postSeries).set(patch).where(eq(schema.postSeries.id, row.id));
  await logEvent(postId, "series_delete", `${scope}: ${ids.length}`, s.name || "web");
  return { removed: ids.length, kept: all.length - ids.length };
}

/** «Перенести → Эту и следующие / Всю серию»: the same days at a new time (the series makes its next posts at it too). One post moves as usual. */
export async function retimeInSeries(s: Session, postId: string, scope: Exclude<SeriesScope, "one">, time: string, now = new Date()): Promise<{ moved: number; skipped: number }> {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserError("Время указано неверно.", 400);
  const { post, row } = await seriesOfPost(s, postId);
  assertBiz(s, post.business);
  assertCan(s, "content.write", { type: "post", business: post.business }, "Нет права переносить посты.");
  const targets = await targetsOf(post, row, scope);
  if (targets.some((p) => ["approved", "scheduled"].includes(p.status))) approverCheck(s, post);
  let moved = 0, skipped = 0;
  for (const p of targets) {
    const day = p.scheduledAt ? instantToWall(p.scheduledAt, row.tz).date : p.seriesDate!;
    const at = wallToInstant(day, time, row.tz);
    if (at.getTime() < now.getTime() + RESCHEDULE_MIN_MS) { skipped++; continue; }
    if (["approved", "scheduled"].includes(p.status)) {
      try { await reschedulePost(p.id, at, s.name || "web", now); moved++; } catch { skipped++; }
    } else {
      await db().update(schema.posts).set({ scheduledAt: at, updatedAt: new Date() }).where(eq(schema.posts.id, p.id));
      moved++;
    }
  }
  const from = scope === "all" ? "" : post.seriesDate ?? "";
  const times = Object.fromEntries(Object.entries(row.times).filter(([d]) => d < from));
  await db().update(schema.postSeries).set({ time, times, updatedAt: new Date() }).where(eq(schema.postSeries.id, row.id));
  return { moved, skipped };
}

/** «Одобрить серию» (a series made without the approver): every waiting occurrence with the source's content is approved at its time. */
export async function approveSeries(s: Session, postId: string, now = new Date()): Promise<{ approved: number; failed: { date: string; reason: string }[] }> {
  const { post, row } = await seriesOfPost(s, postId);
  assertBiz(s, post.business);
  approverCheck(s, post);
  const [src] = await db().select().from(schema.posts).where(eq(schema.posts.id, row.sourcePostId));
  const hash = postFingerprint(src ?? post);
  await db().update(schema.postSeries).set({ approvedBy: s.userId, approvedAt: new Date(), approvedHash: hash, updatedAt: new Date() }).where(eq(schema.postSeries.id, row.id));
  const out = { approved: 0, failed: [] as { date: string; reason: string }[] };
  for (const p of await seriesPosts(row.id)) {
    if (p.deletedAt || !["ready", "pending_approval", "draft"].includes(p.status) || !p.scheduledAt || p.scheduledAt.getTime() < now.getTime() + RESCHEDULE_MIN_MS) continue;
    if (postFingerprint(p) !== hash) continue;
    try { await approvePost(p.id, p.scheduledAt, s.name || "web", { channels: row.channels.length ? row.channels : undefined, format: row.format ?? undefined, userId: s.userId }); out.approved++; }
    catch (e) { out.failed.push({ date: p.seriesDate ?? "", reason: (e as Error).message.slice(0, 200) }); }
  }
  await materializeSeries(row.id, now);
  return out;
}
