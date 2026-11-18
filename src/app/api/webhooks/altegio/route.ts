import { NextResponse } from "next/server";
import { enqueue, Q } from "@/lib/queue";
import { keyOk, markEvent, releaseEvent, storeEvent } from "@/lib/crm/webhooks";
import { bearerOk, ForeignCompany, handleAltegioHook } from "@/lib/tracking/altegio";
import { readBodyLimited } from "@/lib/tracking/body";

/**
 * M6-2: Altegio `record` webhook. Dedupe by `X-Hook-Id` (Altegio repeats it on retries), records out of order are handled by
 * `last_change_date`, a foreign company id is ignored (stored, not processed). Answers fast; the 30-minute sync stays as insurance.
 * (This static route takes precedence over `/api/webhooks/[provider]` for `altegio`.)
 */
export async function POST(req: Request): Promise<Response> {
  const u = new URL(req.url);
  if (!keyOk(u.searchParams.get("key")) || !bearerOk(req.headers.get("authorization"))) return new Response("forbidden", { status: 401 });
  // bounded read: a declared or streamed body above 256 KB is refused without buffering it (Caddy allows 600 MB)
  const raw = await readBodyLimited(req, 256 * 1024);
  if (raw === null) return new Response("too large", { status: 413 });
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  const hookId = req.headers.get("x-hook-id");
  const { createHash } = await import("node:crypto");
  const id = await storeEvent("altegio", hookId && /^[0-9a-f-]{8,64}$/i.test(hookId) ? hookId : createHash("sha256").update(raw).digest("hex").slice(0, 40), payload);
  if (!id) return NextResponse.json({ ok: true, duplicate: true });
  try {
    await handleAltegioHook(payload);
    await enqueue(Q.syncBookings, {}, { singletonKey: "altegio-hook" }).catch(() => undefined);
    await markEvent(id);
  } catch (e) {
    if (e instanceof ForeignCompany) { await markEvent(id, "foreign company"); return NextResponse.json({ ok: true, ignored: true }); }
    await releaseEvent(id).catch(() => undefined);
    console.error("[webhook] altegio", (e as Error).name);
    return new Response("retry", { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
