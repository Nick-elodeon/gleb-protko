/**
 * Private attachments (D-10, SPEC §9.3). Bytes live in `assets` (visibility = private, key `att/…`), the link to an entity
 * in `attachments`. Wave 1B builds the UI and routes on top of these two functions.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { Asset } from "../db/schema";
import type { Session } from "../auth";
import { canOnEntity, entityDef, isEntityType, loadEntity } from "../entities";
import { emit, mutate, withTx, userActor } from "../mutate";
import { env } from "../env";
import { getObject, putObject, signedGetUrl } from "../storage";
import { NotFound, UserError } from "../crm/errors";
import { attachmentKey, isAttachmentKey } from "./keys";
import { validateUpload } from "./validate";

export type StoreAttachmentInput = {
  buf: Buffer; name?: string | null; mime?: string | null;
  entity: { type: string; id: string };
  userId: string | null;
  tag?: string | null; label?: string | null; commentId?: string | null; checklistItemId?: string | null;
};

/** Validate, store under `att/`, link to the entity; audit + `attachment.added` in one transaction. */
export async function storeAttachment(p: StoreAttachmentInput) {
  if (!isEntityType(p.entity.type)) throw new UserError(`Нельзя прикрепить файл к объекту «${p.entity.type}».`, 422);
  const row = await loadEntity(p.entity.type, p.entity.id);
  if (!row) throw new NotFound("Объект не найден: возможно, его удалили.");
  const d = validateUpload({ buf: p.buf, name: p.name, mime: p.mime });
  const key = attachmentKey(d.ext);
  await putObject(key, p.buf, d.mime);
  const sha256 = createHash("sha256").update(p.buf).digest("hex");
  const actor = userActor(p.userId);
  return withTx(async (tx) => {
    const [asset] = await tx.insert(schema.assets).values({
      kind: d.kind, storageKey: key, mime: d.mime, bytes: p.buf.length, source: "web", originalName: p.name ?? null,
      createdBy: p.userId, visibility: "private", sha256, dataClass: "C2",
    }).returning();
    const [att] = await tx.insert(schema.attachments).values({
      assetId: asset.id, entityType: p.entity.type, entityId: p.entity.id, commentId: p.commentId ?? null,
      checklistItemId: p.checklistItemId ?? null, tag: p.tag ?? null, label: p.label ?? null, createdBy: p.userId,
    }).returning();
    await mutate(tx, { entityType: "attachment", entityId: att.id, action: "create", actor, changes: { assetId: [null, asset.id] } });
    await emit(tx, "attachment.added", {
      data: { attachmentId: att.id, tag: att.tag }, entity: p.entity, business: entityDef(p.entity.type).business(row), actor,
    });
    return { attachment: att, asset };
  });
}

/** jpeg/png/webp open in the browser; everything else downloads (an uploaded PDF/HTML never renders in our origin). */
const INLINE = new Set(["image/jpeg", "image/png", "image/webp"]);

export function attachmentHeaders(a: Pick<Asset, "mime" | "originalName" | "bytes">, forceDownload = false): Record<string, string> {
  const name = (a.originalName ?? "file").replace(/["\r\n]/g, "_");
  const disp = !forceDownload && INLINE.has(a.mime) ? "inline" : "attachment";
  return {
    "content-type": a.mime || "application/octet-stream",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-disposition": `${disp}; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "content-security-policy": "default-src 'none'; sandbox",
  };
}

const notFound = () => new Response(JSON.stringify({ error: "Файл не найден" }), { status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/**
 * GET of an attachment: 401 without a session; 404 when missing, deleted or not readable (another business — the file's
 * existence is not revealed). S3 → redirect to a presigned URL for 5 minutes; local → stream (dev).
 */
export async function serveAttachment(session: Session | null, attachmentId: string, opts: { download?: boolean } = {}): Promise<Response> {
  if (!session) return new Response(JSON.stringify({ error: "Нужно войти" }), { status: 401, headers: { "content-type": "application/json" } });
  if (!/^[0-9a-f-]{36}$/i.test(attachmentId)) return notFound();
  const [hit] = await db().select({ att: schema.attachments, asset: schema.assets }).from(schema.attachments)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.attachments.assetId))
    .where(and(eq(schema.attachments.id, attachmentId), isNull(schema.attachments.deletedAt), isNull(schema.assets.deletedAt)));
  if (!hit || !isAttachmentKey(hit.asset.storageKey) || !isEntityType(hit.att.entityType)) return notFound();
  const row = await loadEntity(hit.att.entityType, hit.att.entityId);
  if (!row || !canOnEntity(session, "attachment.read", hit.att.entityType, row)) return notFound();
  const headers = attachmentHeaders(hit.asset, opts.download);
  if (env().STORAGE_DRIVER === "s3") {
    const url = await signedGetUrl(hit.asset.storageKey, { seconds: 300, disposition: headers["content-disposition"], contentType: hit.asset.mime });
    return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, no-store" } });
  }
  try {
    const buf = await getObject(hit.asset.storageKey);
    return new Response(new Uint8Array(buf), { headers: { ...headers, "content-length": String(buf.length) } });
  } catch {
    return notFound();
  }
}
