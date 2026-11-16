import { and, asc, eq, inArray, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Task, TaskStatus, TaskPriority, TaskKind, ChecklistValueType, TemplateItem, TemplateSubtask } from "../db/schema";
import { mutate, emit, diff, withTx, SYSTEM, type Actor, type Tx } from "../mutate";
import { notify } from "../notify";
import { subscribe } from "../activity/subscriptions";
import { getSetting } from "../settings";
import { nextSendingTime, tomorrowInWindow, addRigaDays, ymd } from "../time";
import { fromZonedTime } from "date-fns-tz";
import { logActivity } from "./activity";
import { NotFound, UserError } from "./errors";
import { HttpError } from "../auth";
import { hasLinkToken, scrubLinkTokens } from "../links/token";

type Channel = Task["channel"];

/** A due time that never falls outside the sending window (Riga): evening events wait until 09:00 instead of being lost. */
export async function inWindow(from: Date): Promise<Date> {
  return nextSendingTime(from, await getSetting("sendingWindow"));
}

export type AutoTaskInput = {
  /** Idempotency key: the same key never creates a second task. */
  refKey: string;
  title: string;
  dueAt: Date | null;
  business?: Business | null;
  contactId?: string | null;
  dealId?: string | null;
  orderId?: string | null;
  /** Ready-to-send text: makes the task an item of «К отправке». */
  draft?: string | null;
  channel?: Channel;
};

/** Create a task once per refKey. Returns the task, or null when it already exists (also after it was completed). */
export async function createAutoTask(p: AutoTaskInput): Promise<Task | null> {
  const [t] = await db().insert(schema.tasks).values({
    refKey: p.refKey, title: p.title, dueAt: p.dueAt, business: p.business ?? null, contactId: p.contactId ?? null,
    dealId: p.dealId ?? null, orderId: p.orderId ?? null, draft: p.draft ?? null, channel: p.channel ?? null,
    kind: p.draft ? "outbox" : "normal",
  }).onConflictDoNothing().returning();
  if (!t) return null;
  if (t.contactId) await logActivity(t.contactId, "task", `${t.draft ? "К отправке" : "Задача"}: ${t.title}`, { business: t.business, ref: `task:${t.id}` });
  return t;
}

export const CLOSED_STATUSES: TaskStatus[] = ["done", "cancelled"];
export const isClosed = (s: TaskStatus) => CLOSED_STATUSES.includes(s);

/**
 * The only writer of `tasks.status` (and therefore of the derived `done`) and of `done_at`.
 * Writes the audit row and `task.status_changed` in the same transaction.
 * `onlyIfOpen`: atomic claim — returns null when the task is already done/cancelled (a double click has one winner).
 * Returns the task (unchanged when the status is the same), or null when not found / not claimed.
 */
export async function setTaskStatus(tx: Tx, id: string, status: TaskStatus, actor: Actor = SYSTEM, opts: { onlyIfOpen?: boolean; force?: boolean } = {}): Promise<Task | null> {
  const t = schema.tasks;
  const [cur] = await tx.select().from(t).where(eq(t.id, id)).for("update");
  if (!cur) return null;
  if (opts.onlyIfOpen && isClosed(cur.status)) return null;
  if (cur.status === status) return cur;
  // A person closing the task: required checklist items and the review flag must be satisfied (automation is not blocked).
  if (status === "done" && actor.kind === "user" && !opts.force) await assertCanComplete(tx, cur, actor);
  const closing = isClosed(status);
  const [row] = await tx.update(t).set({
    status,
    // Re-closing (done → cancelled) keeps the original time; reopening clears it.
    doneAt: closing ? (isClosed(cur.status) ? cur.doneAt : new Date()) : null,
    // A client link (questionnaire, rating…) in the draft is shown once in «К отправке»; after sending or closing the token goes.
    ...(closing && hasLinkToken(cur.draft) ? { draft: scrubLinkTokens(cur.draft!) } : {}),
    ...(closing && hasLinkToken(cur.description) ? { description: scrubLinkTokens(cur.description!) } : {}),
    updatedAt: new Date(),
  }).where(and(eq(t.id, id), opts.onlyIfOpen ? notInArray(t.status, CLOSED_STATUSES) : undefined)).returning();
  if (!row) return null;
  await mutate(tx, {
    entityType: "task", entityId: id, action: "status", actor, changes: { status: [cur.status, status] },
    event: { name: "task.status_changed", data: { from: cur.status, to: status }, business: row.business },
  });
  return row;
}

/** Close every open task matching `where` (each through setTaskStatus). Returns the ids closed. */
export async function closeOpenTasks(where: SQL | undefined, actor: Actor = SYSTEM): Promise<string[]> {
  const t = schema.tasks;
  const ids = await db().select({ id: t.id }).from(t).where(and(notInArray(t.status, CLOSED_STATUSES), where));
  if (!ids.length) return [];
  return withTx(async (tx) => {
    const closed: string[] = [];
    for (const { id } of ids) if (await setTaskStatus(tx, id, "done", actor, { onlyIfOpen: true })) closed.push(id);
    return closed;
  });
}

/** Mark the task with this refKey as done (the situation it was waiting for has resolved). */
export async function completeByRefKey(refKey: string, actor: Actor = SYSTEM): Promise<boolean> {
  return (await closeOpenTasks(eq(schema.tasks.refKey, refKey), actor)).length > 0;
}

/** Ids helper for callers that already know which tasks to close. */
export async function closeTasks(ids: string[], actor: Actor = SYSTEM) {
  return ids.length ? closeOpenTasks(inArray(schema.tasks.id, ids), actor) : [];
}

