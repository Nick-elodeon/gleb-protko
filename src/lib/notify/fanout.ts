/**
 * Notification fan-out (1C.1): who gets a personal notification when something happens.
 * Synchronous, in the caller's transaction, no engine (the engine arrives in wave 2).
 *
 * Callers (services of 1A/1B and the 1C adapters) call one function per fact and, after the transaction commits,
 * hand the returned ids to `deliverMany()` (Telegram). Rules:
 *   - the author of an action never gets a notification about it (notify() drops the actor);
 *   - the same fact is written once (dedupe_key per recipient);
 *   - comments to watchers are aggregated: one unread notification per entity per 10 minutes, «3 новых комментария».
 */
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { schema } from "../db";
import type { NotificationAction, NotificationKind } from "../db/schema";
import type { Tx } from "../mutate";
import { notify } from "./index";

export type EntityKey = { type: string; id: string };

/** Buttons of a notification by kind (the web and Telegram both read them). */
export function actionsFor(kind: NotificationKind, entityType?: string | null): NotificationAction[] {
  const open = { key: "open", label: "Открыть" };
  if (kind === "review_requested") return [{ key: "accept", label: "Принять" }, { key: "return", label: "Вернуть" }, open];
  if ((kind === "assigned" || kind === "due_soon" || kind === "overdue") && entityType === "task") {
    return [{ key: "done", label: "Готово" }, { key: "tomorrow", label: "Завтра" }, open];
  }
  if (kind === "mentioned" || kind === "commented") return [open, { key: "seen", label: "✓ Видел" }];
  return [open];
}

const excerpt = (s: string, n = 140) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

/** «Вам назначена задача T-214: …» to the new assignee. */
export async function fanoutAssigned(tx: Tx, p: { taskId: string; taskNumber?: number | null; title: string; to: string | null; actorId?: string | null; actorName?: string | null }): Promise<string[]> {
  if (!p.to) return [];
  const num = p.taskNumber ? `T-${p.taskNumber}` : "задача";
  return notify(tx, {
    to: p.to, kind: "assigned", entity: { type: "task", id: p.taskId }, actorId: p.actorId ?? null,
    title: `Вам назначена ${p.taskNumber ? `задача ${num}` : "задача"}: ${excerpt(p.title, 120)}`,
    body: p.actorName ? `Назначил(а): ${p.actorName}` : "",
    actions: actionsFor("assigned", "task"),
    // Re-assigning to the same person later is a new fact: the key includes the minute.
    dedupeKey: `assigned:task:${p.taskId}:${p.to}:${Math.floor(Date.now() / 60_000)}`,
  });
}

/** «@Глеб упомянул вас в №1047: …» to each mentioned user. */
export async function fanoutMentions(tx: Tx, p: { commentId: string; entity: EntityKey; entityTitle?: string | null; mentions: string[]; authorId: string | null; authorName?: string | null; body: string }): Promise<string[]> {
  if (!p.mentions.length) return [];
  const where = p.entityTitle ? ` · ${excerpt(p.entityTitle, 60)}` : "";
  return notify(tx, {
    to: p.mentions, kind: "mentioned", entity: p.entity, actorId: p.authorId,
    title: `${p.authorName || "Коллега"} упомянул(а) вас${where}`, body: excerpt(p.body, 400),
    actions: actionsFor("mentioned"), dedupeKey: `mention:${p.commentId}`,
  });
}

/**
 * A new comment to the watchers of the entity, except the author and those already notified by a mention.
 * Aggregation: if the watcher has an unread, unresolved comment notification for this entity younger than 10 minutes,
 * it is updated to «N новых комментариев» instead of creating a second one (dedupe_key stays `comment:<first comment id>`).
 * Returns ids of newly created notifications (updated ones are not re-delivered).
 */
