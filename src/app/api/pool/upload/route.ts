import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { startUpload, appendChunk, finishUpload, abortUpload } from "@/lib/pool/upload";

export const maxDuration = 300;

/**
 * Upload from the device into the private pool, in chunks (see `lib/pool/upload.ts`). This path is excluded from the middleware matcher
 * (Next buffers request bodies for middleware and cuts them at 10 MB): the session and `pool.write` are checked here.
 *   POST {action:"start", name, size, mime, business}  → {uploadId, chunkBytes}
 *   PUT  ?id=…&offset=…  (raw bytes)                    → {received, done}   (409 {received} when the offset is not where the server is)
 *   POST {action:"finish", id}                          → the material (created / duplicate)
 *   POST {action:"abort", id}
 */
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), name: z.string().min(1).max(300), size: z.number().int().positive(), mime: z.string().max(100).default(""), business: z.string().max(20).default("") }),
  z.object({ action: z.literal("finish"), id: z.string().max(60) }),
  z.object({ action: z.literal("abort"), id: z.string().max(60) }),
]);

const conflict = (e: unknown) => {
  const received = (e as { received?: number }).received;
  if (e instanceof HttpError && e.status === 409 && typeof received === "number") return json({ error: e.message, received }, 409);
  throw e;
};

export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = Body.parse(await req.json().catch(() => ({})));
  if (b.action === "start") return json(await startUpload(s, b));
  if (b.action === "abort") { await abortUpload(s, b.id); return json({ ok: true }); }
  try { return json(await finishUpload(s, b.id)); } catch (e) { return conflict(e); }
});

export const PUT = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const u = new URL(req.url);
  try { return json(await appendChunk(s, u.searchParams.get("id") ?? "", Number(u.searchParams.get("offset")), req.body)); } catch (e) { return conflict(e); }
});