/**
 * Rule «новая заявка»: a call-back task N minutes (working time) after the first message of a new dialog.
 * Called by ingestInbound; the rule can be switched off or retimed in Settings (settings.rules.new_lead).
 */
export async function newLeadTask(p: { conversationId: string; contactId: string; contactName: string; business: Business; at: Date }) {
  const cfg = (await getSetting("rules")).new_lead;
  if (!cfg.enabled) return null;
  return createAutoTask({
    refKey: `rule:new_lead:${p.conversationId}`, title: `${cfg.text}: ${p.contactName}`.slice(0, 300),
    dueAt: await inWindow(new Date(p.at.getTime() + cfg.offsetMin * 60_000)), business: p.business, contactId: p.contactId,
  });
}

// ================================================================== wave 1A: task service (contract «Сервис задач»)

export type TaskInput = {
  title: string;
  description?: string | null;
  business?: Business | null;
  dueAt?: Date | null;
  remindAt?: Date | null;
  priority?: TaskPriority;
  status?: TaskStatus;
  assigneeId?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  orderId?: string | null;
  parentId?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  needsReview?: boolean;
  labels?: string[];
  kind?: TaskKind;
  draft?: string | null;
  channel?: Task["channel"];
  templateKey?: string | null;
  refKey?: string | null;
  data?: Record<string, unknown>;
  /** Extra watchers besides the creator and the assignee. */
  watcherIds?: string[];
};

/** Fields that `updateTask` may change (status goes through setTaskStatus, review through requestReview/reviewTask). */
export const EDITABLE_FIELDS = [
  "title", "description", "business", "dueAt", "remindAt", "priority", "assigneeId", "contactId", "dealId", "orderId",
  "parentId", "subjectType", "subjectId", "needsReview", "labels", "blockedReason", "draft", "channel", "archivedAt",
] as const;
export type TaskPatch = Partial<Pick<Task, (typeof EDITABLE_FIELDS)[number]>>;

/** Drop undefined keys so that `{...defaults, ...defined(over)}` never erases a default. */
const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
const actorUserId = (a: Actor) => (a.kind === "user" ? a.id ?? null : null);
const tnum = (t: Pick<Task, "number">) => `T-${t.number}`;

async function notifyAssigned(tx: Tx, task: Task, actor: Actor) {
  if (!task.assigneeId) return;
  await notify(tx, {
    to: task.assigneeId, kind: "assigned", entity: { type: "task", id: task.id }, title: `${tnum(task)} ${task.title}`,
    body: task.dueAt ? `Срок: ${task.dueAt.toISOString()}` : "", actorId: actorUserId(actor),
    actions: [{ key: "done", label: "Готово" }, { key: "tomorrow", label: "Завтра" }, { key: "open", label: "Открыть" }],
    dedupeKey: `assigned:${task.id}:${task.assigneeId}:${Date.now()}`,
  });
}

/**
 * Create a task (any source: quick add, card, template, comment, bot). One audit row `create`, event `task.created`,
 * subscriptions for creator/assignee/watchers, notification «assigned» to an assignee other than the author.
 * `templateKey` applies the template's checklist items and subtasks.
 */
export async function createTask(tx: Tx, input: TaskInput, actor: Actor = SYSTEM): Promise<Task> {
  return createTaskRow(tx, input, actor);
}

/**
 * Create a task once per `refKey` (rules of D/E/F/lab re-run the same hit): the second call returns null and writes nothing, also
 * after the first task was completed. A lock per key keeps two runners from both inserting (the unique index would fail one of them).
 */
