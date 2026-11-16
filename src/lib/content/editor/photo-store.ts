/**
 * Brand photos (package C, rows 31–33; SOCIAL-ASSIST-PORT F10). A photo is a private `att/…` asset of class C2 plus a
 * `brand_photos` row naming the business. EXIF and GPS are dropped on upload (the picture is re-encoded after the orientation is
 * applied). «Можно показывать ИИ» is OFF by default; only the owner turns it on, with a confirmation (a second one if people are
 * on the photo); it sets `data_class = 'C1'` + `visibility = 'public'`, the only state the AI gateway accepts, and is audited.
 */
import sharp from "sharp";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import { putObject, getObject, deleteObject } from "@/lib/storage";
import { attachmentKey } from "@/lib/files/keys";

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
export const MAX_PHOTOS_PER_BRAND = 120;
export const MAX_PHOTO_PIXELS = 80_000_000;
export const PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"] as const;

const B = () => schema.brandPhotos;
export type PhotoView = { id: string; title: string; width: number | null; height: number | null; hasPeople: boolean; aiAllowed: boolean; createdAt: Date };

export async function listBrandPhotos(business: Business): Promise<PhotoView[]> {
  const rows = await db().select({ p: B(), a: schema.assets }).from(B()).innerJoin(schema.assets, eq(schema.assets.id, B().assetId))
    .where(and(eq(B().business, business), isNull(B().deletedAt), isNull(schema.assets.deletedAt))).orderBy(desc(B().createdAt)).limit(MAX_PHOTOS_PER_BRAND);
  return rows.map(({ p, a }) => ({ id: p.assetId, title: p.title, width: a.width, height: a.height, hasPeople: p.hasPeople, aiAllowed: p.aiAllowed, createdAt: p.createdAt }));
}

/** Sniff the real type: the declared MIME and the extension are only hints. */
function sniff(buf: Buffer): "jpeg" | "png" | "webp" | "heic" | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.toString("latin1", 1, 4) === "PNG") return "png";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (buf.toString("latin1", 4, 8) === "ftyp" && /^(heic|heix|hevc|mif1|msf1|heif)/u.test(buf.toString("latin1", 8, 12))) return "heic";
  return null;
}

export type PhotoUpload = { business: Business; fileName: string; data: Buffer; hasPeople?: boolean; title?: string; actor: Actor };

export async function uploadBrandPhoto(i: PhotoUpload): Promise<PhotoView> {
  if (!i.data.length) throw new UserError("Файл пустой.", 422);
  if (i.data.length > MAX_PHOTO_BYTES) throw new UserError(`Фото больше ${Math.round(MAX_PHOTO_BYTES / 1048576)} МБ. Уменьшите размер и повторите.`, 422);
  const kind = sniff(i.data);
  if (!kind) throw new UserError("Это не фото: нужен JPEG, PNG, WebP или HEIC.", 422);
  const [{ n } = { n: 0 }] = await db().select({ n: sql<number>`count(*)::int` }).from(B()).where(and(eq(B().business, i.business), isNull(B().deletedAt)));
  if (n >= MAX_PHOTOS_PER_BRAND) throw new UserError(`В библиотеке бренда уже ${n} фото (максимум ${MAX_PHOTOS_PER_BRAND}). Удалите ненужные.`, 422);
  let jpeg: Buffer, w: number, h: number;
  try {
    const meta = await sharp(i.data, { limitInputPixels: MAX_PHOTO_PIXELS }).metadata();
    if (!meta.width || !meta.height) throw new Error("size");
    // `rotate()` bakes the EXIF orientation in; the output carries no metadata at all (no EXIF, no GPS, no ICC text).
    const out = await sharp(i.data, { limitInputPixels: MAX_PHOTO_PIXELS }).rotate().resize(4096, 4096, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#FFFFFF" }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    jpeg = out.data; w = out.info.width; h = out.info.height;
  } catch {
    throw new UserError(kind === "heic" ? "Этот HEIC не читается на сервере. Сохраните фото с телефона как JPEG («Самый совместимый» формат) и загрузите снова." : "Не удалось прочитать фото: файл повреждён или слишком большой по размеру кадра.", 422);
  }
  const key = attachmentKey("jpg");
  await putObject(key, jpeg, "image/jpeg");
  const name = i.fileName.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 120) || "photo.jpg";
  const row = await withTx(async (tx) => {
    const [a] = await tx.insert(schema.assets).values({ kind: "image", storageKey: key, mime: "image/jpeg", bytes: jpeg.length, width: w, height: h, source: "web", originalName: name, dataClass: "C2", visibility: "private", createdBy: i.actor.id ?? null }).returning();
    const [p] = await tx.insert(B()).values({ assetId: a!.id, business: i.business, title: (i.title ?? name.replace(/\.[^.]+$/u, "")).slice(0, 80), hasPeople: Boolean(i.hasPeople), createdBy: i.actor.id ?? null }).returning();
    await mutate(tx, { entityType: "brand_photo", entityId: a!.id, actor: i.actor, action: "create", changes: { фото: [null, name], люди: [null, Boolean(i.hasPeople)] } });
    return { a: a!, p: p! };
  });
  return { id: row.a.id, title: row.p.title, width: w, height: h, hasPeople: row.p.hasPeople, aiAllowed: false, createdAt: row.p.createdAt };
}

