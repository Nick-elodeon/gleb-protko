/**
 * Upload from the device into the PRIVATE pool (M1 fix: the web upload that M1-6 removed is back as the reserve path; the Telegram bot stays
 * the main one). Why chunks: a 2 GB video must neither be read into memory nor sent as one request (Node closes a request that takes more than
 * 5 minutes, the proxy and middleware cut big bodies, a phone loses the network). The browser sends the file in {@link CHUNK_BYTES} pieces:
 *
 *   start  (POST, JSON)       → checks the session, the business and the size, makes a temp file, returns `uploadId`
 *   chunk  (PUT, raw bytes)   → appends at `offset` (must equal what the server has: a retry after a lost answer gets 409 + `received`)
 *   finish (POST, JSON)       → SHA-256 of the file, bytes → kind (`sniff.ts`), `ingestMaterial` (multipart to S3 / stream copy, duplicate by
 *                               SHA-256, rights=own, people_state=unknown), temp file deleted
 *
 * The first chunk is sniffed at once: a ZIP / HTML / PDF renamed to «.jpg» is refused before the rest is sent. Temp state lives on this
 * machine's disk (`os.tmpdir()/gp-up-<id>`): one web replica (Railway default) — documented in docs/runbooks/pool-upload.md.
 */
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";
import type { Session } from "../auth";
import { HttpError } from "../auth";
import { can } from "../auth/can";
import { resolveMarketingScope } from "../marketing/scope";
import type { Business } from "../db/schema";
import { env } from "../env";
import { kindFromMime } from "../assets";
import { BUFFER_DOWNLOAD_LIMIT } from "../telegram";
import { MediaMismatchError, assertKind, sniffBytes, type Sniffed, type SniffedKind } from "./sniff";
import { ingestMaterial, type IngestMaterialResult } from "./ingest";
import { db, schema } from "../db";
import { eq } from "drizzle-orm";

/** Kept below Next's 10 MB middleware buffer and any proxy limit; 8 MB × 256 = 2 GB. */
export const CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_ACTIVE_PER_USER = 6;
const STALE_MS = 24 * 3600_000;
const MB = 1024 * 1024;

export const uploadRoot = () => process.env.POOL_UPLOAD_TMP_DIR || path.join(tmpdir(), "gp-pool-upload");
const dirOf = (id: string) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "Загрузка не найдена");
  return path.join(uploadRoot(), `up-${id}`);
};

type Meta = { userId: string; name: string; size: number; mime: string; business: Business; kind: SniffedKind; createdAt: number };

export function limitFor(kind: SniffedKind): number {
  const e = env();
  return (kind === "video" ? e.POOL_UPLOAD_MAX_VIDEO_MB : kind === "audio" ? e.POOL_UPLOAD_MAX_AUDIO_MB : Math.min(e.POOL_UPLOAD_MAX_PHOTO_MB, BUFFER_DOWNLOAD_LIMIT / MB)) * MB;
}
const LIMIT_TEXT = (kind: SniffedKind) => `${kind === "video" ? "Видео" : kind === "audio" ? "Аудио" : "Фото"} больше ${Math.round(limitFor(kind) / MB)} МБ: такой файл не принимается.`;

/** The business must be chosen, be the user's, and the user must be allowed to write materials of it (owner; manager / SMM of that business). */
export function uploadBusiness(s: Session, asked: unknown): Business {
  if (asked !== "polar" && asked !== "homestory") throw new HttpError(400, "Выберите бизнес, в который загружаем.");
  const sc = resolveMarketingScope(s, asked, null);
  if (!sc.biz.includes(asked) || !s.businesses.includes(asked)) throw new HttpError(403, "Нет доступа к этому бизнесу");
  if (!can(s, "pool.write", { type: "material", business: asked })) throw new HttpError(403, "Нет права загружать материалы");
  return asked;
}

