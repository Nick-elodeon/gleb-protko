import { env } from "@/lib/env";
import { claimTelegramUpdate } from "@/lib/crm/webhooks";
import { handleUpdate, type TgUpdate } from "@/lib/bot";

export const maxDuration = 300;

/** Telegram webhook. Verified with the secret_token header. Always 200 so Telegram doesn't retry storms. */
export async function POST(req: Request) {
  const secret = env().TELEGRAM_WEBHOOK_SECRET;
  if (!secret || req.headers.get("x-telegram-bot-api-secret-token") !== secret) return new Response("forbidden", { status: 403 });
  const update = (await req.json()) as TgUpdate;
  try {
    if (!(await claimTelegramUpdate(update.update_id))) return Response.json({ ok: true, duplicate: true });
    await handleUpdate(update);
  } catch (e) {
    console.error("[telegram]", e);
  }
  return Response.json({ ok: true });
}
