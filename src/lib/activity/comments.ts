/**
 * Comments (1B.1): create / reply (one level) / edit own for 15 min / delete before the first reply / «✓ Видел».
 * `@` — only staff who can read the object (otherwise a clear 422), `#` — entity_refs. Events `comment.created`,
 * `mention.created`; the author and the mentioned are subscribed; notifications for mentions and watchers.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Comment } from "../db/schema";
import { sessionFromUser, HttpError, type Session } from "../auth";
import { canOnEntity, entityDef, entityRef, isEntityType, loadEntity } from "../entities";
import { seesMoney } from "../auth/can";
import { emit, mutate, userActor, withTx, type Tx } from "../mutate";
import { notify, deliver } from "../notify";
import { fanoutComment } from "../notify/fanout";
import { NotFound, UserError } from "../crm/errors";
import { subscribeMany, subscribersOfTx } from "./subscriptions";
import { COMMENT_EDIT_MS } from "./types";

export type EntityKey = { type: string; id: string };
export type CommentInput = {
  body: string;
  parentId?: string | null;
  /** User ids picked in the `@` suggestions. Names typed by hand without picking are not mentions. */
  mentions?: string[];
  /** `#` references picked in the suggestions. */
  refs?: { type: string; id: string }[];
  /** Attachments uploaded while composing (⌘V, 📎): linked to the new comment. */
  attachmentIds?: string[];
};

const MAX_BODY = 10_000;

/** Load the target and check the permission; 404 hides objects of another business. */
export async function loadTarget(session: Session, e: EntityKey, action: "entity.read" | "comment.create" = "entity.read") {
  if (!isEntityType(e.type)) throw new NotFound("Такого типа объектов нет.");
  const row = await loadEntity(e.type, e.id);
  if (!row || !canOnEntity(session, "entity.read", e.type, row)) throw new NotFound("Объект не найден: возможно, его удалили.");
  // A payment is money itself: its card (activity, files, comments) is not for staff (D-42).
  if (e.type === "payment" && !seesMoney(session)) {
    throw new NotFound("Объект не найден: возможно, его удалили.");
  }
  if (action === "comment.create" && !canOnEntity(session, "comment.create", e.type, row)) {
    throw new HttpError(403, "Комментировать здесь могут только сотрудники с доступом к этому объекту.");
  }
  return row;
}

const firstName = (n: string) => (n || "Сотрудник").split(/\s+/)[0];
const genitive: Record<string, string> = {
  Задача: "задаче", Заказ: "заказу", Сделка: "сделке", Клиент: "клиенту", Запись: "записи", КП: "КП", Платёж: "платежу",
  Абонемент: "абонементу", Диалог: "диалогу", Пост: "посту", Рассылка: "рассылке", Файл: "файлу",
};

/** Mentioned users must exist, be active and be able to read the object. Throws a readable 422 otherwise. */
async function checkMentions(ids: string[], e: EntityKey, row: Record<string, unknown>): Promise<string[]> {
  const uniq = [...new Set(ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x)))];
  if (!uniq.length) return [];
  const users = await db().select().from(schema.users).where(inArray(schema.users.id, uniq));
  const def = entityDef(e.type);
  const what = `${genitive[def.label] ?? def.label.toLowerCase()} «${def.title(row)}»`;
  for (const id of uniq) {
    const u = users.find((x) => x.id === id);
    if (!u || !u.active) throw new UserError("Упомянутый сотрудник не найден или отключён. Уберите упоминание.", 422);
    const s = await sessionFromUser(u);
    if (!canOnEntity(s, "entity.read", e.type, row)) {
      throw new UserError(`У ${u.name || "сотрудника"} нет доступа к ${what}. Уберите упоминание или попросите владельца открыть доступ.`, 422, { field: "mentions", userId: id });
    }
  }
  return uniq;
}

async function checkRefs(session: Session, refs: { type: string; id: string }[] | undefined) {
  const out: { type: string; id: string }[] = [];
  for (const r of (refs ?? []).slice(0, 20)) {
    if (!r || typeof r.type !== "string" || typeof r.id !== "string" || !isEntityType(r.type)) continue;
    if (out.some((x) => x.type === r.type && x.id === r.id)) continue;
    const row = await loadEntity(r.type, r.id);
    if (row && canOnEntity(session, "entity.read", r.type, row)) out.push({ type: r.type, id: r.id });
  }
  return out;
}

function cleanBody(body: string) {
  const b = (body ?? "").replace(/\r\n/g, "\n").trim();
  if (b.length > MAX_BODY) throw new UserError(`Комментарий слишком длинный: максимум ${MAX_BODY} символов.`, 422);
  return b;
}

// Notifications for a new comment (mentioned / aggregated «N новых комментариев») live in 1C: src/lib/notify/fanout.ts.
export { fanoutComment };