export async function createTaskOnce(tx: Tx, input: TaskInput & { refKey: string }, actor: Actor = SYSTEM): Promise<Task | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"task:" + input.refKey}))`);
  const [ex] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, input.refKey));
  if (ex) return null;
  return createTaskRow(tx, input, actor);
}

async function createTaskRow(tx: Tx, input: TaskInput, actor: Actor): Promise<Task> {
  const title = input.title.trim().slice(0, 300);
  if (!title) throw new UserError("Напишите, что нужно сделать.");
  const createdBy = actorUserId(actor);
  if (input.parentId) {
    const [p] = await tx.select({ parentId: schema.tasks.parentId }).from(schema.tasks).where(eq(schema.tasks.id, input.parentId));
    if (!p) throw new UserError("Родительская задача не найдена.", 422);
    if (p.parentId) throw new UserError("Подзадачи бывают только одного уровня.");
  }
  const [row] = await tx.insert(schema.tasks).values({
    title, description: input.description ?? null, business: input.business ?? null, dueAt: input.dueAt ?? null,
    remindAt: input.remindAt ?? null, priority: input.priority ?? "normal", assigneeId: input.assigneeId ?? null, createdBy,
    contactId: input.contactId ?? null, dealId: input.dealId ?? null, orderId: input.orderId ?? null, parentId: input.parentId ?? null,
    subjectType: input.subjectType ?? null, subjectId: input.subjectId ?? null, needsReview: input.needsReview ?? false,
    labels: input.labels ?? [], kind: input.kind ?? (input.draft ? "outbox" : "normal"), draft: input.draft ?? null,
    channel: input.channel ?? null, templateKey: input.templateKey ?? null, refKey: input.refKey ?? null, data: input.data ?? {},
    status: input.status && !isClosed(input.status) ? input.status : "todo",
  }).returning();
  await mutate(tx, {
    entityType: "task", entityId: row.id, action: "create", actor,
    changes: { title: [null, row.title], ...(row.assigneeId ? { assigneeId: [null, row.assigneeId] } : {}) },
    event: { name: "task.created", data: { assigneeId: row.assigneeId, createdBy, kind: row.kind }, business: row.business },
  });
  const ent = { type: "task", id: row.id };
  if (createdBy) await subscribe(tx, createdBy, ent, "creator");
  if (row.assigneeId) await subscribe(tx, row.assigneeId, ent, "assignee");
  for (const w of input.watcherIds ?? []) await subscribe(tx, w, ent, "manual");
  await notifyAssigned(tx, row, actor);
  if (input.templateKey) await applyTemplate(tx, row, input.templateKey, actor);
  if (row.contactId) {
    await tx.insert(schema.activities).values({ contactId: row.contactId, kind: "task", text: `${row.draft ? "К отправке" : "Задача"}: ${row.title}`, business: row.business, ref: `task:${row.id}`, actor: createdBy ?? "system" });
  }
  return row;
}

async function lockTask(tx: Tx, id: string): Promise<Task> {
  const [cur] = await tx.select().from(schema.tasks).where(eq(schema.tasks.id, id)).for("update");
  if (!cur) throw new NotFound("Задача не найдена: возможно, её уже удалили. Обновите страницу.");
  return cur;
}

/**
 * Change any editable fields. Writes one audit row with only the fields that really changed; reassignment emits
 * `task.assigned`, subscribes and notifies the new assignee.
 */
export async function updateTask(tx: Tx, id: string, patch: TaskPatch, actor: Actor = SYSTEM, opts: { auditAction?: "update" | "undo" } = {}): Promise<Task> {
  const cur = await lockTask(tx, id);
  const set: Record<string, unknown> = {};
  for (const k of EDITABLE_FIELDS) if (patch[k] !== undefined) set[k] = patch[k];
  if (typeof set.title === "string") {
    set.title = (set.title as string).trim().slice(0, 300);
    if (!set.title) throw new UserError("Заголовок не может быть пустым.");
  }
  if (set.parentId) {
    if (set.parentId === id) throw new UserError("Задача не может быть подзадачей самой себя.");
    const [p] = await tx.select({ parentId: schema.tasks.parentId }).from(schema.tasks).where(eq(schema.tasks.id, set.parentId as string));
    if (!p) throw new UserError("Родительская задача не найдена.", 422);
    if (p.parentId) throw new UserError("Подзадачи бывают только одного уровня.");
    const [kid] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.parentId, id)).limit(1);
    if (kid) throw new UserError("У задачи есть свои подзадачи — её нельзя сделать подзадачей.");
  }
  if ("draft" in set && set.draft && cur.kind === "normal") set.kind = "outbox";
  const changes = diff(cur as unknown as Record<string, unknown>, set, Object.keys(set));
  if (!Object.keys(changes).length) return cur;
  const changedSet = Object.fromEntries(Object.keys(changes).map((k) => [k, set[k]]));
  if (changedSet.kind === undefined && set.kind) changedSet.kind = set.kind;
  const [row] = await tx.update(schema.tasks).set({ ...changedSet, updatedAt: new Date() }).where(eq(schema.tasks.id, id)).returning();
  const reassigned = "assigneeId" in changes;
  await mutate(tx, {
    entityType: "task", entityId: id, actor, changes, action: opts.auditAction ?? "update",
    ...(reassigned ? { event: { name: "task.assigned" as const, data: { from: cur.assigneeId, to: row.assigneeId }, business: row.business } } : {}),
  });
  if (reassigned && row.assigneeId) {
    await subscribe(tx, row.assigneeId, { type: "task", id }, "assignee");
    await notifyAssigned(tx, row, actor);
  }
  return row;
}

export type PostponePreset = "tomorrow" | "week" | { until: Date };

/** «Отложить»: +1 day inside the sending window (Riga), +7 days, or an exact date. */
export async function postponeTask(tx: Tx, id: string, preset: PostponePreset, actor: Actor = SYSTEM): Promise<Task> {
  const cur = await lockTask(tx, id);
  const base = cur.dueAt && cur.dueAt.getTime() > Date.now() ? cur.dueAt : new Date();
  const until = preset === "tomorrow" ? tomorrowInWindow(new Date(), await getSetting("sendingWindow"))
    : preset === "week" ? addRigaDays(base, 7) : preset.until;
  return updateTask(tx, id, { dueAt: until }, actor);
}

/** Who reviews: the creator; for tasks without a creator (rules, bot) — the owners. */
async function reviewersOf(tx: Tx, task: Task): Promise<string[]> {
  if (task.createdBy) return [task.createdBy];
  const rows = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)));
  return rows.map((r) => r.id);
}

/** «Отправить на проверку»: status `waiting`, review_state `requested`, notification «review_requested» to the creator. */
export async function requestReview(tx: Tx, id: string, actor: Actor = SYSTEM): Promise<Task> {
  const cur = await lockTask(tx, id);
  if (isClosed(cur.status)) throw new UserError("Задача уже закрыта — проверка не нужна.", 409);
  if (cur.reviewState === "requested") return cur;
  const blocker = await checklistBlocker(tx, id);
  if (blocker) throw new UserError(`Сначала выполните обязательный пункт: «${blocker.text}».`, 409, { checklistItemId: blocker.id });
  await tx.update(schema.tasks).set({ reviewState: "requested", needsReview: true, updatedAt: new Date() }).where(eq(schema.tasks.id, id));
  await mutate(tx, {
    entityType: "task", entityId: id, actor, changes: { reviewState: [cur.reviewState, "requested"] },
    event: { name: "task.review_requested", data: { result: null }, business: cur.business },
  });
  const row = (await setTaskStatus(tx, id, "waiting", actor)) ?? cur;
  await notify(tx, {
    to: await reviewersOf(tx, row), kind: "review_requested", entity: { type: "task", id }, title: `Проверить: ${tnum(row)} ${row.title}`,
    actorId: actorUserId(actor), actions: [{ key: "accept", label: "Принять" }, { key: "return", label: "Вернуть" }, { key: "open", label: "Открыть" }],
    dedupeKey: `review:${id}:${row.updatedAt.getTime()}`,
  });
  return { ...row, reviewState: "requested", needsReview: true };
}

/**
 * «Принять» → done (review_state accepted); «Вернуть» → in_progress (returned) with a comment to the assignee.
 * The reviewer's own «review_requested» notification is resolved.
 */
export async function reviewTask(tx: Tx, id: string, decision: "accept" | "return", actor: Actor = SYSTEM, comment?: string | null): Promise<Task> {
  const cur = await lockTask(tx, id);
  if (cur.reviewState !== "requested") throw new UserError("Задача не ждёт проверки.", 409);
  const uid = actorUserId(actor);
  if (uid && cur.assigneeId === uid && cur.createdBy !== uid) throw new HttpError(403, "Свою работу проверяет постановщик, а не исполнитель.");
  if (decision === "return" && !comment?.trim()) throw new UserError("Напишите, что исправить.");
  const state = decision === "accept" ? "accepted" : "returned";
  await tx.update(schema.tasks).set({ reviewState: state, updatedAt: new Date() }).where(eq(schema.tasks.id, id));
  await mutate(tx, {
    entityType: "task", entityId: id, actor, changes: { reviewState: [cur.reviewState, state] },
    event: { name: "task.reviewed", data: { result: decision === "accept" ? "accepted" : "returned" }, business: cur.business },
  });
  if (comment?.trim()) {
    await tx.insert(schema.comments).values({ entityType: "task", entityId: id, authorKind: uid ? "user" : "system", authorId: uid, body: (decision === "return" ? "Вернул на доработку: " : "Принято: ") + comment.trim() });
  }
  const row = (await setTaskStatus(tx, id, decision === "accept" ? "done" : "in_progress", actor, { force: true })) ?? cur;
  await tx.update(schema.notifications).set({ resolvedAt: new Date() })
    .where(and(eq(schema.notifications.entityType, "task"), eq(schema.notifications.entityId, id), eq(schema.notifications.kind, "review_requested"), isNull(schema.notifications.resolvedAt)));
  if (row.assigneeId) {
    await notify(tx, {
      to: row.assigneeId, kind: "review_done", entity: { type: "task", id }, actorId: uid,
      title: `${decision === "accept" ? "Принято" : "Вернули на доработку"}: ${tnum(row)} ${row.title}`, body: comment?.trim() ?? "",
      dedupeKey: `reviewed:${id}:${Date.now()}`,
    });
  }
  return { ...row, reviewState: state };
}

/** First words of a comment without @/# markup — the title of a task made from it. */
export function titleFromComment(body: string): string {
  const line = body.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").split(/\n/).map((l) => l.trim()).find(Boolean) ?? "";
  const clean = line.replace(/(^|\s)@\S+/g, " ").replace(/\s+/g, " ").trim();
  return (clean.length > 120 ? `${clean.slice(0, 117).trimEnd()}…` : clean) || "Задача из комментария";
}

/**
 * «Сделать задачей» из комментария: subject = comment, links (contact/deal/order/parent) inherited from the commented
 * object, assignee = first mention (overridable). Returns the new task.
 */
export async function createTaskFromComment(tx: Tx, commentId: string, actor: Actor = SYSTEM, over: Partial<TaskInput> = {}): Promise<Task> {
  const [c] = await tx.select().from(schema.comments).where(eq(schema.comments.id, commentId));
  if (!c || c.deletedAt) throw new NotFound("Комментарий не найден: возможно, его удалили.");
  const links: Partial<TaskInput> = {};
  if (c.entityType === "task") {
    const [src] = await tx.select().from(schema.tasks).where(eq(schema.tasks.id, c.entityId));
    if (src) Object.assign(links, { business: src.business, contactId: src.contactId, dealId: src.dealId, orderId: src.orderId });
  } else if (c.entityType === "order") {
    const [o] = await tx.select({ contactId: schema.orders.contactId }).from(schema.orders).where(eq(schema.orders.id, c.entityId));
    Object.assign(links, { business: "homestory", orderId: c.entityId, contactId: o?.contactId ?? null });
  } else if (c.entityType === "deal") {
    const [d] = await tx.select({ contactId: schema.deals.contactId, business: schema.deals.business }).from(schema.deals).where(eq(schema.deals.id, c.entityId));
    Object.assign(links, { dealId: c.entityId, contactId: d?.contactId ?? null, business: d?.business ?? null });
  } else if (c.entityType === "contact") {
    links.contactId = c.entityId;
  }
  return createTask(tx, {
    title: titleFromComment(c.body), description: c.body, assigneeId: c.mentions[0] ?? null, ...defined(links), ...defined(over),
    subjectType: "comment", subjectId: commentId,
  }, actor);
}

/** «Задача по этому объекту» (cards of 1D): a task linked to an order/deal/contact/booking/… */
export async function createTaskForEntity(tx: Tx, entity: { type: string; id: string }, input: TaskInput, actor: Actor = SYSTEM): Promise<Task> {
  return createTask(tx, { ...entityLink(entity), ...defined(input) } as TaskInput, actor);
}

/** Task fields that link a task to an object (order → orderId + HomeStory, task → parent, others → subject). */
export function entityLink(entity: { type: string; id: string }): Partial<TaskInput> {
  return entity.type === "order" ? { orderId: entity.id, business: "homestory" }
    : entity.type === "deal" ? { dealId: entity.id }
    : entity.type === "contact" ? { contactId: entity.id }
    : entity.type === "task" ? { parentId: entity.id }
    : { subjectType: entity.type, subjectId: entity.id };
}

// ------------------------------------------------------------------ checklist

export type ChecklistItem = typeof schema.taskChecklistItems.$inferSelect;
export type ChecklistItemView = ChecklistItem & { done: boolean; outOfRange: boolean; photoCount: number };

/** Is a number outside the item's min..max? */
export function outOfRange(item: Pick<ChecklistItem, "min" | "max">, v: unknown): boolean {
  if (typeof v !== "number" || Number.isNaN(v)) return false;
  return (item.min != null && v < Number(item.min)) || (item.max != null && v > Number(item.max));
}

/** Items with derived `done` (photo items: an attachment points to the item). */
export async function loadChecklist(q: Tx | ReturnType<typeof db>, taskId: string): Promise<ChecklistItemView[]> {
  const ci = schema.taskChecklistItems;
  const items = await q.select().from(ci).where(eq(ci.taskId, taskId)).orderBy(asc(ci.idx), asc(ci.createdAt));
  if (!items.length) return [];
  const a = schema.attachments;
  const photos = await q.select({ id: a.checklistItemId, n: sql<number>`count(*)::int` }).from(a)
    .where(and(inArray(a.checklistItemId, items.map((i) => i.id)), isNull(a.deletedAt))).groupBy(a.checklistItemId);
  const pc = new Map(photos.map((p) => [p.id, p.n]));
  return items.map((i) => {
    const photoCount = pc.get(i.id) ?? 0;
    const done = i.valueType === "photo" ? photoCount > 0 : i.doneAt != null;
    return { ...i, done, photoCount, outOfRange: i.valueType === "number" && outOfRange(i, i.value) };
  });
}

/** The first required item that is not done (blocks «Готово»), or null. Pure helper for tests: `firstBlocker(items)`. */
export function firstBlocker(items: Pick<ChecklistItemView, "id" | "text" | "required" | "done">[]) {
  return items.find((i) => i.required && !i.done) ?? null;
}
export async function checklistBlocker(tx: Tx, taskId: string) {
  return firstBlocker(await loadChecklist(tx, taskId));
}

async function assertCanComplete(tx: Tx, cur: Task, actor: Actor) {
  const blocker = await checklistBlocker(tx, cur.id);
  if (blocker) throw new UserError(`Нельзя закрыть: не выполнен обязательный пункт «${blocker.text}».`, 409, { checklistItemId: blocker.id, reason: "checklist" });
  const [sub] = await tx.select({ id: schema.tasks.id, title: schema.tasks.title }).from(schema.tasks)
    .where(and(eq(schema.tasks.parentId, cur.id), notInArray(schema.tasks.status, CLOSED_STATUSES), isNull(schema.tasks.archivedAt))).limit(1);
  if (sub) throw new UserError(`Нельзя закрыть: открыта подзадача «${sub.title}».`, 409, { subtaskId: sub.id, reason: "subtask" });
  if (cur.needsReview && cur.reviewState !== "accepted" && actorUserId(actor) !== cur.createdBy) {
    throw new UserError("Задаче нужна проверка: нажмите «Отправить на проверку».", 409, { reason: "review" });
  }
}

export type ChecklistItemInput = {
  text: string; valueType?: ChecklistValueType; required?: boolean; metricKey?: string | null; min?: number | null; max?: number | null;
  assigneeId?: string | null; dueAt?: Date | null; idx?: number;
};

export async function addChecklistItem(tx: Tx, taskId: string, input: ChecklistItemInput, actor: Actor = SYSTEM): Promise<ChecklistItem> {
  await lockTask(tx, taskId);
  const ci = schema.taskChecklistItems;
  const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${ci.idx}), -1)::int` }).from(ci).where(eq(ci.taskId, taskId));
  const [row] = await tx.insert(ci).values({
    taskId, idx: input.idx ?? max + 1, text: input.text.trim().slice(0, 300) || "Пункт", valueType: input.valueType ?? "check",
    required: input.required ?? false, metricKey: input.metricKey ?? null, min: input.min != null ? String(input.min) : null,
    max: input.max != null ? String(input.max) : null, assigneeId: input.assigneeId ?? null, dueAt: input.dueAt ?? null,
  }).returning();
  await mutate(tx, { entityType: "task", entityId: taskId, actor, changes: { checklist: [null, `+ ${row.text}`] } });
  return row;
}

