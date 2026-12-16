import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { ConnectError } from "@/lib/integrations/meta/connect";
import { checkWebhook, connectWebhook, disconnectWebhook, webhookView } from "@/lib/import/bitrix/webhook";

const Body = z.discriminatedUnion("action", [
  // the address holds the key: it is read for one check, stored only encrypted and never returned
  z.object({ action: z.literal("connect"), url: z.string().min(10).max(300), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("disconnect"), stepUpCode: z.string().max(20).optional() }),
]);

/** GET: connected or not, the masked address («портал/rest/1/••••ab12»), rights of the webhook. Never the key. Owner only. */
export const GET = route(async () => {
  await requireSession("owner");
  return json(await webhookView());
});

/** POST: connect (the owner pastes the webhook URL), check, disconnect. Owner only. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("owner");
  const b = await parseBody(req, Body);
  try {
    if (b.action === "connect") { await requireStepUp(s, { code: b.stepUpCode }); return json({ ok: true, view: await connectWebhook(b.url, userActor(s.userId)) }, 201); }
    if (b.action === "disconnect") { await requireStepUp(s, { code: b.stepUpCode }); return json({ ok: true, revoked: await disconnectWebhook(userActor(s.userId)) }); }
    return json(await checkWebhook());
  } catch (e) {
    if (e instanceof ConnectError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
