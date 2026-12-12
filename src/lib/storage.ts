import {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand,
  CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { mkdir, readFile, writeFile, rm, stat, open } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { env } from "./env";

/**
 * Storage abstraction. Production uses an S3-compatible bucket with a public
 * base URL because Instagram downloads media from a public HTTPS URL.
 * Local driver serves content media through /api/files/[...key] (dev / single server).
 * Private attachments (`att/…`) are never public: /api/attachments/[id] checks the session and can()
 * and streams (local) or redirects to a 5-minute presigned URL (S3).
 */
let s3: S3Client | null = null;
/** Tests: a fake S3 client (anything with `send`); `null` restores the real one. */
export function setS3ClientForTests(c: { send(cmd: unknown): Promise<unknown> } | null) { s3 = c as S3Client | null; }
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

/**
 * A local path of the object for tools that need a file (ffmpeg). Local driver: the stored file itself (do not change or delete it);
 * S3: streamed into `dir` (never held in memory whole), the caller removes `dir`.
 */
export async function objectToFile(key: string, dir: string): Promise<string> {
  const e = env();
  if (e.STORAGE_DRIVER === "local") return localPath(key);
  const dest = path.join(dir, randomUUID());
  const res = await client().send(new GetObjectCommand({ Bucket: e.S3_BUCKET, Key: key }));
  await pipeline(res.Body as import("node:stream").Readable, createWriteStream(dest));
  return dest;
}

/**
 * The object as an HTTP response that honours `Range` (206): browsers play and seek a video only so — Safari refuses a
 * video without it, and a 1,5 GB original must not be read into memory. Local driver: streamed from disk;
 * S3: read whole (callers redirect big S3 objects to a presigned URL instead).
 */
export async function objectResponse(req: Request, key: string, headers: Record<string, string>): Promise<Response> {
  const e = env();
  if (e.STORAGE_DRIVER !== "local") {
    const buf = await getObject(key);
    return new Response(new Uint8Array(buf), { headers: { ...headers, "content-length": String(buf.length), "accept-ranges": "none" } });
  }
  const file = localPath(key);
  const size = (await stat(file)).size;
  const m = /^bytes=(\d*)-(\d*)$/u.exec(req.headers.get("range") ?? "");
  const body = (start: number, end: number) => Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream;
  if (!m || (!m[1] && !m[2])) {
    return new Response(size ? body(0, size - 1) : null, { headers: { ...headers, "content-length": String(size), "accept-ranges": "bytes" } });
  }
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (!m[1]) end = size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}`, "accept-ranges": "bytes" } });
  }
  start = Math.max(0, start);
  return new Response(body(start, end), {
    status: 206,
    headers: { ...headers, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes" },
  });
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


// ------------------------------------------------------------------ streaming upload (M1-7)

/** Multipart part size. A 2 GB video = 125 parts (S3 allows 10 000, minimum 5 MiB). Memory: one part at a time. */
export const S3_PART_BYTES = 16 * 1024 * 1024;

const b64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");

/**
 * Store a local file WITHOUT reading it whole into memory (large videos from the own Bot API server, 13 P1-10).
 *  - local driver: a stream copy;
 *  - S3: one PutObject up to one part, otherwise multipart (parts of {@link S3_PART_BYTES}, each with its SHA-256 checksum that S3 verifies;
 *    an aborted upload leaves no parts behind).
 * `sha256` (hex of the whole file) is optional: with it a single-part object also carries the whole-file checksum.
 */
export async function putObjectFile(key: string, filePath: string, contentType: string, opts: { sha256?: string } = {}): Promise<{ bytes: number }> {
  const e = env();
  const st = await stat(filePath);
  if (e.STORAGE_DRIVER === "local") {
    const dest = localPath(key);
    await mkdir(path.dirname(dest), { recursive: true });
    await pipeline(createReadStream(filePath), createWriteStream(dest));
    return { bytes: st.size };
  }
  if (st.size <= S3_PART_BYTES) {
    await client().send(new PutObjectCommand({
      Bucket: e.S3_BUCKET, Key: key, Body: await readFile(filePath), ContentType: contentType, ContentLength: st.size,
      ...(opts.sha256 ? { ChecksumSHA256: b64(opts.sha256) } : {}),
    }));
    return { bytes: st.size };
  }
  const created = await client().send(new CreateMultipartUploadCommand({ Bucket: e.S3_BUCKET, Key: key, ContentType: contentType, ChecksumAlgorithm: "SHA256" }));
  const uploadId = created.UploadId;
  if (!uploadId) throw new Error("S3: не удалось начать загрузку частями");
  const fh = await open(filePath, "r");
  try {
    const parts: { ETag?: string; PartNumber: number; ChecksumSHA256?: string }[] = [];
    let offset = 0, n = 0;
    while (offset < st.size) {
      const len = Math.min(S3_PART_BYTES, st.size - offset);
      const body = Buffer.allocUnsafe(len);
      const { bytesRead } = await fh.read(body, 0, len, offset);
      if (bytesRead !== len) throw new Error("Файл изменился во время загрузки");
      n++;
      const sum = createHash("sha256").update(body).digest("base64");
      const r = await client().send(new UploadPartCommand({ Bucket: e.S3_BUCKET, Key: key, UploadId: uploadId, PartNumber: n, Body: body, ContentLength: len, ChecksumSHA256: sum }));
      parts.push({ ETag: r.ETag, PartNumber: n, ChecksumSHA256: sum });
      offset += len;
    }
    await client().send(new CompleteMultipartUploadCommand({ Bucket: e.S3_BUCKET, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts } }));
  } catch (err) {
    await client().send(new AbortMultipartUploadCommand({ Bucket: e.S3_BUCKET, Key: key, UploadId: uploadId })).catch(() => undefined);
    throw err;
  } finally {
    await fh.close();
  }
  return { bytes: st.size };
}

/**
 * Is the stored object exactly what we sent? Called BEFORE the source copy on the Bot API server is deleted (13 P1-8: the file leaves
 * the server only after a confirmed write). Local: size and SHA-256 re-read from disk. S3: size by HEAD (+ the whole-file checksum for a
 * single-part object; multipart parts were verified by S3 on upload).
 */
export async function verifyObject(key: string, expect: { bytes: number; sha256: string }): Promise<boolean> {
  const e = env();
  try {
    if (e.STORAGE_DRIVER === "local") {
      const p = localPath(key);
      if ((await stat(p)).size !== expect.bytes) return false;
      const h = createHash("sha256");
      await pipeline(createReadStream(p), async function* (src) { for await (const c of src) { h.update(c as Buffer); yield c; } }, async (src) => { for await (const _ of src) { /* drain */ } });
      return h.digest("hex") === expect.sha256;
    }
    const head = await client().send(new HeadObjectCommand({ Bucket: e.S3_BUCKET, Key: key, ChecksumMode: "ENABLED" }));
    if (head.ContentLength !== expect.bytes) return false;
    if (head.ChecksumSHA256 && !head.ChecksumSHA256.includes("-") && head.ChecksumSHA256 !== b64(expect.sha256)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Is the object there (and not empty)? Local: a stat; S3: HEAD. A failure to ask (network, permissions) is `null` — «unknown», never
 * «missing» (a file is marked lost only when the storage says so).
 */
export async function objectExists(key: string): Promise<boolean | null> {
  const e = env();
  try {
    if (e.STORAGE_DRIVER === "local") {
      const st = await stat(localPath(key));
      return st.isFile() && st.size > 0;
    }
    const head = await client().send(new HeadObjectCommand({ Bucket: e.S3_BUCKET, Key: key }));
    return (head.ContentLength ?? 0) > 0;
  } catch (err) {
    const code = (err as { code?: string; name?: string; $metadata?: { httpStatusCode?: number } });
    if (code.code === "ENOENT" || code.name === "NotFound" || code.name === "NoSuchKey" || code.$metadata?.httpStatusCode === 404) return false;
    return null;
  }
}
