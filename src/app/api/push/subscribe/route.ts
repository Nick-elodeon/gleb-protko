import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { removeSubscription, saveSubscription, sendWelcome, validEndpoint } from "@/lib/push/deliver";
import { UserError } from "@/lib/crm/errors";
import { t } from "@/i18n";

/** «Включить уведомления на этом телефоне»: a person subscribes their own browser/phone. Only for themselves. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({ endpoint: z.string().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }));
  if (!validEndpoint(b.endpoint)) throw new UserError(t("push.err.endpoint"), 422);
  const fresh = await saveSubscription(s.userId, { ...b, userAgent: req.headers.get("user-agent") ?? "" });
  if (fresh) await sendWelcome(s.userId, s.locale ?? "ru");
  return json({ ok: true });
});

export const DELETE = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({ endpoint: z.string().max(1000) }));
  await removeSubscription(s.userId, b.endpoint);
  return json({ ok: true });
});
