/**
 * Publication queue («Очередь»), results and the journal (SOCIAL-ASSIST-PORT F24, F27). The grouping is a pure function over
 * posts and their deliveries so it can be tested; the loaders read the database. Serializable (ISO dates) for the client.
 */
import { and, desc, eq, gte, inArray, like, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, Post } from "@/lib/db/schema";
import { namedPostTitle } from "@/lib/content/post-title";
import { channelNetwork, FORMAT_WORD, isManualChannel, NETWORK_LABEL, type DeliveryFormat } from "./types";
import { livePost } from "@/lib/content/live-posts";
import { openCardPostIds } from "@/lib/content/awaiting-approval";

type Del = typeof schema.publicationDeliveries.$inferSelect;
export type QueueGroup = "attention" | "publishing" | "scheduled" | "ready" | "review" | "published";
/** Round 3: the glossary words — «Ждёт одобрения», «Запланировано», «Вышло». An approved post that waits to be sent is «Запланировано» too
 *  (the old «Готово к публикации» chip read as a third state); the `ready` group stays in the type for old links (`?g=ready`) and is empty. */
export const GROUP_ORDER: QueueGroup[] = ["attention", "publishing", "scheduled", "review", "published"];
export const GROUP_LABEL: Record<QueueGroup, string> = {
  attention: "Требует внимания", publishing: "Публикуется", scheduled: "Запланировано", ready: "Запланировано", review: "Ждёт одобрения", published: "Вышло",
};
export type Recovery = "retry" | "uncertain" | "partial" | "late" | "manual_due" | "sending" | "scheduled" | "ready" | "review" | "done";
export const RECOVERY_TEXT: Record<Recovery, string> = {
  retry: "Не получилось: можно повторить", uncertain: "Итог неизвестен: сверьте вручную", partial: "Вышло не везде", late: "Задерживается: время прошло",
  manual_due: "Пора публиковать вручную", sending: "Идёт публикация", scheduled: "Ждёт своего времени", ready: "Одобрен, выходит в ближайшие минуты", review: "Ждёт одобрения", done: "Вышло",
};
/** Scheduled and not started for longer than this = «задерживается» (SA PUB-19). */
export const DELAYED_AFTER_MS = 10 * 60_000;

export type Chip = { id: string; network: string; label: string; format: DeliveryFormat; manual: boolean; status: Del["status"]; word: string; tone: "ok" | "warn" | "bad" | "info" | "muted"; permalink: string | null; error: string | null; scheduledAt: string | null };
export type QueueItem = {
  id: string; title: string; business: Business; postFormat: Post["format"]; status: string; group: QueueGroup; recovery: Recovery; recoveryText: string;
  scheduledAt: string | null; updatedAt: string; late: boolean; chips: Chip[]; coverAssetId: string | null;
};

export const STATUS_WORD: Record<Del["status"], string> = {
  queued: "в очереди", preparing: "готовится", media_ready: "готово к отправке", submitting: "отправляется", published: "опубликовано", failed: "ошибка", unknown: "итог неизвестен", cancelled: "отменено",
};
const TONE: Record<Del["status"], Chip["tone"]> = { queued: "info", preparing: "info", media_ready: "info", submitting: "info", published: "ok", failed: "bad", unknown: "warn", cancelled: "muted" };

export function chipOf(d: Del): Chip {
  const net = channelNetwork(d.channel);
  const manual = isManualChannel(d.channel);
  const word = manual && d.status === "queued" ? "ждёт ручной публикации" : manual && d.status === "published" ? "опубликовано вручную" : STATUS_WORD[d.status];
  return {
    id: d.id, network: net ?? d.channel, label: `${net ? NETWORK_LABEL[net] : d.channel} · ${FORMAT_WORD[d.format as DeliveryFormat] ?? d.format}`, format: d.format as DeliveryFormat, manual,
    status: d.status, word, tone: TONE[d.status], permalink: d.permalink, error: d.error, scheduledAt: d.scheduledAt?.toISOString() ?? null,
  };
}

