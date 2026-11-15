/**
 * «Файлы» of an entity (1B.3): upload (multipart ≤25 МБ, video via presign), previews, tags by preset,
 * client_visible (UI hidden until wave 4), soft delete with «Вернуть», serving the preview with can().
 * Bytes and the original are handled by src/lib/files/attachments.ts (0A.8): storeAttachment / serveAttachment.
 */
import sharp from "sharp";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Asset, AttachmentRow } from "../db/schema";
import { HttpError, type Session } from "../auth";
import { canOnEntity, entityDef, isEntityType, loadEntity } from "../entities";
import { mutate, userActor, withTx } from "../mutate";
import { getObject, putObject } from "../storage";
import { NotFound, UserError } from "../crm/errors";
import { storeAttachment } from "../files/attachments";
import { attachmentKey, isAttachmentKey } from "../files/keys";
import { loadTarget, type EntityKey } from "./comments";
import { usersByIds } from "./subscriptions";
import { tagPreset, type AttachmentDTO, type TagCount } from "./types";

const THUMB_PX = 320;
const THUMBABLE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/** Who may add files: whoever may write the object or comment on it (staff — their own objects). */
export function canUpload(session: Session, type: string, row: Record<string, unknown>) {
  return canOnEntity(session, "entity.write", type, row) || canOnEntity(session, "comment.create", type, row);
}

/** 320 px JPEG preview under `att/` (private like the original). Null when the image cannot be decoded. */
export async function makeThumb(buf: Buffer): Promise<{ buf: Buffer; width: number | null; height: number | null } | null> {
  try {
    const img = sharp(buf, { failOn: "none", animated: false }).rotate();
    const meta = await img.metadata();
    const out = await img.resize(THUMB_PX, THUMB_PX, { fit: "cover", withoutEnlargement: false }).jpeg({ quality: 78 }).toBuffer();
    return { buf: out, width: meta.width ?? null, height: meta.height ?? null };
  } catch {
    return null;
  }
}

export type UploadInput = {
  buf: Buffer; name?: string | null; mime?: string | null; tag?: string | null; label?: string | null;
  commentId?: string | null; checklistItemId?: string | null;
};

function cleanTag(tag: string | null | undefined) {
  const t = (tag ?? "").trim();
  if (!t) return null;
  if (t.length > 40) throw new UserError("Тег слишком длинный (до 40 символов).", 422);
  return t;
}

export async function uploadAttachment(session: Session, e: EntityKey, f: UploadInput) {
  const row = await loadTarget(session, e);
  if (!canUpload(session, e.type, row)) throw new HttpError(403, "Добавлять файлы сюда могут только сотрудники, которые работают с этим объектом.");
  if (f.checklistItemId) {
    const [it] = await db().select({ taskId: schema.taskChecklistItems.taskId }).from(schema.taskChecklistItems).where(eq(schema.taskChecklistItems.id, f.checklistItemId));
    if (!it || e.type !== "task" || it.taskId !== e.id) throw new UserError("Пункт чек-листа не найден в этой задаче.", 422);
  }
  if (f.commentId) {
    const [c] = await db().select().from(schema.comments).where(eq(schema.comments.id, f.commentId));
    if (!c || c.entityType !== e.type || c.entityId !== e.id || c.authorId !== session.userId) throw new UserError("Комментарий для вложения не найден.", 422);
  }
  const { attachment, asset } = await storeAttachment({
    buf: f.buf, name: f.name, mime: f.mime, entity: e, userId: session.userId, tag: cleanTag(f.tag), label: f.label?.slice(0, 200) ?? null,
    commentId: f.commentId ?? null, checklistItemId: f.checklistItemId ?? null,
  });
  let a: Asset = asset;
  if (THUMBABLE.has(asset.mime)) {
    const t = await makeThumb(f.buf);
    if (t) {
      const key = attachmentKey("jpg");
      await putObject(key, t.buf, "image/jpeg");
      const [u] = await db().update(schema.assets).set({ thumbKey: key, width: t.width, height: t.height }).where(eq(schema.assets.id, asset.id)).returning();
      a = u;
    }
  }
  const users = await usersByIds([session.userId]);
  return toDTO(session, attachment, a, users, row, e.type);
}

