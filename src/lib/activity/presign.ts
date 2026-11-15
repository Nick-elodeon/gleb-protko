/**
 * Large video uploads (1B.3): the browser PUTs straight to S3 with a presigned URL, then asks us to finalize.
 * The key is bound to the user and the entity by an HMAC token, so nobody can claim someone else's upload.
 * Local storage (dev) has no presign: the client falls back to the multipart route (`mode: "direct"`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../env";
import { HttpError, type Session } from "../auth";
import { UserError } from "../crm/errors";
import { attachmentKey, isAttachmentKey } from "../files/keys";
import { LIMIT_VIDEO, MB, validateUpload } from "../files/validate";
import { getObject } from "../storage";
import { schema } from "../db";
import { entityDef } from "../entities";
import { emit, mutate, userActor, withTx } from "../mutate";
import { canUpload } from "./files";
import { loadTarget, type EntityKey } from "./comments";

let s3: S3Client | null = null;
function client() {
  const e = env();
  s3 ??= new S3Client({
    region: e.S3_REGION, endpoint: e.S3_ENDPOINT, forcePathStyle: Boolean(e.S3_ENDPOINT),
    credentials: e.S3_ACCESS_KEY_ID ? { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY ?? "" } : undefined,
  });
  return s3;
}

const sign = (key: string, userId: string, e: EntityKey) =>
  createHmac("sha256", env().AUTH_SECRET).update(`${key}|${userId}|${e.type}|${e.id}`).digest("base64url");

export function verifyToken(token: string, key: string, userId: string, e: EntityKey) {
  const a = Buffer.from(token ?? ""), b = Buffer.from(sign(key, userId, e));
  return a.length === b.length && timingSafeEqual(a, b);
}

const VIDEO_EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov" };

export type PresignResult =
  | { mode: "direct"; limitBytes: number }
  | { mode: "s3"; url: string; key: string; token: string; headers: Record<string, string>; limitBytes: number };

export async function presign(session: Session, e: EntityKey, f: { name: string; mime: string; size: number }): Promise<PresignResult> {
  const row = await loadTarget(session, e);
  if (!canUpload(session, e.type, row)) throw new HttpError(403, "Добавлять файлы сюда вы не можете.");
  if (!VIDEO_EXT[f.mime]) throw new UserError("Ссылка для загрузки выдаётся только для видео MP4/MOV. Остальные файлы загружаются напрямую.", 422);
  if (!(f.size > 0)) throw new UserError("Файл пустой.", 422);
  if (f.size > LIMIT_VIDEO) throw new HttpError(413, `${f.name}: больше ${Math.round(LIMIT_VIDEO / MB)} МБ. Сожмите видео.`);
  if (env().STORAGE_DRIVER !== "s3") return { mode: "direct", limitBytes: LIMIT_VIDEO };
  const key = attachmentKey(VIDEO_EXT[f.mime]);
  const url = await getSignedUrl(client(), new PutObjectCommand({ Bucket: env().S3_BUCKET, Key: key, ContentType: f.mime, ContentLength: f.size }), { expiresIn: 900 });
  return { mode: "s3", url, key, token: sign(key, session.userId, e), headers: { "content-type": f.mime }, limitBytes: LIMIT_VIDEO };
}

/** First bytes of an uploaded object (magic-byte check without downloading 500 MB). */
export async function headBytes(key: string, n = 64 * 1024): Promise<{ head: Buffer; size: number }> {
  if (env().STORAGE_DRIVER !== "s3") {
    const buf = await getObject(key);
    return { head: buf.subarray(0, n), size: buf.length };
  }
  const h = await client().send(new HeadObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
  const r = await client().send(new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: key, Range: `bytes=0-${n - 1}` }));
  return { head: Buffer.from(await r.Body!.transformToByteArray()), size: Number(h.ContentLength ?? 0) };
}

/** Validate a presigned upload by its own bytes. Returns what validateUpload detected. */
export async function checkUploaded(session: Session, e: EntityKey, p: { key: string; token: string; name: string }) {
  if (!isAttachmentKey(p.key) || !verifyToken(p.token, p.key, session.userId, e)) throw new HttpError(403, "Ссылка загрузки недействительна. Загрузите файл ещё раз.");
  const { head, size } = await headBytes(p.key);
  const d = validateUpload({ buf: head, name: p.name, size });
  if (d.kind !== "video") throw new UserError("Через ссылку можно загрузить только видео.", 422);
  return { detected: d, size };
}

/** Link a presigned video upload to the entity (same rows/audit/event as storeAttachment). */
export async function finalizePresigned(session: Session, e: EntityKey, p: { key: string; token: string; name: string; tag?: string | null }) {
  const row = await loadTarget(session, e);
  if (!canUpload(session, e.type, row)) throw new HttpError(403, "Добавлять файлы сюда вы не можете.");
  const { detected, size } = await checkUploaded(session, e, p);
  const actor = userActor(session.userId);
  return withTx(async (tx) => {
    const [asset] = await tx.insert(schema.assets).values({
      kind: detected.kind, storageKey: p.key, mime: detected.mime, bytes: size, source: "web", originalName: p.name || null,
      createdBy: session.userId, visibility: "private", dataClass: "C2",
    }).returning();
    const [att] = await tx.insert(schema.attachments).values({
      assetId: asset.id, entityType: e.type, entityId: e.id, tag: p.tag?.trim().slice(0, 40) || null, createdBy: session.userId,
    }).returning();
    await mutate(tx, { entityType: "attachment", entityId: att.id, action: "create", actor, changes: { assetId: [null, asset.id] } });
    await emit(tx, "attachment.added", { data: { attachmentId: att.id, tag: att.tag }, entity: e, business: entityDef(e.type).business(row), actor });
    return { attachment: att, asset, row };
  });
}
