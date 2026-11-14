import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createDeal } from "@/lib/crm/service";
import { PIPELINES } from "@/lib/crm/constants";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), contactId: z.string().uuid(), title: z.string().min(1).max(200),
  stage: z.string(), value: z.number().min(0).max(1_000_000).optional(),
  source: z.enum(["instagram", "whatsapp", "telegram", "email", "sms", "phone", "web", "altegio", "meta_lead"]).nullish(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  const [pk, sk] = b.stage.split(":");
  if (!PIPELINES.some((p) => p.key === pk && p.business === b.business && p.stages.some((x) => x.key === sk))) throw new Error("Неизвестный этап");
  const deal = await createDeal({ ...b, ownerId: s.userId, actor: s.name });
  return json({ deal });
});
