import { randomUUID } from "node:crypto";

/**
 * Storage key families (D-10):
 * - `img|vid|aud|out/<yyyy>/<mm>/<uuid>.<ext>` — public content media (Instagram downloads them): `/api/files`.
 * - `att/<yyyy>/<uuid>.<ext>` — private attachments: only `/api/attachments/[id]` after login and can().
 */
export const PUBLIC_MEDIA_KEY = /^(img|vid|aud|out)\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.[a-z0-9]+$/;
export const ATTACHMENT_KEY = /^att\/\d{4}\/[0-9a-f-]{36}\.[a-z0-9]+$/;

export const isPublicMediaKey = (key: string) => PUBLIC_MEDIA_KEY.test(key);
export const isAttachmentKey = (key: string) => ATTACHMENT_KEY.test(key);

export function attachmentKey(ext: string, now = new Date()): string {
  const e = ext.replace(/^\./, "").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  return `att/${now.getUTCFullYear()}/${randomUUID()}.${e}`;
}
