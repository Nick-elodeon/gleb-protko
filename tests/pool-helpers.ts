/** Shared fake of the Telegram Bot API for the pool tests: getFile, file download, sendMessage, edits, answers. No network. */
import sharp from "sharp";

export type SentMessage = { chatId: string; text: string; keyboard?: { text: string; callback_data?: string }[][]; id: number };
export type FakeTelegram = {
  files: Map<string, { unique: string; buf: Buffer; path: string }>;
  sent: SentMessage[]; answers: string[]; calls: string[];
  addFile(fileId: string, buf: Buffer, opts?: { unique?: string; path?: string }): void;
  fetch: typeof fetch;
  reset(): void;
};

export function fakeTelegram(): FakeTelegram {
  const files = new Map<string, { unique: string; buf: Buffer; path: string }>();
  const sent: SentMessage[] = [], answers: string[] = [], calls: string[] = [];
  let mid = 9000;
  const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { headers: { "content-type": "application/json" } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const m = /\/bot[^/]+\/(\w+)$/.exec(url);
    if (m) {
      const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
      calls.push(m[1]);
      if (m[1] === "getFile") {
        const x = files.get(body.file_id);
        if (!x) return new Response(JSON.stringify({ ok: false, description: "Bad Request: file not found" }), { status: 400 });
        return ok({ file_id: body.file_id, file_unique_id: x.unique, file_path: x.path, file_size: x.buf.length });
      }
      if (m[1] === "sendMessage") { const id = ++mid; sent.push({ chatId: String(body.chat_id), text: body.text, keyboard: body.reply_markup?.inline_keyboard, id }); return ok({ message_id: id }); }
      if (m[1] === "answerCallbackQuery") { answers.push(body.text ?? ""); return ok(true); }
      return ok(true);
    }
    const fm = /\/file\/bot[^/]+\/(.+)$/.exec(url);
    if (fm) {
      const x = [...files.values()].find((v) => v.path === fm[1]);
      return x ? new Response(new Uint8Array(x.buf)) : new Response("nf", { status: 404 });
    }
    return new Response("unexpected " + url, { status: 500 });
  }) as typeof fetch;
  return {
    files, sent, answers, calls, fetch: f,
    addFile(fileId, buf, o = {}) { files.set(fileId, { unique: o.unique ?? `U${fileId}`, buf, path: o.path ?? `photos/${fileId}.jpg` }); },
    reset() { sent.length = 0; answers.length = 0; calls.length = 0; },
  };
}

export const jpeg = (color = "#3a7ca5", w = 640, h = 800) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
/** A JPEG that differs in pixels (sha256 differs) for a given seed. */
export const jpegSeed = (n: number) => jpeg(`#${((n * 2654435) % 0xffffff).toString(16).padStart(6, "0")}`, 640 + n, 800);

import { db, schema } from "@/lib/db";
import type { MaterialItem } from "@/lib/db/schema/pool";

let n = 0;
/** A pool material with its asset, straight in the database (no bytes). */
export async function mkMaterial(over: Partial<typeof schema.materialItems.$inferInsert> = {}, asset: Partial<typeof schema.assets.$inferInsert> = {}): Promise<MaterialItem & { assetId: string }> {
  n++;
  const [a] = await db().insert(schema.assets).values({
    kind: "image", storageKey: `pool/test-${Date.now()}-${n}.jpg`, mime: "image/jpeg", bytes: 1000, source: "telegram", visibility: "private", dataClass: "C2", ...asset,
  }).returning();
  const [m] = await db().insert(schema.materialItems).values({
    kind: "photo", assetId: a.id, sourceKind: "telegram", capturedAt: new Date(Date.now() - n * 1000), ...over,
  }).returning();
  return m as MaterialItem & { assetId: string };
}
