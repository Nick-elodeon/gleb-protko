/**
 * Файлы из Bitrix24 (поля-файлы сделок, заявок и клиентов, вложения дел, файлы диска и чатов) → «Файлы» карточки сделки или клиента.
 * Как обычное вложение (приватный `att/…`, превью для фото), но мимо сервисов панели: без `emit()`, уведомлений и правил
 * (запись аудита — да). Один файл Bitrix — одно вложение: повтор по `external_refs` (kind "file"), а тот же файл под другим
 * ID в той же карточке узнаётся по sha256.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { mutate, userActor } from "@/lib/mutate";
import { putObject } from "@/lib/storage";
import { attachmentKey } from "@/lib/files/keys";
import { validateUpload } from "@/lib/files/validate";
import { makeThumb } from "@/lib/activity/files";
import { BITRIX_SYSTEM as SYS, MAX_FILE_BYTES, type FileOwnerKind } from "./protocol";

export type BitrixFileInput = {
  ownerKind: FileOwnerKind; ownerExternalId: string; fileId: string; name?: string | null; mime?: string | null; label?: string | null; buf: Buffer;
};
export type BitrixFileResult = { status: "saved" | "duplicate"; attachmentId: string; entity: { type: "deal" | "contact"; id: string } };

/** Сделка или клиент ещё не перенесены: файл положить некуда. */
export class NoOwnerError extends Error {
  constructor() { super("no_owner"); }
}

const R = schema.externalRefs;
async function ref(kind: string, ext: string) {
  const [r] = await db().select().from(R).where(and(eq(R.system, SYS), eq(R.kind, kind), eq(R.externalId, ext)));
  return r;
}

/** Куда положить файл: сделка (заявка — тоже сделка), клиент; файл дела — в сделку дела, иначе клиенту дела. */
export async function fileTarget(kind: FileOwnerKind, ext: string): Promise<{ type: "deal" | "contact"; id: string } | null> {
  if (kind === "deal" || kind === "lead") {
    const r = await ref(kind, ext);
    return r?.localId && r.localTable === "deals" ? { type: "deal", id: r.localId } : null;
  }
  if (kind === "contact") {
    const r = await ref("contact", ext);
    return r?.localId ? { type: "contact", id: r.localId } : null;
  }
  const r = await ref("activity.timeline", ext);
  if (!r?.localId) return null;
  const [a] = await db().select({ contactId: schema.activities.contactId, ref: schema.activities.ref }).from(schema.activities).where(eq(schema.activities.id, r.localId));
  if (!a) return null;
  if (a.ref?.startsWith("deal:")) return { type: "deal", id: a.ref.slice(5) };
  return { type: "contact", id: a.contactId };
}

/** Какие из этих файлов Bitrix уже перенесены (сборщик их не скачивает повторно). */
export async function importedFileIds(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await db().select({ ext: R.externalId }).from(R).where(and(eq(R.system, SYS), eq(R.kind, "file"), inArray(R.externalId, ids)));
  return rows.map((r) => r.ext);
}

export async function importBitrixFile(userId: string, f: BitrixFileInput): Promise<BitrixFileResult> {
  const target = await fileTarget(f.ownerKind, f.ownerExternalId);
  if (!target) throw new NoOwnerError();
  const A = schema.attachments, S = schema.assets;
  const was = await ref("file", f.fileId);
  if (was?.localId) {
    const [att] = await db().select({ id: A.id, entityType: A.entityType, entityId: A.entityId }).from(A).where(eq(A.id, was.localId));
    // удалённое в панели вложение не возвращаем: человек убрал его сам
    if (att) return { status: "duplicate", attachmentId: att.id, entity: { type: att.entityType as "deal" | "contact", id: att.entityId } };
  }
  const name = (f.name ?? "").trim().slice(0, 255) || null;
  const d = validateUpload({ buf: f.buf, name, mime: f.mime, limitBytes: MAX_FILE_BYTES, archive: true });
  const sha256 = createHash("sha256").update(f.buf).digest("hex");
  const [same] = await db().select({ id: A.id }).from(A).innerJoin(S, eq(S.id, A.assetId))
    .where(and(eq(A.entityType, target.type), eq(A.entityId, target.id), eq(S.sha256, sha256), isNull(A.deletedAt), isNull(S.deletedAt))).limit(1);
  if (same) {
    await db().insert(R).values({ system: SYS, kind: "file", externalId: f.fileId, localTable: "attachments", localId: same.id, hash: sha256 })
      .onConflictDoUpdate({ target: [R.system, R.kind, R.externalId], set: { localTable: "attachments", localId: same.id, hash: sha256, syncedAt: new Date() } });
    return { status: "duplicate", attachmentId: same.id, entity: target };
  }
  const key = attachmentKey(d.ext);
  await putObject(key, f.buf, d.mime);
  const thumb = d.kind === "image" ? await makeThumb(f.buf) : null;
  const thumbKey = thumb ? attachmentKey("jpg") : null;
  if (thumb && thumbKey) await putObject(thumbKey, thumb.buf, "image/jpeg");
  const label = (f.label ?? "").trim().slice(0, 200) || null;
  const attachmentId = await db().transaction(async (tx) => {
    const [asset] = await tx.insert(S).values({
      kind: d.kind, storageKey: key, mime: d.mime, bytes: f.buf.length, source: SYS, originalName: name, createdBy: userId, visibility: "private", sha256, dataClass: "C2",
      thumbKey, width: thumb?.width ?? null, height: thumb?.height ?? null,
    }).returning({ id: S.id });
    const [att] = await tx.insert(A).values({ assetId: asset.id, entityType: target.type, entityId: target.id, label, createdBy: userId }).returning({ id: A.id });
    // аудит — да, событие — нет: на перенос ничего не срабатывает
    await mutate(tx, { entityType: "attachment", entityId: att.id, action: "create", actor: userActor(userId), changes: { assetId: [null, asset.id], source: [null, SYS] } });
    await tx.insert(schema.sourceArchive).values({ system: SYS, kind: "file", externalId: f.fileId, data: { ownerKind: f.ownerKind, ownerExternalId: f.ownerExternalId, fileId: f.fileId, name, mime: d.mime, bytes: f.buf.length, sha256 } })
      .onConflictDoUpdate({ target: [schema.sourceArchive.system, schema.sourceArchive.kind, schema.sourceArchive.externalId], set: { data: { ownerKind: f.ownerKind, ownerExternalId: f.ownerExternalId, fileId: f.fileId, name, mime: d.mime, bytes: f.buf.length, sha256 }, updatedAt: new Date() } });
    await tx.insert(R).values({ system: SYS, kind: "file", externalId: f.fileId, localTable: "attachments", localId: att.id, hash: sha256 })
      .onConflictDoUpdate({ target: [R.system, R.kind, R.externalId], set: { localTable: "attachments", localId: att.id, hash: sha256, syncedAt: new Date() } });
    return att.id;
  });
  return { status: "saved", attachmentId, entity: target };
}