function afterCommit(ids: string[]) {
  for (const id of ids) void deliver(id).catch((err) => console.error("[notify.deliver]", err));
}

export async function createComment(session: Session, e: EntityKey, input: CommentInput): Promise<Comment> {
  const row = await loadTarget(session, e, "comment.create");
  const body = cleanBody(input.body);
  const attachmentIds = [...new Set((input.attachmentIds ?? []).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 20);
  if (!body && !attachmentIds.length) throw new UserError("Напишите комментарий или прикрепите файл.", 422);

  let parentId: string | null = null;
  if (input.parentId) {
    const [p] = await db().select().from(schema.comments).where(eq(schema.comments.id, input.parentId));
    if (!p || p.entityType !== e.type || p.entityId !== e.id) throw new NotFound("Комментарий, на который вы отвечаете, не найден.");
    parentId = p.parentId ?? p.id; // one level: a reply to a reply goes to the thread root
  }
  const mentions = await checkMentions(input.mentions ?? [], e, row);
  const refs = await checkRefs(session, input.refs);
  const def = entityDef(e.type);
  const actor = userActor(session.userId);

  const { comment, notes } = await withTx(async (tx) => {
    const [c] = await tx.insert(schema.comments).values({
      entityType: e.type, entityId: e.id, parentId, authorKind: "user", authorId: session.userId, body, mentions, entityRefs: refs,
    }).returning();
    if (attachmentIds.length) {
      await tx.update(schema.attachments).set({ commentId: c.id }).where(and(
        inArray(schema.attachments.id, attachmentIds), eq(schema.attachments.entityType, e.type), eq(schema.attachments.entityId, e.id),
        eq(schema.attachments.createdBy, session.userId), isNull(schema.attachments.commentId),
      ));
    }
    await mutate(tx, { entityType: "comment", entityId: c.id, action: "create", actor, changes: {} });
    const business = def.business(row);
    await emit(tx, "comment.created", { data: { commentId: c.id, parentId }, entity: e, business, actor });
    if (mentions.length) await emit(tx, "mention.created", { data: { commentId: c.id, userIds: mentions }, entity: e, business, actor });
    const notes = await fanoutComment(tx, c, e, session.name, def.title(row), mentions);
    await subscribeMany(tx, [session.userId], e, "commented");
    await subscribeMany(tx, mentions, e, "mentioned");
    return { comment: c, notes };
  });
  afterCommit(notes);
  return comment;
}

async function ownComment(session: Session, id: string) {
  const [c] = await db().select().from(schema.comments).where(eq(schema.comments.id, id));
  if (!c) throw new NotFound("Комментарий не найден.");
  await loadTarget(session, { type: c.entityType, id: c.entityId });
  return c;
}

export async function editComment(session: Session, id: string, input: { body: string; mentions?: string[]; refs?: { type: string; id: string }[] }, now = new Date()): Promise<Comment> {
  const c = await ownComment(session, id);
  if (c.deletedAt) throw new UserError("Комментарий удалён.", 409);
  if (c.authorId !== session.userId) throw new HttpError(403, "Изменить можно только свой комментарий.");
  if (now.getTime() - c.createdAt.getTime() > COMMENT_EDIT_MS) throw new UserError("Изменить можно в течение 15 минут после отправки. Напишите новый комментарий.", 409);
  const body = cleanBody(input.body);
  if (!body) throw new UserError("Комментарий пустой. Чтобы убрать его, нажмите «Удалить».", 422);
  const e = { type: c.entityType, id: c.entityId };
  const row = (await loadEntity(e.type, e.id))!;
  const mentions = input.mentions ? await checkMentions(input.mentions, e, row) : c.mentions;
  const refs = input.refs ? await checkRefs(session, input.refs) : c.entityRefs;
  const added = mentions.filter((m) => !c.mentions.includes(m));
  const def = entityDef(e.type);
  const { updated, notes } = await withTx(async (tx) => {
    const [u] = await tx.update(schema.comments).set({ body, mentions, entityRefs: refs, editedAt: now }).where(eq(schema.comments.id, id)).returning();
    await mutate(tx, { entityType: "comment", entityId: id, actor: userActor(session.userId), changes: { body: [c.body, body] } });
    let notes: string[] = [];
    if (added.length) {
      await emit(tx, "mention.created", { data: { commentId: id, userIds: added }, entity: e, business: def.business(row), actor: userActor(session.userId) });
      notes = await notify(tx, {
        to: added, kind: "mentioned", entity: e, actorId: session.userId, title: `${firstName(session.name)} упомянул(а) вас · ${def.title(row)}`,
        body: body.slice(0, 140), actions: [{ key: "open", label: "Открыть" }, { key: "seen", label: "✓ Видел" }], dedupeKey: `mention:${id}`,
      });
      await subscribeMany(tx, added, e, "mentioned");
    }
    return { updated: u, notes };
  });
  afterCommit(notes);
  return updated;
}

export async function deleteComment(session: Session, id: string): Promise<Comment> {
  const c = await ownComment(session, id);
  if (c.deletedAt) return c;
  const mine = c.authorId === session.userId;
  if (!mine && session.role !== "owner") throw new HttpError(403, "Удалить можно только свой комментарий.");
  const [reply] = await db().select({ id: schema.comments.id }).from(schema.comments)
    .where(and(eq(schema.comments.parentId, id), isNull(schema.comments.deletedAt))).limit(1);
  if (reply && session.role !== "owner") throw new UserError("На комментарий уже ответили — удалить его нельзя. Можно изменить текст в первые 15 минут.", 409);
  return withTx(async (tx) => {
    const [u] = await tx.update(schema.comments).set({ deletedAt: new Date() }).where(eq(schema.comments.id, id)).returning();
    await mutate(tx, { entityType: "comment", entityId: id, action: "delete", actor: userActor(session.userId), changes: { deletedAt: [null, u.deletedAt?.toISOString()] } });
    return u;
  });
}

/** «Вернуть» after delete (undo toast, 8 s — the server allows 10 min). */
export async function restoreComment(session: Session, id: string): Promise<Comment> {
  const c = await ownComment(session, id);
  if (!c.deletedAt) return c;
  if (c.authorId !== session.userId && session.role !== "owner") throw new HttpError(403, "Вернуть можно только свой комментарий.");
  if (Date.now() - c.deletedAt.getTime() > 10 * 60 * 1000) throw new UserError("Вернуть уже нельзя: прошло больше 10 минут.", 409);
  return withTx(async (tx) => {
    const [u] = await tx.update(schema.comments).set({ deletedAt: null }).where(eq(schema.comments.id, id)).returning();
    await mutate(tx, { entityType: "comment", entityId: id, action: "undo", actor: userActor(session.userId), changes: { deletedAt: [c.deletedAt?.toISOString(), null] } });
    return u;
  });
}

/** «✓ Видел»: adds the user to seen_by and resolves their mention notification for this comment. */
export async function markSeen(session: Session, id: string): Promise<Comment> {
  const c = await ownComment(session, id);
  return withTx(async (tx) => {
    const [u] = await tx.update(schema.comments)
      .set({ seenBy: sql`case when ${session.userId}::uuid = any(${schema.comments.seenBy}) then ${schema.comments.seenBy} else array_append(${schema.comments.seenBy}, ${session.userId}::uuid) end` })
      .where(eq(schema.comments.id, c.id)).returning();
    await tx.update(schema.notifications).set({ resolvedAt: new Date(), readAt: sql`coalesce(${schema.notifications.readAt}, now())` }).where(and(
      eq(schema.notifications.userId, session.userId), inArray(schema.notifications.dedupeKey, [`mention:${id}`, `comment:${id}`]), isNull(schema.notifications.resolvedAt),
    ));
    return u;
  });
}

/** People who can be `@`-mentioned on this object (active, with read access), filtered by name. */
export async function mentionable(session: Session, e: EntityKey, q = ""): Promise<{ id: string; name: string; job: string }[]> {
  const row = await loadTarget(session, e);
  const users = await db().select().from(schema.users).where(eq(schema.users.active, true));
  const needle = q.trim().toLowerCase();
  const out: { id: string; name: string; job: string; ok: boolean }[] = [];
  for (const u of users) {
    if (needle && !u.name.toLowerCase().includes(needle) && !u.email.toLowerCase().startsWith(needle)) continue;
    const s = await sessionFromUser(u);
    out.push({ id: u.id, name: u.name || u.email, job: u.job, ok: canOnEntity(s, "entity.read", e.type, row) });
  }
  // People without access are listed last and greyed in the UI with the reason.
  return out.sort((a, b) => Number(b.ok) - Number(a.ok) || a.name.localeCompare(b.name, "ru")).slice(0, 12)
    .map(({ id, name, job, ok }) => ({ id, name, job: ok ? job : "no_access" }));
}

/** Objects that reference this one with `#` (reverse index of comments.entity_refs) — for «Связано». */
export async function referencedBy(session: Session, e: EntityKey) {
  const rows = await db().select({ type: schema.comments.entityType, id: schema.comments.entityId }).from(schema.comments)
    .where(and(isNull(schema.comments.deletedAt), sql`${schema.comments.entityRefs} @> ${JSON.stringify([{ type: e.type, id: e.id }])}::jsonb`))
    .groupBy(schema.comments.entityType, schema.comments.entityId).limit(30);
  const out = [];
  for (const r of rows) {
    if (r.type === e.type && r.id === e.id) continue;
    const ref = await entityRef(r.type, r.id);
    const row = ref && (await loadEntity(r.type, r.id));
    if (ref && row && canOnEntity(session, "entity.read", r.type, row)) out.push(ref);
  }
  return out;
}