async function load(id: string, business: Business) {
  const [r] = await db().select().from(B()).where(and(eq(B().assetId, id), eq(B().business, business), isNull(B().deletedAt)));
  if (!r) throw new UserError("Фото не найдено в библиотеке этого бренда.", 409);
  return r;
}

/** Owner only (`role` is checked by the caller with `can(…, "content.publish")`; here the explicit confirmations). */
export async function setPhotoAiAllowed(o: { id: string; business: Business; allowed: boolean; confirm?: boolean; peopleConsent?: boolean; actor: Actor }): Promise<PhotoView> {
  const r = await load(o.id, o.business);
  if (o.allowed) {
    if (!o.confirm) throw new UserError("Подтвердите: фото можно отправлять ИИ (оно не содержит ничего личного).", 422);
    if (r.hasPeople && !o.peopleConsent) throw new UserError("На фото люди. Включайте только если все узнаваемые люди согласились, чтобы фото видел ИИ.", 422);
  }
  await withTx(async (tx) => {
    await tx.update(B()).set({ aiAllowed: o.allowed, aiAllowedBy: o.allowed ? o.actor.id ?? null : null, aiAllowedAt: o.allowed ? new Date() : null }).where(eq(B().assetId, o.id));
    await tx.update(schema.assets).set(o.allowed ? { dataClass: "C1", visibility: "public" } : { dataClass: "C2", visibility: "private" }).where(eq(schema.assets.id, o.id));
    await mutate(tx, { entityType: "brand_photo", entityId: o.id, actor: o.actor, changes: { "можно показывать ИИ": [r.aiAllowed, o.allowed], ...(r.hasPeople ? { "люди на фото": [true, true] } : {}) } });
  });
  return (await listBrandPhotos(o.business)).find((p) => p.id === o.id)!;
}

/** Say that people are (not) on the photo. Marking people on a photo that a model may see switches the toggle off. */
export async function setPhotoPeople(o: { id: string; business: Business; hasPeople: boolean; actor: Actor }): Promise<PhotoView> {
  const r = await load(o.id, o.business);
  await withTx(async (tx) => {
    await tx.update(B()).set({ hasPeople: o.hasPeople, ...(o.hasPeople ? { aiAllowed: false, aiAllowedBy: null, aiAllowedAt: null } : {}) }).where(eq(B().assetId, o.id));
    if (o.hasPeople && r.aiAllowed) await tx.update(schema.assets).set({ dataClass: "C2", visibility: "private" }).where(eq(schema.assets.id, o.id));
    await mutate(tx, { entityType: "brand_photo", entityId: o.id, actor: o.actor, changes: { "люди на фото": [r.hasPeople, o.hasPeople], ...(o.hasPeople && r.aiAllowed ? { "можно показывать ИИ": [true, false] } : {}) } });
  });
  return (await listBrandPhotos(o.business)).find((p) => p.id === o.id)!;
}

export async function deleteBrandPhoto(id: string, business: Business, actor: Actor): Promise<void> {
  await load(id, business);
  const [a] = await db().select({ key: schema.assets.storageKey }).from(schema.assets).where(eq(schema.assets.id, id));
  await withTx(async (tx) => {
    await tx.update(B()).set({ deletedAt: new Date(), aiAllowed: false }).where(eq(B().assetId, id));
    await tx.update(schema.assets).set({ deletedAt: new Date(), dataClass: "C2", visibility: "private" }).where(eq(schema.assets.id, id));
    await mutate(tx, { entityType: "brand_photo", entityId: id, actor, action: "delete", changes: { фото: ["в библиотеке", null] } });
  });
  if (a) await deleteObject(a.key).catch(() => undefined);
}

/** Bytes of a photo of this business (for the editor and its preview). Null for another business or a deleted photo. */
export async function brandPhotoBytes(id: string, business: Business): Promise<Buffer | null> {
  const [r] = await db().select({ key: schema.assets.storageKey }).from(B()).innerJoin(schema.assets, eq(schema.assets.id, B().assetId))
    .where(and(eq(B().assetId, id), eq(B().business, business), isNull(B().deletedAt), isNull(schema.assets.deletedAt)));
  return r ? getObject(r.key) : null;
}
export async function photoBusiness(id: string): Promise<Business | null> {
  const [r] = await db().select({ b: B().business }).from(B()).where(and(eq(B().assetId, id), isNull(B().deletedAt)));
  return r?.b ?? null;
}