export async function fanoutWatchers(tx: Tx, p: { commentId: string; entity: EntityKey; entityTitle?: string | null; authorId: string | null; authorName?: string | null; body: string; skip?: string[] }): Promise<string[]> {
  const s = schema.subscriptions;
  const subs = await tx.select({ userId: s.userId }).from(s)
    .where(and(eq(s.entityType, p.entity.type), eq(s.entityId, p.entity.id), eq(s.muted, false)));
  const skip = new Set([...(p.skip ?? []), ...(p.authorId ? [p.authorId] : [])]);
  const to = subs.map((r) => r.userId).filter((u) => !skip.has(u));
  if (!to.length) return [];
  const n = schema.notifications;
  const since = new Date(Date.now() - 10 * 60_000);
  const created: string[] = [];
  const where = p.entityTitle ? ` · ${excerpt(p.entityTitle, 60)}` : "";
  const who = p.authorName || "Коллега";
  for (const userId of to) {
    const [open] = await tx.select().from(n).where(and(
      eq(n.userId, userId), eq(n.kind, "commented"), eq(n.entityType, p.entity.type), eq(n.entityId, p.entity.id),
      isNull(n.readAt), isNull(n.resolvedAt), gt(n.createdAt, since),
    )).limit(1).for("update");
    if (open) {
      const count = Number(/^(\d+) нов/.exec(open.title)?.[1] ?? "1") + 1;
      await tx.update(n).set({
        title: `${count} ${plural(count, "новый комментарий", "новых комментария", "новых комментариев")}${where}`,
        body: `${who}: ${excerpt(p.body, 300)}`, actorId: p.authorId,
      }).where(eq(n.id, open.id));
      continue;
    }
    created.push(...await notify(tx, {
      to: userId, kind: "commented", entity: p.entity, actorId: p.authorId,
      title: `Новый комментарий${where}`, body: `${who}: ${excerpt(p.body, 300)}`,
      actions: actionsFor("commented"), dedupeKey: `comment:${p.commentId}`,
    }));
  }
  return created;
}

/**
 * Drop-in for 1B `createComment` (same positional signature as `fanoutComment` in src/lib/activity/comments.ts):
 * mentions → «упомянул(а) вас», other watchers → aggregated «N новых комментариев».
 */
export async function fanoutComment(tx: Tx, c: { id: string; body: string; authorId: string | null }, e: EntityKey, authorName: string, entityTitle: string, newMentions: string[]): Promise<string[]> {
  const a = await fanoutMentions(tx, { commentId: c.id, entity: e, entityTitle, mentions: newMentions, authorId: c.authorId, authorName, body: c.body });
  const b = await fanoutWatchers(tx, { commentId: c.id, entity: e, entityTitle, authorId: c.authorId, authorName, body: c.body, skip: newMentions });
  return [...a, ...b];
}

/** «Проверить задачу T-214» to the person who set the task. */
export async function fanoutReviewRequested(tx: Tx, p: { taskId: string; taskNumber?: number | null; title: string; createdBy: string | null; actorId: string | null; actorName?: string | null }): Promise<string[]> {
  if (!p.createdBy) return [];
  return notify(tx, {
    to: p.createdBy, kind: "review_requested", entity: { type: "task", id: p.taskId }, actorId: p.actorId,
    title: `Проверить задачу${p.taskNumber ? ` T-${p.taskNumber}` : ""}: ${excerpt(p.title, 120)}`,
    body: p.actorName ? `${p.actorName} отправил(а) на проверку` : "",
    actions: actionsFor("review_requested"), dedupeKey: `review:${p.taskId}:${Math.floor(Date.now() / 60_000)}`,
  });
}