async function sweep() {
  const root = uploadRoot();
  const names = await readdir(root).catch(() => [] as string[]);
  for (const n of names) {
    if (!n.startsWith("up-")) continue;
    const st = await stat(path.join(root, n, "meta.json")).catch(() => null);
    if (!st || Date.now() - st.mtimeMs > STALE_MS) await rm(path.join(root, n), { recursive: true, force: true }).catch(() => undefined);
  }
}

async function readMeta(s: Session, id: string): Promise<{ dir: string; meta: Meta }> {
  const dir = dirOf(id);
  const meta = await readFile(path.join(dir, "meta.json"), "utf8").then((t) => JSON.parse(t) as Meta).catch(() => null);
  if (!meta || meta.userId !== s.userId) throw new HttpError(404, "Загрузка не найдена или устарела: начните заново.");
  return { dir, meta };
}

/** Kind of the file by what the browser says (MIME or name). The bytes decide later; this only picks the size limit for the check before the first byte. */
function declaredKind(mime: string, name: string): SniffedKind {
  try { const k = kindFromMime(mime, name); if (k === "image" || k === "video" || k === "audio") return k; throw new Error("kind"); } catch { throw new HttpError(415, "Загрузить можно фото (JPG, PNG, HEIC), видео (MP4, MOV) или аудио."); }
}

export async function startUpload(s: Session, input: { name: string; size: number; mime: string; business: unknown }): Promise<{ uploadId: string; chunkBytes: number; maxBytes: number }> {
  const business = uploadBusiness(s, input.business);
  const name = String(input.name ?? "").replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 200) || "file";
  const size = Number(input.size);
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(400, "Файл пустой");
  const mime = String(input.mime ?? "").slice(0, 100);
  const kind = declaredKind(mime, name);
  if (size > limitFor(kind)) throw new HttpError(413, `${name}: ${LIMIT_TEXT(kind)}`);
  await mkdir(uploadRoot(), { recursive: true });
  await sweep();
  const mine = (await readdir(uploadRoot()).catch(() => [] as string[])).filter((n) => n.startsWith("up-"));
  let active = 0;
  for (const n of mine) {
    const m = await readFile(path.join(uploadRoot(), n, "meta.json"), "utf8").then((t) => JSON.parse(t) as Meta).catch(() => null);
    if (m?.userId === s.userId) active++;
  }
  if (active >= MAX_ACTIVE_PER_USER) throw new HttpError(429, "Слишком много незавершённых загрузок: дождитесь окончания или повторите позже.");
  const id = randomUUID();
  const dir = dirOf(id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "data"), "");
  await writeFile(path.join(dir, "meta.json"), JSON.stringify({ userId: s.userId, name, size, mime, business, kind, createdAt: Date.now() } satisfies Meta));
  return { uploadId: id, chunkBytes: CHUNK_BYTES, maxBytes: limitFor(kind) };
}

/** Appends one chunk. `body` is streamed to disk (never buffered whole). */
export async function appendChunk(s: Session, id: string, offset: number, body: ReadableStream<Uint8Array> | null): Promise<{ received: number; done: boolean }> {
  const { dir, meta } = await readMeta(s, id);
  const file = path.join(dir, "data");
  const have = (await stat(file)).size;
  if (!Number.isInteger(offset) || offset < 0) throw new HttpError(400, "Неверное смещение");
  if (offset !== have) throw Object.assign(new HttpError(409, "Загрузка продолжается с другого места"), { received: have });
  if (!body) throw new HttpError(400, "Пустой кусок");
  const fh = await open(file, "a");
  let wrote = 0;
  let first = true;
  try {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      if (have + wrote + chunk.length > meta.size || wrote + chunk.length > CHUNK_BYTES + 1024) throw new HttpError(413, "Получено больше, чем заявлено");
      if (first && have === 0) {
        first = false;
        // the bytes decide before the rest is sent: a renamed ZIP / PDF / HTML stops here
        const got = sniffBytes(chunk.subarray(0, 64));
        try { assertKind(meta.kind, got); } catch (e) { throw await refuse(dir, e); }
      }
      await fh.write(chunk);
      wrote += chunk.length;
    }
  } catch (e) {
    await fh.close().catch(() => undefined);
    // a half-written chunk is cut back so the client can resend it from the same offset
    await truncate(file, have).catch(() => undefined);
    throw e;
  }
  await fh.close();
  return { received: have + wrote, done: have + wrote === meta.size };
}

