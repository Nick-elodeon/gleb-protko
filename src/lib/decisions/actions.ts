/**
 * One executor for buttons of «Решения» and Telegram (D-37: the bot is a second client to the same services).
 * Every action: can() on the object → service call in a transaction with the user as actor (audit) → notifications
 * resolved → fan-out delivered after commit.
 *
 * Thin adapters over contracts of other wave-1 packages (ROADMAP «Контракты»):
 *   - 1A `postponeTask(tx, id, preset, actor)`, `reviewTask(tx, id, accept|return, actor, comment)` in src/lib/crm/tasks.ts —
 *     used when exported, otherwise the local fallback below (same audit/event/notification behaviour).
 *     See docs/council/requests-w1.md.
 *   - 1B `createComment(session, entity, input)` / `markSeen` in src/lib/activity/comments.ts for replies and «✓ Видел».
 */
import { and, eq, isNull } from "drizzle-orm";
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../db";
import type { Task } from "../db/schema";
import { sessionFromUser, type Session } from "../auth";
import { canOnEntity, isEntityType, loadEntity } from "../entities";
import * as taskSvc from "../crm/tasks";
import { NotFound, UserError } from "../crm/errors";
import { mutate, userActor, withTx, type Actor, type Tx } from "../mutate";
import { createComment, markSeen } from "../activity/comments";
import { addRigaDays, TZ } from "../time";
import { fanoutReviewed, resolveFor, type EntityKey } from "../notify/fanout";
import { deliverMany } from "../notify";
import { undeliveredSince } from "../notify/telegram";
import { t } from "@/i18n";

export type Via = "web" | "telegram";
export type TaskAction = "done" | "tomorrow" | "accept" | "return";

type Svc = Record<string, unknown>;
const svc = taskSvc as unknown as Svc;
const fn = <F>(name: string): F | null => (typeof svc[name] === "function" ? (svc[name] as F) : null);

export async function sessionForUserId(userId: string): Promise<Session> {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u || !u.active) throw new UserError(t("decisions.common.polzovatelOtklyuchen"), 409);
  return sessionFromUser(u);
}

async function loadTaskFor(session: Session, taskId: string, action: "entity.read" | "entity.write" = "entity.write"): Promise<Task> {
  const row = await loadEntity("task", taskId);
  if (!row) throw new NotFound(t("decisions.decisionsActions.zadachaNeNaydenaVozmozhno"));
  if (!canOnEntity(session, action, "task", row)) throw new UserError(t("decisions.decisionsActions.netDostupaKEtoy"), 409);
  return row as unknown as Task;
}

/** «Завтра»: same local time tomorrow (09:00 when the task had no time). */
export function tomorrowAt(due: Date | null, now = new Date()): Date {
  const day = formatInTimeZone(addRigaDays(now, 1), TZ, "yyyy-MM-dd");
  const time = due ? formatInTimeZone(due, TZ, "HH:mm") : "09:00";
  return fromZonedTime(`${day}T${time === "00:00" ? "09:00" : time}:00`, TZ);
}

async function postponeFallback(tx: Tx, task: Task, actor: Actor) {
  const dueAt = tomorrowAt(task.dueAt);
  await tx.update(schema.tasks).set({ dueAt, updatedAt: new Date() }).where(eq(schema.tasks.id, task.id));
  await mutate(tx, { entityType: "task", entityId: task.id, actor, changes: { dueAt: [task.dueAt?.toISOString() ?? null, dueAt.toISOString()] } });
}

async function reviewFallback(tx: Tx, task: Task, result: "accepted" | "returned", comment: string | null, actor: Actor, actorName: string): Promise<string[]> {
  if (task.reviewState !== "requested") throw new UserError(t("decisions.decisionsActions.zadachaUzheNeZhdet"), 409);
  await tx.update(schema.tasks).set({ reviewState: result, updatedAt: new Date() }).where(eq(schema.tasks.id, task.id));
  await mutate(tx, {
    entityType: "task", entityId: task.id, actor, changes: { reviewState: ["requested", result] },
    event: { name: "task.reviewed", data: { result }, business: task.business },
  });
  await taskSvc.setTaskStatus(tx, task.id, result === "accepted" ? "done" : "in_progress", actor);
  return fanoutReviewed(tx, { taskId: task.id, taskNumber: task.number, title: task.title, assigneeId: task.assigneeId, result, comment, actorId: actor.id ?? null, actorName });
}