const short = (s: string, n = 90) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** The same human name as the post page (post-title.ts): never the raw brief «Тема: … Крючок (…): …». */
export const postTitle = (p: Pick<Post, "caption" | "brief" | "id"> & { format?: Post["format"]; ideaTitle?: string | null }) =>
  short(namedPostTitle({ ideaTitle: p.ideaTitle, brief: p.brief, caption: p.format === "story" ? "" : p.caption }) || `Пост ${p.id.slice(0, 6)}`);

/**
 * Where one post belongs and what to do next with it. Null = not for the queue (draft, rejected).
 * `cardOpen` (awaiting-approval.ts): a «ready» post waits for approval only while its approval card is open; without one it is not in the queue
 * (a Reels that still needs montage). Undefined = not known (pure callers): counted as waiting, as before.
 */
export function classify(post: Post, deliveries: Del[], now: Date, cardOpen?: boolean): { group: QueueGroup; recovery: Recovery; late: boolean } | null {
  const ds = deliveries.filter((d) => d.status !== "cancelled");
  if (!ds.length) {
    switch (post.status) {
      case "ready": return cardOpen === false ? null : { group: "review", recovery: "review", late: false };
      case "pending_approval": return { group: "review", recovery: "review", late: false };
      case "approved": return { group: "scheduled", recovery: "ready", late: false };
      case "scheduled": return { group: "scheduled", recovery: "scheduled", late: !!post.scheduledAt && now.getTime() - post.scheduledAt.getTime() > DELAYED_AFTER_MS };
      case "publishing": return { group: "publishing", recovery: "sending", late: false };
      case "failed": return { group: "attention", recovery: "retry", late: false };
      case "published": return { group: "published", recovery: "done", late: false };
      default: return null;
    }
  }
  const has = (...s: Del["status"][]) => ds.some((d) => s.includes(d.status));
  const auto = ds.filter((d) => !isManualChannel(d.channel));
  const published = ds.filter((d) => d.status === "published").length;
  if (has("unknown")) return { group: "attention", recovery: "uncertain", late: false };
  if (has("failed")) return { group: "attention", recovery: published ? "partial" : "retry", late: false };
  if (has("preparing", "media_ready", "submitting")) return { group: "publishing", recovery: "sending", late: false };
  const queued = ds.filter((d) => d.status === "queued");
  if (queued.length) {
    const autoQueued = queued.filter((d) => !isManualChannel(d.channel));
    const manualQueued = queued.filter((d) => isManualChannel(d.channel));
    const when = Math.min(...queued.map((d) => (d.scheduledAt ?? d.createdAt).getTime()));
    if (autoQueued.length && now.getTime() - when > DELAYED_AFTER_MS) return { group: "attention", recovery: "late", late: true };
    if (!autoQueued.length && manualQueued.length && now.getTime() >= when) return { group: "attention", recovery: "manual_due", late: false };
    return when > now.getTime() + 60_000 ? { group: "scheduled", recovery: "scheduled", late: false } : { group: "scheduled", recovery: "ready", late: false };
  }
  return published === ds.length || (auto.length && auto.every((d) => d.status === "published")) ? { group: "published", recovery: "done", late: false } : { group: "scheduled", recovery: "ready", late: false };
}