export type ChecklistItemPatch = Partial<ChecklistItemInput> & { done?: boolean; value?: unknown };

/**
 * Edit an item / record its value. `check`: done flag; `number`: value (out of min..max → `checklist.out_of_range`);
 * `text`: value; `photo`: done only via an attachment (1B `checklist_item_id`).
 */
export async function updateChecklistItem(tx: Tx, itemId: string, patch: ChecklistItemPatch, actor: Actor = SYSTEM): Promise<ChecklistItem> {
  const ci = schema.taskChecklistItems;
  const [cur] = await tx.select().from(ci).where(eq(ci.id, itemId)).for("update");
  if (!cur) throw new NotFound("Пункт чек-листа не найден.");
  const [task] = await tx.select({ business: schema.tasks.business }).from(schema.tasks).where(eq(schema.tasks.id, cur.taskId));
  const set: Partial<typeof ci.$inferInsert> = {};
  if (patch.text !== undefined) set.text = patch.text.trim().slice(0, 300) || cur.text;
  if (patch.valueType !== undefined) set.valueType = patch.valueType;
  if (patch.required !== undefined) set.required = patch.required;
  if (patch.metricKey !== undefined) set.metricKey = patch.metricKey;
  if (patch.min !== undefined) set.min = patch.min == null ? null : String(patch.min);
  if (patch.max !== undefined) set.max = patch.max == null ? null : String(patch.max);
  if (patch.assigneeId !== undefined) set.assigneeId = patch.assigneeId;
  if (patch.dueAt !== undefined) set.dueAt = patch.dueAt;
  if (patch.idx !== undefined) set.idx = patch.idx;
  const type = set.valueType ?? cur.valueType;
  const uid = actorUserId(actor);
  if (patch.value !== undefined) {
    let v = patch.value;
    if (type === "number") {
      v = v === "" || v == null ? null : Number(String(v).replace(",", "."));
      if (v != null && Number.isNaN(v)) throw new UserError("Введите число.");
    } else if (type === "text") v = v == null ? null : String(v).slice(0, 2000);
    set.value = v;
    if (type !== "photo") { set.doneAt = v == null || v === "" ? null : new Date(); set.doneBy = v == null || v === "" ? null : uid; }
  }
  if (patch.done !== undefined && type !== "photo") { set.doneAt = patch.done ? new Date() : null; set.doneBy = patch.done ? uid : null; }
  if (patch.done && type === "photo") throw new UserError("Пункт с фото выполняется вложением: прикрепите фото.", 409, { checklistItemId: itemId, reason: "photo" });
  if (!Object.keys(set).length) return cur;
  const [row] = await tx.update(ci).set(set).where(eq(ci.id, itemId)).returning();
  const label = `Пункт «${row.text}»`;
  const before = cur.valueType === "check" ? (cur.doneAt ? "✓" : "☐") : cur.value ?? null;
  const after = row.valueType === "check" ? (row.doneAt ? "✓" : "☐") : row.value ?? null;
  await mutate(tx, { entityType: "task", entityId: cur.taskId, actor, changes: { [label]: [before, after] } });
  if (type === "number" && typeof row.value === "number" && outOfRange(row, row.value)) {
    await emit(tx, "checklist.out_of_range", {
      data: { metricKey: row.metricKey ?? `checklist:${row.id}`, value: row.value }, entity: { type: "task", id: cur.taskId },
      business: task?.business ?? null, actor,
    });
  }
  return row;
}

