import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { createTask } from "@/lib/crm/service";
import { once } from "@/lib/crm/claims";

const Body = z.object({
  title: z.string().trim().min(1).max(300), business: z.enum(["polar", "homestory"]).nullish(), dueAt: z.string().datetime({ offset: true }).nullish(),
  contactId: z.string().uuid().nullish(), dealId: z.string().uuid().nullish(), orderId: z.string().uuid().nullish(),
  draft: z.string().max(4000).nullish(), channel: z.enum(["whatsapp", "instagram", "telegram", "email", "sms", "phone"]).nullish(),
  clientKey: z.string().max(80).optional(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const { clientKey, ...b } = await parseBody(req, Body);
  const r = await once(clientKey ? `task:${clientKey}` : null, async () => {
    const task = await createTask({ ...b, dueAt: b.dueAt ? new Date(b.dueAt) : null, assigneeId: s.userId, business: b.business ?? null, draft: b.draft?.trim() || null, channel: b.channel ?? null });
    return { task };
  });
  return json(r);
});