export function buildQueue(posts: Post[], deliveries: Del[], now = new Date(), ideaTitles: ReadonlyMap<string, string> = new Map(), openCards?: ReadonlySet<string>) {
  const byPost = new Map<string, Del[]>();
  for (const d of deliveries) byPost.set(d.postId, [...(byPost.get(d.postId) ?? []), d]);
  let drafts = 0;
  const items: QueueItem[] = [];
  for (const p of posts) {
    const ds = byPost.get(p.id) ?? [];
    const c = classify(p, ds, now, openCards ? openCards.has(p.id) : undefined);
    if (!c) { if (p.status === "draft" || p.status === "generating" || p.status === "ready") drafts++; continue; }
    const live = ds.filter((d) => d.status !== "cancelled");
    items.push({
      id: p.id, title: postTitle({ ...p, ideaTitle: p.ideaId ? ideaTitles.get(p.ideaId) : null }), business: p.business, postFormat: p.format, status: p.status, group: c.group, recovery: c.recovery, recoveryText: RECOVERY_TEXT[c.recovery],
      scheduledAt: (live.map((d) => d.scheduledAt).filter(Boolean).sort((a, b) => a!.getTime() - b!.getTime())[0] ?? p.scheduledAt)?.toISOString() ?? null,
      updatedAt: p.updatedAt.toISOString(), late: c.late, chips: live.map(chipOf), coverAssetId: p.coverAssetId ?? p.outputAssetIds[0] ?? null,
    });
  }
  const time = (s: string | null, fb: number) => (s ? new Date(s).getTime() : fb);
  items.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)
    || (a.group === "scheduled" ? time(a.scheduledAt, Infinity) - time(b.scheduledAt, Infinity) : time(b.scheduledAt ?? b.updatedAt, 0) - time(a.scheduledAt ?? a.updatedAt, 0)));
  const counts = Object.fromEntries(GROUP_ORDER.map((g) => [g, items.filter((i) => i.group === g).length])) as Record<QueueGroup, number>;
  return { items, counts, total: items.length, drafts };
}
export type Queue = ReturnType<typeof buildQueue>;

