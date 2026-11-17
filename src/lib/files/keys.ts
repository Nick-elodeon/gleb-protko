import { randomUUID } from "node:crypto";

/**
 * Storage key families (D-10):
 * - `img|vid|aud|out/<yyyy>/<mm>/<uuid>.<ext>` — public content media (Instagram downloads them): `/api/files`.
 * - `att/<yyyy>/<uuid>.<ext>` — private attachments: only `/api/attachments/[id]` after login and can().
 * - `pool/<yyyy>/<mm>/<uuid>.<ext>` (+ `….t.jpg` preview) — raw materials of the pool (M0-1): private, only
 *   `/api/pool/[id]/(thumb|preview|original)` after login and can(pool.read). Never served by `/api/files`.
 */
export const PUBLIC_MEDIA_KEY = /^(img|vid|aud|out)\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.[a-z0-9]+$/;
export const ATTACHMENT_KEY = /^att\/\d{4}\/[0-9a-f-]{36}\.[a-z0-9]+$/;

export const POOL_KEY = /^pool\/\d{4}\/\d{2}\/[0-9a-f-]{36}(?:\.t)?\.[a-z0-9]+$/;

export const isPublicMediaKey = (key: string) => PUBLIC_MEDIA_KEY.test(key);
export const isPoolKey = (key: string) => POOL_KEY.test(key);
export const isAttachmentKey = (key: string) => ATTACHMENT_KEY.test(key);

export function attachmentKey(ext: string, now = new Date()): string {
  const e = ext.replace(/^\./, "").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  return `att/${now.getUTCFullYear()}/${randomUUID()}.${e}`;
}

/** Private key of a raw pool material: `pool/<yyyy>/<mm>/<uuid>.<ext>`. */
export function poolKey(ext: string, now = new Date()): string {
  const e = ext.replace(/^\./, "").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  return `pool/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}.${e}`;
}

/** Key of the 320 px preview next to a pool original: `….t.jpg`. */
export const poolThumbKey = (key: string) => key.replace(/\.[a-z0-9]+$/, ".t.jpg");