export function toDTO(session: Session, att: AttachmentRow, asset: Asset, users: Map<string, string>, row: Record<string, unknown> | null, type: string): AttachmentDTO {
  const mine = att.createdBy === session.userId;
  return {
    id: att.id,
    name: asset.originalName || (asset.kind === "image" ? "Фото" : "Файл"),
    mime: asset.mime, bytes: asset.bytes, kind: asset.kind, tag: att.tag, label: att.label,
    url: `/api/attachments/${att.id}`,
    thumbUrl: asset.thumbKey ? `/api/attachments/${att.id}?thumb=1` : null,
    origin: att.checklistItemId ? "checklist" : att.commentId ? "comment" : "files",
    commentId: att.commentId, checklistItemId: att.checklistItemId,
    createdAt: att.createdAt.toISOString(),
    createdBy: att.createdBy ? { id: att.createdBy, name: users.get(att.createdBy) ?? "Сотрудник" } : null,
    clientVisible: att.clientVisible,
    canDelete: mine || session.role === "owner" || (row ? session.role === "manager" && canOnEntity(session, "entity.write", type, row) : false),
  };
}

/** Attachments of an entity, newest first, optional tag filter; tag counts include the preset tags. */
export async function listAttachments(session: Session, e: EntityKey, opts: { tag?: string | null; preset?: string } = {}) {
  const row = await loadTarget(session, e);
  if (!canOnEntity(session, "attachment.read", e.type, row)) throw new HttpError(403, "Файлы этого объекта вам недоступны.");
  const A = schema.attachments, S = schema.assets;
  const rows = await db().select({ att: A, asset: S }).from(A).innerJoin(S, eq(S.id, A.assetId))
    .where(and(eq(A.entityType, e.type), eq(A.entityId, e.id), isNull(A.deletedAt), isNull(S.deletedAt)))
    .orderBy(desc(A.createdAt)).limit(500);
  const users = await usersByIds(rows.map((r) => r.att.createdBy ?? ""));
  const counts = new Map<string, number>();
  for (const r of rows) if (r.att.tag) counts.set(r.att.tag, (counts.get(r.att.tag) ?? 0) + 1);
  const preset = tagPreset(e.type, opts.preset);
  const tags: TagCount[] = [...new Set([...preset, ...counts.keys()])].map((tag) => ({ tag, count: counts.get(tag) ?? 0 }));
  const filtered = opts.tag ? rows.filter((r) => r.att.tag === opts.tag) : rows;
  return {
    items: filtered.map((r) => toDTO(session, r.att, r.asset, users, row, e.type)),
    total: rows.length, tags, preset,
    canUpload: canUpload(session, e.type, row),
    target: { label: entityDef(e.type).label, title: entityDef(e.type).title(row) },
  };
}

/** DTOs for a set of attachment ids (used by the feed for comment files). */
export async function attachmentsByComment(session: Session, commentIds: string[], row: Record<string, unknown> | null, type: string): Promise<Map<string, AttachmentDTO[]>> {
  const out = new Map<string, AttachmentDTO[]>();
  if (!commentIds.length) return out;
  const A = schema.attachments, S = schema.assets;
  const rows = await db().select({ att: A, asset: S }).from(A).innerJoin(S, eq(S.id, A.assetId))
    .where(and(inArray(A.commentId, commentIds), isNull(A.deletedAt), isNull(S.deletedAt))).orderBy(A.createdAt);
  const users = await usersByIds(rows.map((r) => r.att.createdBy ?? ""));
  for (const r of rows) {
    const l = out.get(r.att.commentId!) ?? [];
    l.push(toDTO(session, r.att, r.asset, users, row, type));
    out.set(r.att.commentId!, l);
  }
  return out;
}

async function loadAttachment(session: Session, id: string, withDeleted = false) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFound("Файл не найден");
  const [hit] = await db().select({ att: schema.attachments, asset: schema.assets }).from(schema.attachments)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.attachments.assetId)).where(eq(schema.attachments.id, id));
  if (!hit || (!withDeleted && hit.att.deletedAt) || !isEntityType(hit.att.entityType)) throw new NotFound("Файл не найден");
  const row = await loadEntity(hit.att.entityType, hit.att.entityId);
  if (!row || !canOnEntity(session, "attachment.read", hit.att.entityType, row)) throw new NotFound("Файл не найден");
  return { ...hit, row };
}

