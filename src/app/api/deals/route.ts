import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { createDeal } from "@/lib/crm/service";
import { PIPELINES } from "@/lib/crm/constants";
import { once } from "@/lib/crm/claims";
import { assertContactBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), contactId: z.string().uuid("Выберите клиента"), title: z.string().trim().min(1).max(200),
  stage: z.string().max(80), value: z.number().min(0).max(1_000_000).optional(),
  source: z.enum(["instagram", "whatsapp", "telegram", "email", "sms", "phone", "web", "altegio", "meta_lead"]).nullish(),
  clientKey: z.string().max(80).optional(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const { clientKey, ...b } = await parseBody(req, Body);
  await assertContactBiz(s, b.contactId, b.business);
  const [pk, sk] = b.stage.split(":");
  if (!PIPELINES.some((p) => p.key === pk && p.business === b.business && p.stages.some((x) => x.key === sk))) throw new HttpError(400, "Этап не относится к выбранному направлению. Выберите воронку из списка.");
  const r = await once(clientKey ? `deal:${clientKey}` : null, async () => ({ deal: await createDeal({ ...b, ownerId: s.userId, actor: s.name }) }));
  return json(r);
});