/** «Задача принята / возвращена» to the assignee. */
export async function fanoutReviewed(tx: Tx, p: { taskId: string; taskNumber?: number | null; title: string; assigneeId: string | null; result: "accepted" | "returned"; comment?: string | null; actorId: string | null; actorName?: string | null }): Promise<string[]> {
  if (!p.assigneeId) return [];
  return notify(tx, {
    to: p.assigneeId, kind: "review_done", entity: { type: "task", id: p.taskId }, actorId: p.actorId,
    title: `${p.result === "accepted" ? "Задача принята" : "Задача возвращена"}${p.taskNumber ? ` T-${p.taskNumber}` : ""}: ${excerpt(p.title, 100)}`,
    body: [p.actorName, p.comment ? `«${excerpt(p.comment, 300)}»` : null].filter(Boolean).join(": "),
    actions: actionsFor(p.result === "returned" ? "assigned" : "review_done", "task"),
    dedupeKey: `reviewed:${p.taskId}:${p.result}:${Math.floor(Date.now() / 60_000)}`,
  });
}

/** Deactivation (D-54): «Вам переданы N задач от Анны (деактивирована)» — FYI, not a «Ждут меня» item. */
export async function fanoutHandover(tx: Tx, p: { to: string; fromName: string; count: number; actorId: string | null }): Promise<string[]> {
  if (!p.count) return [];
  return notify(tx, {
    to: p.to, kind: "watcher_update", actorId: p.actorId, entity: null,
    title: `Вам переданы ${p.count} ${plural(p.count, "задача", "задачи", "задач")} от ${p.fromName} (деактивирован(а))`,
    body: `Метка «от ${p.fromName}» в списке задач.`, actions: [],
    dedupeKey: `handover:${p.fromName}:${Math.floor(Date.now() / 60_000)}`,
  });
}

/**
 * One entry point by domain event, for services that already emit events (1A/1B):
 *   const ids = await fanoutEvent(tx, "task.assigned", { taskId, ... })
 * Unknown events are ignored.
 */
export type FanoutEvent =
  | { name: "task.assigned"; taskId: string; taskNumber?: number | null; title: string; to: string | null; actorId: string | null; actorName?: string | null }
  | { name: "mention.created"; commentId: string; entity: EntityKey; entityTitle?: string | null; mentions: string[]; authorId: string | null; authorName?: string | null; body: string }
  | { name: "comment.created"; commentId: string; entity: EntityKey; entityTitle?: string | null; authorId: string | null; authorName?: string | null; body: string; mentions?: string[] }
  | { name: "task.review_requested"; taskId: string; taskNumber?: number | null; title: string; createdBy: string | null; actorId: string | null; actorName?: string | null }
  | { name: "task.reviewed"; taskId: string; taskNumber?: number | null; title: string; assigneeId: string | null; result: "accepted" | "returned"; comment?: string | null; actorId: string | null; actorName?: string | null };

export async function fanoutEvent(tx: Tx, e: FanoutEvent): Promise<string[]> {
  switch (e.name) {
    case "task.assigned": return fanoutAssigned(tx, e);
    case "mention.created": return fanoutMentions(tx, e);
    case "comment.created": {
      const m = e.mentions ?? [];
      const a = m.length ? await fanoutMentions(tx, { ...e, mentions: m }) : [];
      const b = await fanoutWatchers(tx, { ...e, skip: m });
      return [...a, ...b];
    }
    case "task.review_requested": return fanoutReviewRequested(tx, e);
    case "task.reviewed": return fanoutReviewed(tx, e);
  }
}

/** Mark notifications about an entity as resolved for a user (an action was taken there or from «Решения»/Telegram). */
export async function resolveFor(tx: Tx, userId: string, entity: EntityKey, kinds?: NotificationKind[]): Promise<number> {
  const n = schema.notifications;
  const rows = await tx.update(n).set({ resolvedAt: new Date(), readAt: sql`coalesce(${n.readAt}, now())` })
    .where(and(eq(n.userId, userId), eq(n.entityType, entity.type), eq(n.entityId, entity.id), isNull(n.resolvedAt),
      kinds?.length ? inArray(n.kind, kinds) : undefined))
    .returning({ id: n.id });
  return rows.length;
}