async function truncate(file: string, size: number) {
  const fh = await open(file, "r+");
  try { await fh.truncate(size); } finally { await fh.close(); }
}

async function refuse(dir: string, e: unknown): Promise<HttpError> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  return new HttpError(415, e instanceof MediaMismatchError ? e.userMessage : "Файл не принят");
}

export async function abortUpload(s: Session, id: string): Promise<void> {
  const { dir } = await readMeta(s, id).catch(() => ({ dir: "" }));
  if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

async function sha256File(p: string): Promise<string> {
  const h = createHash("sha256");
  for await (const c of createReadStream(p)) h.update(c as Buffer);
  return h.digest("hex");
}

export type UploadResult = {
  status: "created" | "duplicate"; materialId: string; assetId: string | null; kind: "photo" | "video" | "voice" | null; duplicateOf?: string;
  rights: "own"; peopleState: "unknown" | "none" | "present"; name: string;
};

export async function finishUpload(s: Session, id: string): Promise<UploadResult> {
  const { dir, meta } = await readMeta(s, id);
  const file = path.join(dir, "data");
  const st = await stat(file);
  // not complete yet: the temp file stays so the client can send the rest
  if (st.size !== meta.size) throw Object.assign(new HttpError(409, "Файл получен не полностью"), { received: st.size });
  try {
    const sniffed: Sniffed = await (async () => { const fh = await open(file, "r"); try { const b = Buffer.alloc(64); const r = await fh.read(b, 0, 64, 0); return sniffBytes(b.subarray(0, r.bytesRead)); } finally { await fh.close(); } })();
    try { assertKind(meta.kind, sniffed); } catch (e) {
      throw e instanceof MediaMismatchError ? new HttpError(415, e.userMessage) : e;
    }
    const sha256 = await sha256File(file);
    // browsers may send an empty type (HEIC, MOV): the sniffed container decides then
    const mime = meta.mime && meta.mime !== "application/octet-stream" ? meta.mime : `${meta.kind}/${sniffed?.format ?? "mp4"}`;
    let res: IngestMaterialResult;
    try {
      res = await ingestMaterial({
        source: "web", filePath: file, sha256, size: st.size, mime, name: meta.name, business: meta.business, userId: s.userId,
        rights: "own", authorKind: "owner",
      });
    } catch (e) {
      if (e instanceof MediaMismatchError) throw new HttpError(415, e.userMessage);
      throw e;
    }
    const [m] = await db().select({ assetId: schema.materialItems.assetId, kind: schema.materialItems.kind, people: schema.materialItems.peopleState })
      .from(schema.materialItems).where(eq(schema.materialItems.id, res.materialId));
    // a file that arrives with a brand is recognised in the background (the one-at-a-time queue), like after a brand change
    if (res.status === "created" && (meta.business === "homestory" || meta.business === "polar")) {
      await (await import("./transcribe")).queueMaterialTranscription([res.materialId], meta.business).catch((e) => console.error("[pool] transcription queue", (e as Error).message));
    }
    return {
      status: res.status, materialId: res.materialId, assetId: m?.assetId ?? null, kind: m?.kind === "photo" || m?.kind === "video" || m?.kind === "voice" ? m.kind : null,
      ...(res.status === "duplicate" ? { duplicateOf: res.materialId } : {}), rights: "own", peopleState: m?.people ?? "unknown", name: meta.name,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
