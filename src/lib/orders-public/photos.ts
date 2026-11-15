/**
 * Фото заказа для клиента: только вложения с отметкой «показать клиенту» (`attachments.client_visible`), не удалённые,
 * только jpeg/png/webp. Файлы отдаются route handler-ом `/o/<token>/photo/<id>` после проверки ссылки; прямых ссылок на хранилище нет.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";

export const CLIENT_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

export type ClientPhoto = { id: string; label: string | null; createdAt: Date };

export async function listClientPhotos(orderId: string, limit = 24): Promise<ClientPhoto[]> {
  const A = schema.attachments, S = schema.assets;
  const rows = await db().select({ id: A.id, label: A.label, createdAt: A.createdAt, mime: S.mime }).from(A).innerJoin(S, eq(S.id, A.assetId))
    .where(and(eq(A.entityType, "order"), eq(A.entityId, orderId), eq(A.clientVisible, true), isNull(A.deletedAt), isNull(S.deletedAt)))
    .orderBy(desc(A.createdAt)).limit(limit * 2);
  return rows.filter((r) => CLIENT_IMAGE_MIME.has(r.mime)).slice(0, limit).map((r) => ({ id: r.id, label: r.label, createdAt: r.createdAt }));
}

/** Один файл для route handler: проверяет принадлежность заказу, отметку и тип. null — «нет такого» (клиент увидит 404). */
export async function loadClientPhoto(orderId: string, attachmentId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attachmentId)) return null;
  const A = schema.attachments, S = schema.assets;
  const [r] = await db().select({ att: A, asset: S }).from(A).innerJoin(S, eq(S.id, A.assetId)).where(and(
    eq(A.id, attachmentId), eq(A.entityType, "order"), eq(A.entityId, orderId), eq(A.clientVisible, true), isNull(A.deletedAt), isNull(S.deletedAt),
  ));
  if (!r || !CLIENT_IMAGE_MIME.has(r.asset.mime)) return null;
  return r;
}
