import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { enqueue, Q } from "@/lib/queue";
import { verifyMetaSignature, keyOk, storeEvent, markEvent, releaseEvent, handleMeta, handleTelegramClient, handleEmail } from "@/lib/crm/webhooks";

type Ctx = { params: Promise<{ provider: string }> };
const ok = () => NextResponse.json({ ok: true });
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

/** Meta webhook verification handshake. */
export async function GET(req: Request, { params }: Ctx) {
  const { provider } = await params;
  const u = new URL(req.url);
  if (provider === "meta" && u.searchParams.get("hub.mode") === "subscribe" && env().META_WEBHOOK_VERIFY_TOKEN && u.searchParams.get("hub.verify_token") === env().META_WEBHOOK_VERIFY_TOKEN) {
    return new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("forbidden", { status: 403 });
}

/** Single entry point: verify, store raw event once, process, always answer fast. */
export async function POST(req: Request, { params }: Ctx) {
  const { provider } = await params;
  const raw = await req.text();
  const u = new URL(req.url);
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  if (provider === "meta") {
    if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"))) return new Response("bad signature", { status: 401 });
  } else if (provider === "tg-polar" || provider === "tg-homestory") {
    if (!keyOk(req.headers.get("x-telegram-bot-api-secret-token"))) return new Response("forbidden", { status: 401 });
  } else if (provider === "email" || provider === "altegio" || provider === "wa360") {
    // wa360: WhatsApp through 360dialog (same payload as Meta, no Meta signature): the secret key in the URL set by «Каналы»
    if (!keyOk(u.searchParams.get("key"))) return new Response("forbidden", { status: 401 });
  } else return new Response("unknown provider", { status: 404 });

  const dedupe = provider.startsWith("tg-") ? String(payload.update_id) : provider === "altegio" ? (req.headers.get("x-hook-id") ?? hash(raw)) : provider === "email" ? String(payload.MessageID ?? hash(raw)) : hash(raw);
  const id = await storeEvent(provider, dedupe, payload);
  if (!id) return ok(); // duplicate delivery

  try {
    if (provider === "meta") await handleMeta(payload);
    else if (provider === "wa360") { if (payload.object === "whatsapp_business_account") await handleMeta(payload); }
    else if (provider === "tg-polar") await handleTelegramClient("polar", payload as never);
    else if (provider === "tg-homestory") await handleTelegramClient("homestory", payload as never);
    else if (provider === "email") await handleEmail(payload as never);
    else if (provider === "altegio") await enqueue(Q.syncBookings, {}, { singletonKey: "altegio-hook" });
    await markEvent(id);
  } catch (err) {
    // Release the dedupe row and answer 500: the provider retries and the event is not lost.
    await releaseEvent(id).catch(() => undefined);
    console.error("[webhook]", provider, err);
    return new Response("retry", { status: 500 });
  }
  return ok();
}