export async function deleteChecklistItem(tx: Tx, itemId: string, actor: Actor = SYSTEM): Promise<void> {
  const ci = schema.taskChecklistItems;
  const [row] = await tx.delete(ci).where(eq(ci.id, itemId)).returning();
  if (!row) throw new NotFound("Пункт чек-листа не найден.");
  await mutate(tx, { entityType: "task", entityId: row.taskId, actor, changes: { checklist: [`− ${row.text}`, null] } });
}

// ------------------------------------------------------------------ templates

/** First active user with this job (and business, when given). */
async function userByJob(tx: Tx, job: string | null | undefined, business: Business | null): Promise<string | null> {
  if (!job) return null;
  const u = schema.users;
  const rows = await tx.select({ id: u.id, businesses: u.businesses }).from(u).where(and(eq(u.job, job as never), eq(u.active, true))).orderBy(asc(u.createdAt));
  const hit = rows.find((r) => !business || r.businesses.includes(business)) ?? rows[0];
  return hit?.id ?? null;
}

export type TaskTemplate = typeof schema.taskTemplates.$inferSelect;

/** Apply a template to an existing task: its checklist items and subtasks (assignees by job). */
export async function applyTemplate(tx: Tx, task: Task, key: string, actor: Actor = SYSTEM): Promise<{ items: number; subtasks: number }> {
  const [tpl] = await tx.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.key, key));
  if (!tpl || !tpl.active) throw new UserError("Шаблон не найден или выключен.", 422);
  const ci = schema.taskChecklistItems;
  const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${ci.idx}), -1)::int` }).from(ci).where(eq(ci.taskId, task.id));
  const base = task.dueAt ?? new Date();
  const items = tpl.items as TemplateItem[];
  if (items.length) {
    await tx.insert(ci).values(await Promise.all(items.map(async (it, i) => ({
      taskId: task.id, idx: max + 1 + i, text: it.text, valueType: it.valueType ?? "check", required: it.required ?? false,
      metricKey: it.metricKey ?? null, min: it.min != null ? String(it.min) : null, max: it.max != null ? String(it.max) : null,
      assigneeId: await userByJob(tx, it.assigneeJob, task.business ?? tpl.business),
      dueAt: it.dueOffsetMin != null ? new Date(base.getTime() + it.dueOffsetMin * 60_000) : null,
    }))));
  }
  const subs = tpl.subtasks as TemplateSubtask[];
  for (const st of subs) {
    await createTask(tx, {
      title: st.title, parentId: task.id, business: task.business ?? tpl.business, contactId: task.contactId, dealId: task.dealId, orderId: task.orderId,
      assigneeId: (await userByJob(tx, st.assigneeJob, task.business ?? tpl.business)) ?? task.assigneeId,
      dueAt: st.dueOffsetDays != null ? addRigaDays(base, st.dueOffsetDays) : task.dueAt,
    }, actor);
  }
  if (task.templateKey !== key) await tx.update(schema.tasks).set({ templateKey: key }).where(eq(schema.tasks.id, task.id));
  await mutate(tx, { entityType: "task", entityId: task.id, actor, changes: { template: [task.templateKey, key] } });
  return { items: items.length, subtasks: subs.length };
}

/** «Создать из шаблона»: a new task titled by the template, due by its offset, assignee by its default job. */
export async function createFromTemplate(tx: Tx, key: string, over: Partial<TaskInput>, actor: Actor = SYSTEM): Promise<Task> {
  const [tpl] = await tx.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.key, key));
  if (!tpl || !tpl.active) throw new UserError("Шаблон не найден или выключен.", 422);
  const business = over.business ?? tpl.business ?? null;
  return createTask(tx, {
    title: tpl.title, business, needsReview: tpl.needsReview,
    dueAt: tpl.dueOffsetMin != null ? new Date(Date.now() + tpl.dueOffsetMin * 60_000) : null,
    assigneeId: await userByJob(tx, tpl.defaultAssigneeJob, business),
    ...defined(over), templateKey: key,
  }, actor);
}

/** «Сделать шаблоном»: the task's checklist and subtasks become a template. */
export async function templateFromTask(tx: Tx, taskId: string, key: string, actor: Actor = SYSTEM): Promise<TaskTemplate> {
  const task = await lockTask(tx, taskId);
  const items = (await loadChecklist(tx, taskId)).map((i): TemplateItem => ({
    text: i.text, valueType: i.valueType, required: i.required, ...(i.metricKey ? { metricKey: i.metricKey } : {}),
    ...(i.min != null ? { min: Number(i.min) } : {}), ...(i.max != null ? { max: Number(i.max) } : {}),
  }));
  const subs = await tx.select({ title: schema.tasks.title }).from(schema.tasks).where(eq(schema.tasks.parentId, taskId)).orderBy(asc(schema.tasks.createdAt));
  const [row] = await tx.insert(schema.taskTemplates).values({
    key, title: task.title, business: task.business, needsReview: task.needsReview, items, subtasks: subs.map((s) => ({ title: s.title })),
    updatedBy: actorUserId(actor),
  }).returning();
  return row;
}

/** The 6 starter templates of SPEC §3.6. Idempotent: existing keys are never overwritten. */
export const STARTER_TEMPLATES: (typeof schema.taskTemplates.$inferInsert)[] = [
  {
    key: "hs.measure", business: "homestory", title: "Замер", defaultAssigneeJob: "master", items: [
      { text: "Подтвердить время клиенту", valueType: "check" },
      { text: "Фото каждого окна", valueType: "photo", required: true },
      { text: "Количество окон", valueType: "number", min: 1 },
      { text: "Размеры внесены в заказ", valueType: "check" },
      { text: "Ткани показаны", valueType: "check" },
    ],
  },
  {
    key: "hs.install", business: "homestory", title: "Монтаж", defaultAssigneeJob: "master", items: [
      { text: "Позвонить за 1 ч", valueType: "check" },
      { text: "Фото «до»", valueType: "photo" },
      { text: "Фото «после»", valueType: "photo", required: true },
      { text: "Доплата получена", valueType: "check" },
      { text: "Акт", valueType: "text" },
    ],
  },
  {
    key: "hs.sewing", business: "homestory", title: "Пошив: полный цикл", defaultAssigneeJob: "manager", subtasks: [
      { title: "Раскрой", assigneeJob: "master", dueOffsetDays: 1 },
      { title: "Пошив", assigneeJob: "master", dueOffsetDays: 3 },
      { title: "ОТК", assigneeJob: "manager", dueOffsetDays: 4 },
      { title: "Упаковка", dueOffsetDays: 5 },
    ],
  },
  {
    key: "polar.shift_open", business: "polar", title: "Открытие смены", defaultAssigneeJob: "admin", dueOffsetMin: 60, items: [
      { text: "t воды купель 1, °C", valueType: "number", min: 4, max: 7, metricKey: "water.temp.tub1", required: true },
      { text: "t сауны, °C", valueType: "number", metricKey: "sauna.temp" },
      { text: "Полотенца", valueType: "check" },
      { text: "Касса открыта, сумма €", valueType: "number" },
      { text: "Фото зоны", valueType: "photo" },
    ],
  },
  {
    key: "polar.shift_close", business: "polar", title: "Закрытие смены", defaultAssigneeJob: "admin", items: [
      { text: "Наличные в кассе, €", valueType: "number", required: true },
      { text: "Уборка", valueType: "check" },
      { text: "t воды, °C", valueType: "number", metricKey: "water.temp.tub1" },
      { text: "Все визиты отмечены", valueType: "check" },
    ],
  },
  {
    key: "hs.cleaning_intake", business: "homestory", title: "Приёмка в химчистку", items: [
      { text: "Количество полотен", valueType: "number", min: 1 },
      { text: "Фото каждого полотна", valueType: "photo", required: true },
      { text: "Дефекты описаны", valueType: "check" },
    ],
  },
];

export async function ensureStarterTemplates(): Promise<void> {
  await db().insert(schema.taskTemplates).values(STARTER_TEMPLATES).onConflictDoNothing();
}

// ------------------------------------------------------------------ lists (1A.1)

export const TASK_VIEWS = ["mine", "assigned", "overdue", "open", "outbox", "done"] as const;
export type TaskView = (typeof TASK_VIEWS)[number];
export const TASK_VIEW_LABELS: Record<TaskView, string> = {
  mine: "Мои сегодня", assigned: "Я поставил", overdue: "Просроченные у команды", open: "Все открытые", outbox: "К отправке", done: "Закрытые",
};
export type DueFilter = "overdue" | "today" | "tomorrow" | "week" | "none";
export type TaskListParams = {
  view?: TaskView; assignee?: string; business?: Business; status?: TaskStatus[]; due?: DueFilter; label?: string; q?: string;
  sort?: "due" | "created" | "priority"; limit?: number; ids?: string[];
};
export type TaskListRow = Task & {
  assigneeName: string | null; createdByName: string | null; comments: number; files: number; checkDone: number; checkTotal: number;
  subtasks: number; contactName: string | null; orderNumber: number | null;
};

type ListSession = { userId: string; role: string; businesses: Business[] };

/** Riga day boundaries: start of today, tomorrow, the day after and today + 8 days. */
export function dayBounds(now = new Date()) {
  const start = (n: number) => fromZonedTime(`${ymd(addRigaDays(now, n))}T00:00:00`, "Europe/Riga");
  return { startToday: start(0), startTomorrow: start(1), startAfter: start(2), weekEnd: start(8) };
}

const tsq = (d: Date) => sql`${d.toISOString()}::timestamptz`;

export async function listTasks(s: ListSession, p: TaskListParams, scope: SQL | undefined): Promise<{ rows: TaskListRow[]; total: number }> {
  const t = schema.tasks;
  const now = new Date();
  const b = dayBounds(now);
  const conds: (SQL | undefined)[] = [isNull(t.archivedAt), scope];
  const view = p.view ?? "open";
  const open = notInArray(t.status, CLOSED_STATUSES);
  if (view === "mine") conds.push(open, eq(t.assigneeId, s.userId), sql`(${t.dueAt} is null or ${t.dueAt} < ${tsq(b.startTomorrow)})`);
  else if (view === "assigned") conds.push(open, eq(t.createdBy, s.userId), sql`${t.assigneeId} is distinct from ${s.userId}`);
  else if (view === "overdue") conds.push(open, sql`${t.dueAt} < ${tsq(now)}`);
  else if (view === "outbox") conds.push(open, eq(t.kind, "outbox"));
  else if (view === "done") conds.push(inArray(t.status, CLOSED_STATUSES));
  else if (!p.status?.length) conds.push(open);
  if (p.status?.length) conds.push(inArray(t.status, p.status));
  if (p.assignee === "none") conds.push(isNull(t.assigneeId));
  else if (p.assignee === "me") conds.push(eq(t.assigneeId, s.userId));
  else if (p.assignee) conds.push(eq(t.assigneeId, p.assignee));
  if (p.business) conds.push(eq(t.business, p.business));
  if (p.label) conds.push(sql`${p.label} = any(${t.labels})`);
  if (p.ids?.length) conds.push(inArray(t.id, p.ids));
  if (p.q?.trim()) {
    const q = p.q.trim();
    const n = /^t?-?(\d+)$/i.exec(q);
    conds.push(n ? eq(t.number, Number(n[1])) : sql`${t.title} ilike ${"%" + q.replace(/[%_]/g, "\\$&") + "%"}`);
  }
  if (p.due === "overdue") conds.push(sql`${t.dueAt} < ${tsq(now)}`);
  else if (p.due === "today") conds.push(sql`${t.dueAt} >= ${tsq(b.startToday)} and ${t.dueAt} < ${tsq(b.startTomorrow)}`);
  else if (p.due === "tomorrow") conds.push(sql`${t.dueAt} >= ${tsq(b.startTomorrow)} and ${t.dueAt} < ${tsq(b.startAfter)}`);
  else if (p.due === "week") conds.push(sql`${t.dueAt} >= ${tsq(b.startToday)} and ${t.dueAt} < ${tsq(b.weekEnd)}`);
  else if (p.due === "none") conds.push(isNull(t.dueAt));
  const where = and(...conds);
  const order = p.sort === "created" ? sql`${t.createdAt} desc`
    : p.sort === "priority" ? sql`case ${t.priority} when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, ${t.dueAt} asc nulls last`
    : view === "done" ? sql`${t.doneAt} desc nulls last` : sql`${t.dueAt} asc nulls last, ${t.number} desc`;
  const limit = Math.min(p.limit ?? 300, 1000);
  const u = schema.users;
  const rows = await db().execute(sql`
    select t.*, ua.name as assignee_name, uc.name as created_by_name, c.name as contact_name, o.number as order_number,
      (select count(*) from comments cm where cm.entity_type = 'task' and cm.entity_id = t.id::text and cm.deleted_at is null)::int as comments,
      (select count(*) from attachments a where a.entity_type = 'task' and a.entity_id = t.id::text and a.deleted_at is null)::int as files,
      (select count(*) from task_checklist_items ci where ci.task_id = t.id)::int as check_total,
      (select count(*) from task_checklist_items ci where ci.task_id = t.id and (ci.done_at is not null or (ci.value_type = 'photo'
        and exists (select 1 from attachments a2 where a2.checklist_item_id = ci.id and a2.deleted_at is null))))::int as check_done,
      (select count(*) from tasks st where st.parent_id = t.id and st.archived_at is null)::int as subtasks
    from (select *, row_number() over (order by ${order}) as _rn from ${t} where ${where} order by ${order} limit ${limit}) t
    left join ${u} ua on ua.id = t.assignee_id
    left join ${u} uc on uc.id = t.created_by
    left join contacts c on c.id = t.contact_id
    left join orders o on o.id = t.order_id
    order by t._rn`);
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(t).where(where);
  return { rows: (rows as unknown as Record<string, unknown>[]).map(rowFromSql), total: n };
}

const DATE_KEYS = new Set(["due_at", "created_at", "updated_at", "done_at", "remind_at", "archived_at"]);
function rowFromSql(r: Record<string, unknown>): TaskListRow {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    const key = k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
    out[key] = DATE_KEYS.has(k) && v != null ? new Date(v as string) : v;
  }
  delete out._rn;
  out.number = Number(out.number);
  out.orderNumber = out.orderNumber == null ? null : Number(out.orderNumber);
  return out as TaskListRow;
}