function assertCanChange(session: Session, att: AttachmentRow, row: Record<string, unknown>) {
  const mine = att.createdBy === session.userId;
  if (session.role === "viewer") throw new HttpError(403, "Только просмотр: изменять файлы нельзя.");
  if (!mine && session.role !== "owner" && !(session.role === "manager" && canOnEntity(session, "entity.write", att.entityType, row))) {
    throw new HttpError(403, "Изменить или удалить можно только свой файл.");
  }
}

export async function updateAttachment(session: Session, id: string, patch: { tag?: string | null; label?: string | null; clientVisible?: boolean }) {
  const { att, asset, row } = await loadAttachment(session, id);
  if (session.role === "viewer" || !canUpload(session, att.entityType, row)) throw new HttpError(403, "Изменять файлы этого объекта вы не можете.");
  const next: Partial<AttachmentRow> = {};
  if (patch.tag !== undefined) next.tag = cleanTag(patch.tag);
  if (patch.label !== undefined) next.label = (patch.label ?? "").trim().slice(0, 200) || null;
  if (patch.clientVisible !== undefined) {
    if (!["order", "quote"].includes(att.entityType)) throw new UserError("Показывать клиенту можно только файлы заказа и КП.", 422);
    next.clientVisible = Boolean(patch.clientVisible);
  }
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(next)) if ((att as Record<string, unknown>)[k] !== v) changes[k] = [(att as Record<string, unknown>)[k], v];
  if (!Object.keys(changes).length) return toDTO(session, att, asset, await usersByIds([att.createdBy ?? ""]), row, att.entityType);
  const u = await withTx(async (tx) => {
    const [u] = await tx.update(schema.attachments).set(next).where(eq(schema.attachments.id, id)).returning();
    await mutate(tx, { entityType: "attachment", entityId: id, actor: userActor(session.userId), changes });
    return u;
  });
  return toDTO(session, u, asset, await usersByIds([u.createdBy ?? ""]), row, u.entityType);
}

/** Soft delete (the object is removed from storage by the 30-day sweeper, wave 2). */
export async function deleteAttachment(session: Session, id: string) {
  const { att, row } = await loadAttachment(session, id);
  assertCanChange(session, att, row);
  await withTx(async (tx) => {
    await tx.update(schema.attachments).set({ deletedAt: new Date() }).where(eq(schema.attachments.id, id));
    await mutate(tx, { entityType: "attachment", entityId: id, action: "delete", actor: userActor(session.userId), changes: { deletedAt: [null, new Date().toISOString()] } });
  });
  return { ok: true };
}

export async function restoreAttachment(session: Session, id: string) {
  const { att, row } = await loadAttachment(session, id, true);
  assertCanChange(session, att, row);
  if (!att.deletedAt) return { ok: true };
  if (Date.now() - att.deletedAt.getTime() > 30 * 24 * 3600 * 1000) throw new UserError("Файл удалён больше 30 дней назад — вернуть нельзя.", 409);
  await withTx(async (tx) => {
    await tx.update(schema.attachments).set({ deletedAt: null }).where(eq(schema.attachments.id, id));
    await mutate(tx, { entityType: "attachment", entityId: id, action: "undo", actor: userActor(session.userId), changes: { deletedAt: [att.deletedAt?.toISOString(), null] } });
  });
  return { ok: true };
}

/** Preview of an attachment: same rules as the original (401 / 404), JPEG, private no-store. */
export async function serveThumb(session: Session | null, id: string): Promise<Response> {
  const nf = () => new Response(JSON.stringify({ error: "Файл не найден" }), { status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (!session) return new Response(JSON.stringify({ error: "Нужно войти" }), { status: 401, headers: { "content-type": "application/json" } });
  try {
    const { asset } = await loadAttachment(session, id);
    if (asset.deletedAt || !asset.thumbKey || !isAttachmentKey(asset.thumbKey)) return nf();
    const buf = await getObject(asset.thumbKey);
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": "image/jpeg", "content-length": String(buf.length), "cache-control": "private, no-store",
        "x-content-type-options": "nosniff", "content-disposition": "inline; filename=\"preview.jpg\"", "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  } catch {
    return nf();
  }
}

/** Counts for the tab label «Файлы (7)». */
export async function attachmentCount(e: EntityKey): Promise<number> {
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.attachments)
    .where(and(eq(schema.attachments.entityType, e.type), eq(schema.attachments.entityId, e.id), isNull(schema.attachments.deletedAt)));
  return r?.n ?? 0;
}