/** Run a task button (from «Решения» or Telegram). Returns a short Russian confirmation. */
export async function runTaskAction(session: Session, taskId: string, action: TaskAction, opts: { comment?: string | null; via?: Via } = {}): Promise<string> {
  const task = await loadTaskFor(session, taskId);
  const actor = userActor(session.userId);
  if ((action === "accept" || action === "return") && task.createdBy !== session.userId && session.role !== "owner") {
    throw new UserError(t("decisions.decisionsActions.proveryaetPostanovschikZadachi"), 409);
  }
  if (action === "return" && !opts.comment?.trim()) throw new UserError(t("decisions.decisionsActions.napishiteChtoIspravitBez"));
  let toDeliver: string[] = [];
  let reviewedBy1A = false;
  const startedAt = new Date();
  const msg = await withTx(async (tx) => {
    switch (action) {
      case "done": {
        if (!(await taskSvc.setTaskStatus(tx, task.id, "done", actor, { onlyIfOpen: true }))) return "Задача уже закрыта";
        await resolveFor(tx, session.userId, { type: "task", id: task.id });
        return "Готово ✓";
      }
      case "tomorrow": {
        const p = fn<(tx: Tx, id: string, preset: "tomorrow", actor: Actor) => Promise<unknown>>("postponeTask");
        if (p) await p(tx, task.id, "tomorrow", actor); else await postponeFallback(tx, task, actor);
        await resolveFor(tx, session.userId, { type: "task", id: task.id }, ["assigned", "due_soon", "overdue", "review_done"]);
        return "Перенесено на завтра";
      }
      case "accept":
      case "return": {
        const result = action === "accept" ? "accepted" : "returned";
        const r = fn<(tx: Tx, id: string, decision: "accept" | "return", actor: Actor, comment?: string | null) => Promise<unknown>>("reviewTask");
        if (r) { reviewedBy1A = true; await r(tx, task.id, action, actor, opts.comment ?? null); }
        else toDeliver = await reviewFallback(tx, task, result, opts.comment ?? null, actor, session.name);
        await resolveFor(tx, session.userId, { type: "task", id: task.id }, ["review_requested"]);
        return action === "accept" ? "Принято ✓" : "Возвращено исполнителю";
      }
    }
  });
  // 1A's reviewTask writes the comment itself; the fallback leaves it to the comment adapter (watchers are notified).
  if (action === "return" && opts.comment?.trim() && !reviewedBy1A) {
    await addComment(session, { type: "task", id: task.id }, opts.comment.trim(), { via: opts.via }).catch(() => undefined);
  }
  // Notifications written by services that call notify() directly (1A) are delivered here too.
  void deliverMany([...toDeliver, ...(await undeliveredSince({ type: "task", id: task.id }, startedAt))]);
  return msg;
}

/**
 * Internal comment on an entity as `session` (reply from «Решения» or Telegram) through the 1B comments service
 * (`createComment`: can(), audit, comment.created, subscriptions, fan-out, delivery after commit). Answering also resolves
 * what the author had open on this object (mention, comment).
 */
export async function addComment(session: Session, entity: EntityKey, body: string, opts: { parentId?: string | null; via?: Via; mentions?: string[] } = {}): Promise<{ id: string }> {
  const text = body.trim();
  if (!text) throw new UserError(t("decisions.decisionsActions.pustoyKommentariy"));
  if (!isEntityType(entity.type)) throw new NotFound(t("decisions.decisionsActions.obektNeNayden"));
  const c = await createComment(session, entity, { body: text, parentId: opts.parentId ?? null, mentions: opts.mentions });
  await withTx((tx) => resolveFor(tx, session.userId, entity, ["mentioned", "commented"]));
  return { id: c.id };
}

type Notification = typeof schema.notifications.$inferSelect;
export type NotificationAction = "read" | "seen" | "resolve" | "reply" | TaskAction;

/** The comment a mention/comment notification points at (from its dedupe key `mention:<id>` / `comment:<id>:n=…`). */
export const sourceCommentId = (n: Pick<Notification, "dedupeKey">): string | null => {
  const m = /^(?:mention|comment):([0-9a-f-]{36})/.exec(n.dedupeKey ?? "");
  return m ? m[1] : null;
};

/** A button pressed on a personal notification (web or Telegram). The notification must belong to the session user. */
export async function runNotificationAction(session: Session, notificationId: string, action: NotificationAction, opts: { text?: string | null; via?: Via } = {}): Promise<string> {
  const n = schema.notifications;
  const [row] = await db().select().from(n).where(eq(n.id, notificationId));
  if (!row || row.userId !== session.userId) throw new NotFound(t("decisions.decisionsActions.uvedomlenieNeNaydeno"));
  const entity = row.entityType && row.entityId ? { type: row.entityType, id: row.entityId } : null;
  switch (action) {
    case "read":
      await db().update(n).set({ readAt: new Date() }).where(and(eq(n.id, row.id), isNull(n.readAt)));
      return "Прочитано";
    case "resolve":
    case "seen": {
      if (entity) {
        // The object must still be readable: a seen-mark is an action on it.
        const obj = isEntityType(entity.type) ? await loadEntity(entity.type, entity.id) : null;
        if (obj && !canOnEntity(session, "entity.read", entity.type, obj)) throw new UserError(t("decisions.decisionsActions.netDostupaKObektu"), 409);
      }
      const cid = sourceCommentId(row);
      if (action === "seen" && cid) await markSeen(session, cid).catch(() => undefined); // 1B: seen_by + resolves mention:/comment: keys
      await withTx(async (tx) => {
        await tx.update(n).set({ resolvedAt: new Date(), readAt: row.readAt ?? new Date() }).where(eq(n.id, row.id));
        await mutate(tx, { entityType: "notification", entityId: row.id, actor: userActor(session.userId), changes: { resolved: [false, opts.via ?? "web"] } });
      });
      return action === "seen" ? "✓ Видел" : "Решено";
    }
    case "reply": {
      if (!entity) throw new UserError(t("decisions.decisionsActions.etoUvedomlenieNePrivyazano"));
      await addComment(session, entity, opts.text ?? "", { parentId: sourceCommentId(row), via: opts.via });
      await db().update(n).set({ resolvedAt: new Date(), readAt: row.readAt ?? new Date() }).where(eq(n.id, row.id));
      return "Комментарий добавлен";
    }
    default: {
      if (!entity || entity.type !== "task") throw new UserError(t("decisions.decisionsActions.etoDeystvieTolkoDlya"));
      const msg = await runTaskAction(session, entity.id, action, { comment: opts.text, via: opts.via });
      await db().update(n).set({ resolvedAt: new Date(), readAt: row.readAt ?? new Date() }).where(and(eq(n.id, row.id), isNull(n.resolvedAt)));
      return msg;
    }
  }
}