/** Day key in the business time zone (`YYYY-MM-DD`). */
export const dayKeyIn = (iso: string, tz: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
export function groupByDay<T extends { scheduledAt: string | null }>(items: T[], tz: string): { key: string; rows: T[] }[] {
  const m = new Map<string, T[]>();
  for (const i of items) { const k = i.scheduledAt ? dayKeyIn(i.scheduledAt, tz) : "none"; m.set(k, [...(m.get(k) ?? []), i]); }
  return [...m].map(([key, rows]) => ({ key, rows }));
}

export async function loadQueue(businesses: Business[], now = new Date()): Promise<Queue> {
  if (!businesses.length) return buildQueue([], [], now);
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const posts = await db().select().from(schema.posts).where(and(inArray(schema.posts.business, businesses), livePost(),
    inArray(schema.posts.status, ["ready", "pending_approval", "approved", "scheduled", "publishing", "failed", "published", "draft", "generating"]),
    or(gte(schema.posts.updatedAt, since), inArray(schema.posts.status, ["approved", "scheduled", "publishing", "failed", "pending_approval", "ready"])))).orderBy(desc(schema.posts.updatedAt)).limit(300);
  const ids = posts.map((p) => p.id);
  const ds = ids.length ? await db().select().from(schema.publicationDeliveries).where(inArray(schema.publicationDeliveries.postId, ids)) : [];
  // the plan idea's title names the post, as on the post page
  const ideaIds = [...new Set(posts.map((p) => p.ideaId).filter((x): x is string => !!x))];
  const ideas = ideaIds.length ? await db().select({ id: schema.contentIdeas.id, title: schema.contentIdeas.title }).from(schema.contentIdeas).where(inArray(schema.contentIdeas.id, ideaIds)) : [];
  const cards = await openCardPostIds(posts.filter((p) => p.status === "ready").map((p) => p.id));
  return buildQueue(posts, ds, now, new Map(ideas.map((i) => [i.id, i.title])), cards);
}

// ------------------------------------------------------------------ results (F27)

export type ResultsPeriod = 7 | 30 | 90;
export type Stats = { created: number; approved: number; published: number };
export type Delta = { current: number; previous: number; change: number; percent: number | null; direction: "up" | "down" | "same" };
const DAY = 86_400_000;
const APPROVED = new Set(["approved", "scheduled", "publishing", "published"]);

export function delta(current: number, previous: number): Delta {
  const change = current - previous;
  return { current, previous, change, percent: previous > 0 ? Math.round((change / previous) * 100) : null, direction: change > 0 ? "up" : change < 0 ? "down" : "same" };
}
function statsFor(posts: Post[], deliveries: Del[], from: number, to: number): Stats {
  const within = (d: Date | null | undefined) => !!d && d.getTime() >= from && d.getTime() < to;
  const approvedIds = new Set(deliveries.filter((d) => d.status !== "cancelled").map((d) => d.postId));
  let created = 0, approved = 0, published = 0;
  for (const p of posts) {
    if (within(p.createdAt)) { created++; if (APPROVED.has(p.status) || approvedIds.has(p.id)) approved++; }
    if (p.status === "published" && within(p.publishedAt ?? p.updatedAt)) published++;
  }
  return { created, approved, published };
}

export function summarize(posts: Post[], deliveries: Del[], opts: { now: Date; days: ResultsPeriod }) {
  const end = opts.now.getTime(), start = end - opts.days * DAY, before = start - opts.days * DAY;
  const current = statsFor(posts, deliveries, start, end + 1);
  const previous = statsFor(posts, deliveries, before, start);
  const byNetwork: Record<string, number> = {};
  for (const d of deliveries) if (d.status === "published" && d.finishedAt && d.finishedAt.getTime() >= start && d.finishedAt.getTime() <= end) byNetwork[channelNetwork(d.channel) ?? d.channel] = (byNetwork[channelNetwork(d.channel) ?? d.channel] ?? 0) + 1;
  const byBrand: Record<string, number> = {};
  for (const p of posts) if (p.status === "published" && (p.publishedAt ?? p.updatedAt).getTime() >= start) byBrand[p.business] = (byBrand[p.business] ?? 0) + 1;
  return {
    days: opts.days, current, previous,
    deltas: { created: delta(current.created, previous.created), approved: delta(current.approved, previous.approved), published: delta(current.published, previous.published) },
    approvalRate: current.created > 0 ? Math.round((current.approved / current.created) * 100) : null,
    byNetwork, byBrand,
  };
}
export type ResultsSummary = ReturnType<typeof summarize>;

export async function loadResults(businesses: Business[], days: ResultsPeriod, now = new Date()): Promise<ResultsSummary> {
  if (!businesses.length) return summarize([], [], { now, days });
  const since = new Date(now.getTime() - 2 * days * DAY);
  const posts = await db().select().from(schema.posts).where(and(inArray(schema.posts.business, businesses), livePost(), gte(schema.posts.updatedAt, since)));
  const ids = posts.map((p) => p.id);
  const ds = ids.length ? await db().select().from(schema.publicationDeliveries).where(inArray(schema.publicationDeliveries.postId, ids)) : [];
  return summarize(posts, ds, { now, days });
}

// ------------------------------------------------------------------ journal («История задач», 7 days)

export type JournalRow = { id: string; at: string; postId: string; title: string; type: string; message: string; actor: string; tone: "ok" | "warn" | "bad" | "info" };
const JOURNAL_TONE: Record<string, JournalRow["tone"]> = {
  published: "ok", delivery_published: "ok", delivery_manual: "ok", delivery_reconciled: "info", delivery_failed: "bad", delivery_unknown: "warn", delivery_retry: "info", delivery_deferred: "info",
  delivery_queued: "info", delivery_cancelled: "info", publish_error: "bad",
};
export async function loadJournal(businesses: Business[], days = 7, now = new Date()): Promise<JournalRow[]> {
  if (!businesses.length) return [];
  const since = new Date(now.getTime() - days * DAY);
  const rows = await db().select({ e: schema.postEvents, p: schema.posts }).from(schema.postEvents).innerJoin(schema.posts, eq(schema.posts.id, schema.postEvents.postId))
    .where(and(inArray(schema.posts.business, businesses), gte(schema.postEvents.createdAt, since), or(like(schema.postEvents.type, "delivery_%"), inArray(schema.postEvents.type, ["published", "publish_error", "approved", "scheduled", "rejected"]))))
    .orderBy(desc(schema.postEvents.createdAt)).limit(200);
  return rows.map(({ e, p }) => ({ id: e.id, at: e.createdAt.toISOString(), postId: p.id, title: postTitle(p), type: e.type, message: e.message, actor: e.actor, tone: JOURNAL_TONE[e.type] ?? "info" }));
}
