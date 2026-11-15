import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { env } from "./env";

/**
 * Storage abstraction. Production uses an S3-compatible bucket with a public
 * base URL because Instagram downloads media from a public HTTPS URL.
 * Local driver serves content media through /api/files/[...key] (dev / single server).
 * Private attachments (`att/…`) are never public: /api/attachments/[id] checks the session and can()
 * and streams (local) or redirects to a 5-minute presigned URL (S3).
 */
let s3: S3Client | null = null;
function client() {
  const e = env();
  if (!s3) {
    s3 = new S3Client({
      region: e.S3_REGION,
      endpoint: e.S3_ENDPOINT,
      forcePathStyle: Boolean(e.S3_ENDPOINT),
      credentials: e.S3_ACCESS_KEY_ID
        ? { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY ?? "" }
        : undefined,
    });
  }
  return s3;
}

export function newKey(prefix: string, ext: string) {
  const d = new Date();
  const ym = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `${prefix}/${ym}/${randomUUID()}.${ext.replace(/^\./, "")}`;
}

function localPath(key: string) {
  const base = path.resolve(env().STORAGE_LOCAL_DIR);
  const p = path.resolve(base, key);
  if (!p.startsWith(base + path.sep)) throw new Error("Invalid storage key");
  return p;
}

export async function putObject(key: string, body: Buffer, contentType: string) {
  const e = env();
  if (e.STORAGE_DRIVER === "local") {
    const p = localPath(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, body);
    return;
  }
  await client().send(new PutObjectCommand({ Bucket: e.S3_BUCKET, Key: key, Body: body, ContentType: contentType }));
}

export async function getObject(key: string): Promise<Buffer> {
  const e = env();
  if (e.STORAGE_DRIVER === "local") return readFile(localPath(key));
  const res = await client().send(new GetObjectCommand({ Bucket: e.S3_BUCKET, Key: key }));
  const bytes = await res.Body!.transformToByteArray();
  return Buffer.from(bytes);
}

export async function deleteObject(key: string) {
  const e = env();
  if (e.STORAGE_DRIVER === "local") return rm(localPath(key), { force: true });
  await client().send(new DeleteObjectCommand({ Bucket: e.S3_BUCKET, Key: key }));
}

/** URL the browser / Instagram can fetch. */
export async function publicUrl(key: string): Promise<string> {
  const e = env();
  if (e.STORAGE_DRIVER === "local") return `${e.APP_URL}/api/files/${key}`;
  if (e.S3_PUBLIC_BASE_URL) return `${e.S3_PUBLIC_BASE_URL.replace(/\/$/, "")}/${key}`;
  return getSignedUrl(client(), new GetObjectCommand({ Bucket: e.S3_BUCKET, Key: key }), { expiresIn: 60 * 60 * 24 });
}

/** Short-lived URL for a private object (S3 only). */
export async function signedGetUrl(key: string, opts: { seconds?: number; disposition?: string; contentType?: string } = {}): Promise<string> {
  const e = env();
  return getSignedUrl(client(), new GetObjectCommand({
    Bucket: e.S3_BUCKET, Key: key, ResponseContentDisposition: opts.disposition, ResponseContentType: opts.contentType,
    ResponseCacheControl: "private, no-store",
  }), { expiresIn: opts.seconds ?? 300 });
}

/**
 * Production must not keep files on the container disk (Railway's disk is ephemeral; pg_dump does not cover files).
 * Called at web/worker start. Escape hatch for a single server with a persistent, backed-up disk: STORAGE_LOCAL_OK=1.
 */
export function storageStartProblem(e: { NODE_ENV: string; STORAGE_DRIVER: string } = env(), localOk = process.env.STORAGE_LOCAL_OK === "1"): string | null {
  if (e.NODE_ENV !== "production" || e.STORAGE_DRIVER !== "local" || localOk) return null;
  return "STORAGE_DRIVER=local в production: файлы клиентов пропадут при перезапуске контейнера и не попадут в бэкап. "
    + "Подключите S3-бакет (STORAGE_DRIVER=s3, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_ENDPOINT) "
    + "или, если диск постоянный и копируется, явно разрешите: STORAGE_LOCAL_OK=1.";
}

export function assertStorageReady() {
  const p = storageStartProblem();
  if (p) throw new Error(p);
}
